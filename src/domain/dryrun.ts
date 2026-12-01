import { classifyEvmWindowRejection } from "@qorechain/evm";
import { decodeAbiParameters, decodeFunctionResult, hexToString, type Hex } from "viem";
import { EvmRpcClient } from "../adapters/evm.js";
import type { ErrorCode } from "../core/errors.js";
import { InputError } from "../core/errors.js";
import type { EvidenceLog } from "../core/evidence.js";
import type { HttpOptions } from "../core/http.js";
import { CROSSVM_ABI, CROSSVM_ADDRESS, encodeCrossVmCall } from "./calldata.js";
import { normalizeEvmAddress } from "./targets.js";

export type DryRunOutcome =
  | { kind: "success"; resultBytes: Hex; resultUtf8?: string }
  | { kind: "empty-return-ambiguous"; explanation: string }
  | {
      kind: "reverted";
      classification: ErrorCode;
      confidence: "verified-string" | "sdk-classifier" | "heuristic" | "none";
      reason: string;
      rawData?: string;
    }
  | { kind: "rpc-error"; code: number; message: string }
  | { kind: "unavailable"; reason: string };

export interface DryRunRequest {
  from: string;
  to: string;
  data: Hex;
  blockTag: string;
}

export interface DryRunResult {
  kind: "simulation-only";
  request: DryRunRequest;
  /** The exact block the simulation ran against. A named tag is pinned to a number first, so the block is recorded. */
  simulatedAt: { requestedTag: string; blockNumber: string | null; pinned: boolean };
  outcome: DryRunOutcome;
  evidenceIds: string[];
  notes: string[];
}

const NOTES = [
  "eth_call is a simulation. It does not prove any state change was persisted.",
  "No transaction was signed or broadcast.",
];

function decodeRevertReason(data: unknown): string | undefined {
  if (typeof data !== "string" || !data.startsWith("0x08c379a0")) return undefined;
  try {
    const [msg] = decodeAbiParameters([{ type: "string" }], `0x${data.slice(10)}` as Hex);
    return msg;
  } catch {
    return undefined;
  }
}

/**
 * Classify a revert. Substrings marked VERIFIED were observed from the live Diana testnet on 2026-12-01
 * (live probe of the Diana testnet, 2026-12-01). Anything else is reported verbatim and never mapped to a made-up cause.
 */
export function classifyRevert(reason: string): {
  classification: ErrorCode;
  confidence: "verified-string" | "sdk-classifier" | "heuristic" | "none";
} {
  if (/cross-VM bridge call refused:.*is not allowlisted/i.test(reason))
    return { classification: "TARGET_NOT_ALLOWLISTED", confidence: "verified-string" };
  if (/cross-VM bridge call refused:.*unsupported target VM/i.test(reason))
    return { classification: "INVALID_TARGET_VM", confidence: "verified-string" };
  if (classifyEvmWindowRejection(reason) !== undefined)
    return { classification: "CALLER_WINDOW_REQUIRED", confidence: "sdk-classifier" };
  if (/pin/i.test(reason) && /mismatch|differs|no longer/i.test(reason))
    return { classification: "TARGET_PIN_MISMATCH", confidence: "heuristic" };
  if (
    !/cross-VM bridge call refused/i.test(reason) &&
    /(parse|deserial|unknown variant|missing field|unknown field|invalid type|expected)/i.test(reason)
  ) {
    return { classification: "TARGET_EXECUTION_ERROR", confidence: "heuristic" };
  }
  return { classification: "SIMULATION_REVERTED", confidence: "none" };
}

export async function runDryRun(
  req: {
    from: string;
    contract: string;
    payload: string;
    targetVm?: number;
    blockTag?: string;
    maxMessageSize?: number | undefined;
  },
  evm: EvmRpcClient,
): Promise<DryRunResult> {
  const from = normalizeEvmAddress(req.from);
  const encoded = encodeCrossVmCall({
    targetVm: req.targetVm ?? 1,
    contract: req.contract,
    payload: req.payload,
    maxMessageSize: req.maxMessageSize,
  });
  return runRawDryRun({ from, to: encoded.to, data: encoded.data, blockTag: req.blockTag ?? "latest" }, evm);
}

/** Raw eth_call. Only `eth_call` is ever sent; the adapter blocks every write method structurally. */
export async function runRawDryRun(request: DryRunRequest, evm: EvmRpcClient): Promise<DryRunResult> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(request.from) || !/^0x[0-9a-fA-F]{40}$/.test(request.to))
    throw new InputError("from/to must be 20-byte 0x addresses.");
  if (!/^(latest|earliest|pending|safe|finalized|0x[0-9a-fA-F]+)$/.test(request.blockTag))
    throw new InputError("block tag must be latest|earliest|safe|finalized|pending or 0x-hex.");
  // Pin a named tag (latest, safe, …) to a block number so the report says exactly which state was simulated.
  let block = request.blockTag;
  const preIds: string[] = [];
  if (!request.blockTag.startsWith("0x")) {
    const tag = request.blockTag === "latest" ? "latest" : request.blockTag;
    const b = await evm.call("eth_getBlockByNumber", [tag, false]);
    preIds.push(b.evidenceId);
    const n =
      b.status === "ok" && b.result && typeof b.result === "object"
        ? (b.result as { number?: unknown }).number
        : undefined;
    if (typeof n === "string" && /^0x[0-9a-fA-F]+$/.test(n)) block = n;
  }
  const pinned = block.startsWith("0x");
  const r = await evm.call("eth_call", [{ from: request.from, to: request.to, data: request.data }, block]);
  const base = {
    kind: "simulation-only" as const,
    request,
    simulatedAt: {
      requestedTag: request.blockTag,
      blockNumber: pinned ? BigInt(block).toString() : null,
      pinned,
    },
    evidenceIds: [...preIds, r.evidenceId],
    notes: [
      ...NOTES,
      ...(pinned
        ? []
        : [
            `The block for tag "${request.blockTag}" could not be read; the simulation ran against the node's own view of that tag.`,
          ]),
    ],
  };
  if (r.status === "unavailable") return { ...base, outcome: { kind: "unavailable", reason: r.reason } };
  if (r.status === "rpc-error") {
    const decoded = decodeRevertReason(r.data);
    const reason = decoded ?? r.message.replace(/^execution reverted:\s*/i, "");
    if (/revert/i.test(r.message) || decoded !== undefined) {
      const c = classifyRevert(reason);
      return {
        ...base,
        outcome: {
          kind: "reverted",
          ...c,
          reason,
          ...(typeof r.data === "string" ? { rawData: r.data } : {}),
        },
      };
    }
    return { ...base, outcome: { kind: "rpc-error", code: r.code, message: r.message } };
  }
  const result = r.result;
  if (typeof result !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(result))
    return { ...base, outcome: { kind: "unavailable", reason: "eth_call returned a non-hex result" } };
  if (result === "0x") {
    return {
      ...base,
      outcome: {
        kind: "empty-return-ambiguous",
        explanation:
          "Empty return data. A call to an inactive precompile address returns empty data instead of reverting, and a successful bridge call returns ABI-encoded bytes, so this is NOT evidence of success. Confirm precompile activity with `qoretrail status`.",
      },
    };
  }
  if (request.to.toLowerCase() === CROSSVM_ADDRESS.toLowerCase()) {
    try {
      const bytes = decodeFunctionResult({
        abi: CROSSVM_ABI,
        functionName: "executeCrossVMCall",
        data: result as Hex,
      }) as Hex;
      let utf8: string | undefined;
      try {
        utf8 = hexToString(bytes);
      } catch {
        utf8 = undefined;
      }
      return {
        ...base,
        outcome: {
          kind: "success",
          resultBytes: bytes,
          ...(utf8 !== undefined && utf8.length > 0 ? { resultUtf8: utf8 } : {}),
        },
      };
    } catch {
      return {
        ...base,
        outcome: {
          kind: "unavailable",
          reason: "result is not ABI-encoded `bytes` as the canonical ABI requires",
        },
      };
    }
  }
  return { ...base, outcome: { kind: "success", resultBytes: result as Hex } };
}

export function makeEvmClient(url: string, evidence: EvidenceLog, http: HttpOptions): EvmRpcClient {
  return new EvmRpcClient(url, evidence, http);
}
