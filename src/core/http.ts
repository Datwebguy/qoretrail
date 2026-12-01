import { QoretrailError } from "./errors.js";
import { digest, type EvidenceLog } from "./evidence.js";
import { redactUrl } from "./redact.js";
import type { CallKind, TransportEvidence, TransportOutcome } from "../evidence/transport.js";

export interface HttpOptions {
  timeoutMs: number;
  maxRetries: number;
  maxResponseBytes: number;
  fetchImpl?: typeof fetch;
  /** injectable clock for deterministic tests */
  now?: () => Date;
  /** ms to wait between retries (tests set 0) */
  retryDelayMs?: number;
  /** Evidence v2 sink. When set, every attempt (including retried and failed ones) becomes a sealed record. */
  sink?: TransportEvidence;
}

export const DEFAULT_HTTP: HttpOptions = {
  timeoutMs: 10_000,
  maxRetries: 2,
  maxResponseBytes: 2_000_000,
  retryDelayMs: 300,
};

export type HttpResult =
  | { kind: "ok"; status: number; body: unknown; evidenceId: string; recordId?: string }
  | { kind: "http-error"; status: number; body: unknown; evidenceId: string; recordId?: string }
  | {
      kind: "unavailable";
      reason: "timeout" | "network-error" | "bad-json" | "too-large";
      message: string;
      evidenceId: string;
      recordId?: string;
    };

const RETRYABLE = new Set([429, 502, 503, 504]);

async function readBounded(res: Response, max: number): Promise<Uint8Array | "too-large"> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(await res.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return "too-large";
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Bounded request: timeout, bounded retries (idempotent reads only), bounded body size.
 * Every attempt's final outcome is recorded as Evidence. Never throws for transport failure:
 * callers must map "unavailable" to UNKNOWN, never to a definitive negative.
 */
export async function requestJson(
  evidence: EvidenceLog,
  opts: HttpOptions,
  req: {
    sourceType: "rest" | "evm-rpc" | "consensus-rpc";
    baseUrl: string;
    route: string;
    method?: "GET" | "POST";
    jsonBody?: unknown;
    requestSummary?: Record<string, unknown>;
    /** Evidence class driver (default "head"). */
    callKind?: CallKind;
  },
): Promise<HttpResult> {
  if (opts.sink && opts.sink.opts.transport === "network" && opts.fetchImpl)
    throw new QoretrailError(
      "INTERNAL",
      'an injected fetch cannot produce network-class evidence; use transport "fixture"',
    );
  const f = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => new Date());
  const url = req.baseUrl.replace(/\/+$/, "") + req.route;
  const method = req.method ?? "GET";
  let attempt = 0;
  const observe = (observedAt: string, outcome: TransportOutcome, willRetry: boolean): string | undefined =>
    opts.sink?.observe({
      sourceKind: req.sourceType === "evm-rpc" ? "evm-jsonrpc" : req.sourceType,
      baseUrl: req.baseUrl,
      route: req.route,
      httpMethod: method,
      operation:
        req.sourceType === "evm-rpc"
          ? String((req.jsonBody as { method?: unknown } | undefined)?.method ?? "")
          : req.route,
      ...(req.jsonBody !== undefined ? { requestBody: req.jsonBody } : {}),
      callKind: req.callKind ?? "head",
      attempt,
      willRetry,
      observedAt,
      outcome,
    }).id;
  const rid = (id: string | undefined) => (id ? { recordId: id } : {});
  for (;;) {
    attempt++;
    const observedAt = now().toISOString();
    const base = {
      sourceType: req.sourceType,
      endpoint: redactUrl(req.baseUrl),
      methodOrRoute: req.route === "" ? method : req.route,
      observedAt,
      ...(req.requestSummary ? { requestSummary: req.requestSummary } : {}),
    };
    try {
      const res = await f(url, {
        method,
        headers: {
          accept: "application/json",
          ...(req.jsonBody !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(req.jsonBody !== undefined ? { body: JSON.stringify(req.jsonBody) } : {}),
        signal: AbortSignal.timeout(opts.timeoutMs),
        redirect: "error",
      });
      const bytes = await readBounded(res, opts.maxResponseBytes);
      if (bytes === "too-large") {
        const recordId = observe(
          observedAt,
          { kind: "too_large", status: res.status, limitBytes: opts.maxResponseBytes },
          false,
        );
        const ev = evidence.add({ ...base, outcome: "too-large" });
        if (recordId) opts.sink?.alias(evidence, ev.id, recordId);
        return {
          kind: "unavailable",
          reason: "too-large",
          message: `response exceeded ${opts.maxResponseBytes} bytes`,
          evidenceId: ev.id,
          ...rid(recordId),
        };
      }
      const text = Buffer.from(bytes).toString("utf8");
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k] = v));
      const willRetry = RETRYABLE.has(res.status) && attempt <= opts.maxRetries;
      const recordId = observe(
        observedAt,
        { kind: "response", status: res.status, body: bytes, headers },
        willRetry,
      );
      if (willRetry) {
        await new Promise((r) => setTimeout(r, (opts.retryDelayMs ?? 300) * attempt));
        continue;
      }
      let body: unknown;
      try {
        body = text.length === 0 ? null : JSON.parse(text);
      } catch {
        const ev = evidence.add({
          ...base,
          outcome: "bad-json",
          responseDigest: digest(text),
          rawExcerpt: text.slice(0, 300),
        });
        if (recordId) opts.sink?.alias(evidence, ev.id, recordId);
        return {
          kind: "unavailable",
          reason: "bad-json",
          message: `HTTP ${res.status} with non-JSON body`,
          evidenceId: ev.id,
          ...rid(recordId),
        };
      }
      const ev = evidence.add({
        ...base,
        outcome: res.ok ? "ok" : `http-${res.status}`,
        responseDigest: digest(text),
        rawExcerpt: text.slice(0, 2000),
      });
      if (recordId) opts.sink?.alias(evidence, ev.id, recordId);
      return res.ok
        ? { kind: "ok", status: res.status, body, evidenceId: ev.id, ...rid(recordId) }
        : { kind: "http-error", status: res.status, body, evidenceId: ev.id, ...rid(recordId) };
    } catch (err) {
      if (err instanceof QoretrailError) throw err;
      const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      const willRetry = attempt <= opts.maxRetries;
      const recordId = observe(
        now().toISOString(),
        {
          kind: isTimeout ? "timeout" : "network_error",
          message: err instanceof Error ? err.message : String(err),
        },
        willRetry,
      );
      if (willRetry) {
        await new Promise((r) => setTimeout(r, (opts.retryDelayMs ?? 300) * attempt));
        continue;
      }
      const reason = isTimeout ? "timeout" : "network-error";
      const ev = evidence.add({ ...base, outcome: reason });
      if (recordId) opts.sink?.alias(evidence, ev.id, recordId);
      return {
        kind: "unavailable",
        reason,
        message: err instanceof Error ? err.message : String(err),
        evidenceId: ev.id,
        ...rid(recordId),
      };
    }
  }
}

export function assertHttpUrl(url: string, label: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new QoretrailError("INVALID_INPUT", `${label} is not a valid URL`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    throw new QoretrailError("INVALID_INPUT", `${label} must be http(s)`);
  return u.toString().replace(/\/+$/, "");
}

/** Hosted-mode SSRF guard (see SECURITY.md): refuse loopback, link-local, private, metadata and non-http(s) destinations. */
export function assertPublicHttpUrl(url: string, label: string): string {
  const clean = assertHttpUrl(url, label);
  const host = new URL(clean).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  const bad =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("::ffff:") ||
    host === "metadata.google.internal" ||
    (v4 !== null &&
      ((a, b) =>
        a === 10 ||
        a === 127 ||
        a === 0 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127))(Number(v4[1]), Number(v4[2])));
  if (bad)
    throw new QoretrailError(
      "INVALID_INPUT",
      `${label} points at a local/private destination, which is refused in hosted mode.`,
    );
  return clean;
}
