import { redact, redactUrl } from "../core/redact.js";
import { sha256Hex } from "./canonical.js";
import type { VerificationProfile } from "./policy.js";
import type { RunWriter } from "./run-dir.js";
import { sealRecord } from "./seal.js";
import { EvidenceStore } from "./store.js";
import type { Availability, Check, EvidenceClass, EvidenceRecord } from "./types.js";

/**
 * How a call relates to chain state. Decides the evidence class (Architecture v2 §2):
 * - head: a read of current state → live_observation
 * - committed: a read of a committed tx/receipt/block by identifier → historical_observation
 * - simulation: eth_call / debug_traceCall style execution that changes nothing → simulation
 */
export type CallKind = "head" | "committed" | "simulation";

export type TransportOutcome =
  | { kind: "response"; status: number; body: Uint8Array; headers: Record<string, string> }
  | { kind: "too_large"; status: number; limitBytes: number }
  | { kind: "timeout" | "network_error"; message: string };

export interface TransportObservation {
  sourceKind: "rest" | "evm-jsonrpc" | "consensus-rpc";
  baseUrl: string;
  route: string;
  httpMethod: "GET" | "POST";
  /** For JSON-RPC: the RPC method. For REST: the route. */
  operation: string;
  requestBody?: unknown;
  callKind: CallKind;
  attempt: number;
  /** true when this attempt is retried; its record is kept but marked as superseded-by-retry in value */
  willRetry: boolean;
  observedAt: string;
  outcome: TransportOutcome;
}

/** Response headers kept. Everything else (cookies, tracing ids, auth echoes) is dropped. */
const KEPT_HEADERS = new Set([
  "content-type",
  "content-length",
  "date",
  "server",
  "cache-control",
  "etag",
  "last-modified",
  "grpc-metadata-x-cosmos-block-height",
  "x-cosmos-block-height",
]);

/** JSON-RPC adds one check: a `result` must be present. An RPC error is recorded, never verified. */
export const TRANSPORT_RPC_PROFILE: VerificationProfile = Object.freeze({
  name: "transport.jsonrpc.v1",
  checks: Object.freeze(["http_success", "body_complete", "body_is_json", "rpc_result_present"]),
});

export const TRANSPORT_PROFILE: VerificationProfile = Object.freeze({
  name: "transport.response.v1",
  checks: Object.freeze(["http_success", "body_complete", "body_is_json"]),
});

function redactDeep(v: unknown): unknown {
  if (typeof v === "string") return redact(v);
  if (Array.isArray(v)) return v.map(redactDeep);
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)]));
  return v;
}

function availabilityFor(status: number, rpcCode: number | undefined): Availability {
  if (rpcCode === -32601) return "unsupported";
  if (rpcCode === -32602) return "rejected_input";
  if (status >= 200 && status < 300) return "ok";
  if (status === 404) return "not_found";
  if (status === 400) return "rejected_input";
  if (status === 405 || status === 501) return "unsupported";
  return "unavailable";
}

export interface TransportEvidenceOptions {
  network: { label: string; cosmosChainId?: string; evmChainId?: number };
  clientVersion: string;
  /** "fixture" forces class test_fixture on every record; product commands use "network". */
  transport: "network" | "fixture";
  writer?: RunWriter;
  /** Keep raw bytes. When false, only the hash and size are kept (privacy mode). */
  keepRaw?: boolean;
  now?: () => Date;
}

/** Turns every transport attempt (success or failure) into a sealed evidence record. */
export class TransportEvidence {
  readonly store = new EvidenceStore();
  private readonly mem = new Map<string, Uint8Array>();
  /** Legacy ids are numbered per command log, so links are kept per log. */
  private readonly legacy = new WeakMap<object, Map<string, string>>();
  private lastLog: object | undefined;
  private logs = 0;
  constructor(readonly opts: TransportEvidenceOptions) {}

  /** Links a legacy per-run evidence id (E1, E2, …) to the sealed record of the same attempt. */
  alias(log: object, legacyId: string, recordId: string): void {
    let m = this.legacy.get(log);
    if (!m) {
      this.legacy.set(log, (m = new Map()));
      this.logs++;
    }
    if (m.has(legacyId) && m.get(legacyId) !== recordId)
      throw new Error(`legacy evidence id ${legacyId} already linked to another record`);
    m.set(legacyId, recordId);
    this.lastLog = log;
  }
  /** Number of distinct command logs that recorded through this sink. */
  logCount(): number {
    return this.logs;
  }
  /** Resolves a legacy id in the given log (default: the log used most recently). */
  recordFor(legacyId: string, log: object | undefined = this.lastLog): string | undefined {
    return log ? this.legacy.get(log)?.get(legacyId) : undefined;
  }
  /** Adds an already sealed record (derived findings) and writes it to the run, if any. */
  add(rec: EvidenceRecord): EvidenceRecord {
    const stored = this.store.addRecord(rec);
    this.opts.writer?.appendRecord(stored);
    return stored;
  }

  /** Raw bytes for a record when kept in memory (no run writer). */
  rawBytes(sha256: string): Uint8Array | undefined {
    return this.mem.get(sha256);
  }

  observe(o: TransportObservation): EvidenceRecord {
    const fixture = this.opts.transport === "fixture";
    const cls: EvidenceClass = fixture
      ? "test_fixture"
      : o.callKind === "simulation"
        ? "simulation"
        : o.callKind === "committed"
          ? "historical_observation"
          : "live_observation";
    const checks: Check[] = [];
    let availability: Availability = "unavailable";
    let error: EvidenceRecord["error"];
    let raw: EvidenceRecord["raw"];
    let serverHints: Record<string, string> | undefined;
    let value: unknown;

    const out = o.outcome;
    const isRpc = o.sourceKind === "evm-jsonrpc";
    if (out.kind === "response") {
      const text = Buffer.from(out.body).toString("utf8");
      let parsed: unknown;
      let isJson = false;
      try {
        parsed = text.length === 0 ? undefined : JSON.parse(text);
        isJson = text.length > 0;
      } catch {
        /* recorded below */
      }
      const rpcErr =
        o.sourceKind === "evm-jsonrpc" && parsed && typeof parsed === "object" && "error" in parsed
          ? (parsed as { error?: { code?: unknown; message?: unknown } }).error
          : undefined;
      const rpcCode = typeof rpcErr?.code === "number" ? rpcErr.code : undefined;
      availability = isJson ? availabilityFor(out.status, rpcCode) : "unavailable";
      checks.push(
        { name: "http_success", passed: out.status >= 200 && out.status < 300, detail: `HTTP ${out.status}` },
        { name: "body_complete", passed: true, detail: `${out.body.byteLength} bytes read in full` },
        {
          name: "body_is_json",
          passed: isJson,
          detail: isJson ? "parsed as JSON" : text.length === 0 ? "empty body" : "malformed JSON",
        },
      );
      if (!isJson)
        error = {
          code: text.length === 0 ? "empty_body" : "malformed_json",
          httpStatus: out.status,
          message: "response body is not JSON",
        };
      else if (rpcErr)
        error = {
          code: "rpc_error",
          httpStatus: out.status,
          ...(rpcCode !== undefined ? { rpcCode } : {}),
          message: redact(String(rpcErr.message ?? "")),
        };
      else if (availability !== "ok")
        error = { code: `http_${out.status}`, httpStatus: out.status, message: `HTTP ${out.status}` };
      const headers = Object.fromEntries(
        Object.entries(out.headers)
          .filter(([k]) => KEPT_HEADERS.has(k.toLowerCase()))
          .map(([k, v]) => [k.toLowerCase(), v]),
      );
      const h = headers["grpc-metadata-x-cosmos-block-height"] ?? headers["x-cosmos-block-height"];
      if (h !== undefined || headers["server"] !== undefined)
        serverHints = {
          ...(h !== undefined ? { cosmosBlockHeight: h } : {}),
          ...(headers["server"] ? { server: headers["server"] } : {}),
        };
      if (isRpc) {
        const hasResult =
          isJson && parsed !== null && typeof parsed === "object" && "result" in parsed && !rpcErr;
        checks.push({
          name: "rpc_result_present",
          passed: isJson ? hasResult : null,
          detail: !isJson
            ? "not evaluated: body not JSON"
            : hasResult
              ? "result present"
              : rpcErr
                ? "RPC error returned"
                : "no result field",
        });
      }
      raw = this.storeRaw(out.body, headers);
      value = { httpStatus: out.status, retried: o.willRetry, attempt: o.attempt };
    } else if (out.kind === "too_large") {
      checks.push(
        { name: "http_success", passed: out.status >= 200 && out.status < 300, detail: `HTTP ${out.status}` },
        {
          name: "body_complete",
          passed: false,
          detail: `body exceeded ${out.limitBytes} bytes; reading stopped, nothing stored`,
        },
        { name: "body_is_json", passed: null, detail: "not evaluated: body incomplete" },
      );
      if (isRpc)
        checks.push({ name: "rpc_result_present", passed: null, detail: "not evaluated: body incomplete" });
      error = {
        code: "too_large",
        httpStatus: out.status,
        message: `response exceeded ${out.limitBytes} bytes`,
      };
      value = { retried: o.willRetry, attempt: o.attempt };
    } else {
      checks.push(
        { name: "http_success", passed: null, detail: "no HTTP response" },
        { name: "body_complete", passed: null, detail: "no HTTP response" },
        { name: "body_is_json", passed: null, detail: "no HTTP response" },
      );
      if (isRpc) checks.push({ name: "rpc_result_present", passed: null, detail: "no HTTP response" });
      error = { code: out.kind, message: redact(out.message) };
      value = { retried: o.willRetry, attempt: o.attempt };
    }

    const now = (this.opts.now ?? (() => new Date()))().toISOString();
    const rec = sealRecord({
      draft: {
        subject: `transport:${o.sourceKind}:${o.operation}`,
        createdAt: now,
        network: { ...this.opts.network },
        source: {
          kind: fixture ? "fixture" : o.sourceKind,
          endpoint: redactUrl(o.baseUrl).replace(/\/+$/, "") + o.route,
          method: o.operation,
          ...(o.requestBody !== undefined ? { request: redactDeep(o.requestBody) } : {}),
          clientVersion: this.opts.clientVersion,
          ...(serverHints ? { serverHints } : {}),
        },
        chain: { queriedAt: { kind: o.callKind === "committed" ? "committed_record" : "head" } },
        observedAt: o.observedAt,
        availability,
        ...(error ? { error } : {}),
        ...(raw ? { raw } : {}),
        value,
        valueSchema: "qoretrail/transport-attempt/v1",
        freshness: { policy: o.callKind === "committed" ? "immutable-once-committed" : "point-in-time" },
        redaction: {
          applied: true,
          rules: ["url-credentials", "query-secrets", "request-strings", "response-header-allowlist"],
        },
      },
      class: cls,
      profile: isRpc ? TRANSPORT_RPC_PROFILE : TRANSPORT_PROFILE,
      method: "transport checks: status, completeness, JSON parse",
      checks,
      verifiedAt: now,
    });
    const stored = this.store.addRecord(rec);
    this.opts.writer?.appendRecord(stored);
    return stored;
  }

  private storeRaw(body: Uint8Array, headers: Record<string, string>): NonNullable<EvidenceRecord["raw"]> {
    const contentType = headers["content-type"];
    if (this.opts.keepRaw === false) {
      return {
        sha256: sha256Hex(body),
        bytes: body.byteLength,
        blobRef: "not-kept",
        truncated: false,
        ...(contentType ? { contentType } : {}),
      };
    }
    if (this.opts.writer) {
      const b = this.opts.writer.putBlob(body, headers);
      return { ...b, truncated: false, ...(contentType ? { contentType } : {}) };
    }
    const sha = sha256Hex(body);
    this.mem.set(sha, body);
    return {
      sha256: sha,
      bytes: body.byteLength,
      blobRef: `mem:${sha}`,
      truncated: false,
      ...(contentType ? { contentType } : {}),
    };
  }
}
