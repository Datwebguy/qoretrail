import { QoretrailError } from "./errors.js";
import { digest, type EvidenceLog } from "./evidence.js";
import { redactUrl } from "./redact.js";

export interface HttpOptions {
  timeoutMs: number;
  maxRetries: number;
  maxResponseBytes: number;
  fetchImpl?: typeof fetch;
  /** injectable clock for deterministic tests */
  now?: () => Date;
  /** ms to wait between retries (tests set 0) */
  retryDelayMs?: number;
}

export const DEFAULT_HTTP: HttpOptions = {
  timeoutMs: 10_000,
  maxRetries: 2,
  maxResponseBytes: 2_000_000,
  retryDelayMs: 300,
};

export type HttpResult =
  | { kind: "ok"; status: number; body: unknown; evidenceId: string }
  | { kind: "http-error"; status: number; body: unknown; evidenceId: string }
  | {
      kind: "unavailable";
      reason: "timeout" | "network-error" | "bad-json" | "too-large";
      message: string;
      evidenceId: string;
    };

const RETRYABLE = new Set([429, 502, 503, 504]);

async function readBounded(res: Response, max: number): Promise<string | "too-large"> {
  const reader = res.body?.getReader();
  if (!reader) return await res.text();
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
  return Buffer.concat(chunks).toString("utf8");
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
  },
): Promise<HttpResult> {
  const f = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => new Date());
  const url = req.baseUrl.replace(/\/+$/, "") + req.route;
  const method = req.method ?? "GET";
  let attempt = 0;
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
      const text = await readBounded(res, opts.maxResponseBytes);
      if (text === "too-large") {
        const ev = evidence.add({ ...base, outcome: "too-large" });
        return {
          kind: "unavailable",
          reason: "too-large",
          message: `response exceeded ${opts.maxResponseBytes} bytes`,
          evidenceId: ev.id,
        };
      }
      if (RETRYABLE.has(res.status) && attempt <= opts.maxRetries) {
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
        return {
          kind: "unavailable",
          reason: "bad-json",
          message: `HTTP ${res.status} with non-JSON body`,
          evidenceId: ev.id,
        };
      }
      const ev = evidence.add({
        ...base,
        outcome: res.ok ? "ok" : `http-${res.status}`,
        responseDigest: digest(text),
        rawExcerpt: text.slice(0, 2000),
      });
      return res.ok
        ? { kind: "ok", status: res.status, body, evidenceId: ev.id }
        : { kind: "http-error", status: res.status, body, evidenceId: ev.id };
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      if (attempt <= opts.maxRetries) {
        await new Promise((r) => setTimeout(r, (opts.retryDelayMs ?? 300) * attempt));
        continue;
      }
      const reason = isTimeout ? "timeout" : "network-error";
      const ev = evidence.add({ ...base, outcome: reason });
      return {
        kind: "unavailable",
        reason,
        message: err instanceof Error ? err.message : String(err),
        evidenceId: ev.id,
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

/** Hosted-mode SSRF guard (SECURITY.md S-005): refuse loopback, link-local, private, metadata and non-http(s) destinations. */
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
