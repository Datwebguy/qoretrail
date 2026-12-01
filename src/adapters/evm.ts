import { QoretrailError } from "../core/errors.js";
import { requestJson, type HttpOptions } from "../core/http.js";
import type { EvidenceLog } from "../core/evidence.js";
import type { CallKind } from "../evidence/transport.js";

/** Evidence class driver per method. Re-execution (traces, eth_call) is simulation, never an observation. */
export function callKindFor(method: string): CallKind {
  if (
    method === "eth_call" ||
    method === "debug_traceCall" ||
    method === "debug_traceTransaction" ||
    method === "trace_transaction"
  )
    return "simulation";
  if (method === "eth_getTransactionByHash" || method === "eth_getTransactionReceipt") return "committed";
  return "head";
}

/**
 * Structural no-broadcast guarantee: only these JSON-RPC methods can ever be sent.
 * `eth_sendRawTransaction`, `eth_sendTransaction`, signing methods etc. throw WRITE_METHOD_BLOCKED.
 */
export const READ_ONLY_METHODS = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_call",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getLogs",
  "eth_getBlockByNumber",
  "eth_getCode",
  "net_version",
  "web3_clientVersion",
  // capability probes: expected to be unavailable on public endpoints; probing sends no state change
  "debug_traceTransaction",
  "trace_transaction",
  "debug_traceCall",
  "eth_subscribe",
  "qor_getCrossVMMessage",
]);

export type RpcResult =
  | { status: "ok"; result: unknown; evidenceId: string }
  | { status: "rpc-error"; code: number; message: string; data?: unknown; evidenceId: string }
  | { status: "unavailable"; reason: string; evidenceId: string };

export class EvmRpcClient {
  constructor(
    private readonly url: string,
    private readonly evidence: EvidenceLog,
    private readonly http: HttpOptions,
  ) {}

  async call(method: string, params: unknown[] = []): Promise<RpcResult> {
    if (!READ_ONLY_METHODS.has(method)) {
      throw new QoretrailError(
        "WRITE_METHOD_BLOCKED",
        `JSON-RPC method "${method}" is not on the read-only allowlist and was not sent.`,
      );
    }
    const r = await requestJson(this.evidence, this.http, {
      sourceType: "evm-rpc",
      baseUrl: this.url,
      route: "",
      method: "POST",
      jsonBody: { jsonrpc: "2.0", id: 1, method, params },
      requestSummary: { method },
      callKind: callKindFor(method),
    });
    if (r.kind === "unavailable")
      return { status: "unavailable", reason: `${r.reason}: ${r.message}`, evidenceId: r.evidenceId };
    const body = r.body as {
      result?: unknown;
      error?: { code?: number; message?: string; data?: unknown };
    } | null;
    if (r.kind === "http-error" && !(body && typeof body === "object" && "error" in body)) {
      return { status: "unavailable", reason: `http-${r.status}`, evidenceId: r.evidenceId };
    }
    if (body && typeof body === "object" && body.error) {
      return {
        status: "rpc-error",
        code: typeof body.error.code === "number" ? body.error.code : 0,
        message: String(body.error.message ?? ""),
        ...(body.error.data !== undefined ? { data: body.error.data } : {}),
        evidenceId: r.evidenceId,
      };
    }
    if (!body || typeof body !== "object" || !("result" in body)) {
      return { status: "unavailable", reason: "malformed JSON-RPC envelope", evidenceId: r.evidenceId };
    }
    return { status: "ok", result: body.result, evidenceId: r.evidenceId };
  }

  async chainId(): Promise<
    { status: "ok"; value: number; evidenceId: string } | Exclude<RpcResult, { status: "ok" }>
  > {
    const r = await this.call("eth_chainId");
    if (r.status !== "ok") return r;
    if (typeof r.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(r.result)) {
      return {
        status: "unavailable",
        reason: "eth_chainId returned a non-hex value",
        evidenceId: r.evidenceId,
      };
    }
    return { status: "ok", value: Number(BigInt(r.result)), evidenceId: r.evidenceId };
  }

  async blockNumber(): Promise<
    { status: "ok"; value: bigint; evidenceId: string } | Exclude<RpcResult, { status: "ok" }>
  > {
    const r = await this.call("eth_blockNumber");
    if (r.status !== "ok") return r;
    if (typeof r.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(r.result)) {
      return {
        status: "unavailable",
        reason: "eth_blockNumber returned a non-hex value",
        evidenceId: r.evidenceId,
      };
    }
    return { status: "ok", value: BigInt(r.result), evidenceId: r.evidenceId };
  }
}
