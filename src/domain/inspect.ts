import { decodeRevertData, decodeTxMsgData, type RevertReason, type StoredOutcome } from "./txdata.js";
import { decodeFunctionData, type Hex } from "viem";
import { EvmRpcClient } from "../adapters/evm.js";
import { RestClient, type Observed } from "../adapters/rest.js";
import { InputError } from "../core/errors.js";
import type { EvidenceLog } from "../core/evidence.js";
import type { HttpOptions } from "../core/http.js";
import type { CosmosEvent, CosmosTxResponse } from "../schemas/rest.js";
import { CROSSVM_ABI, CROSSVM_ADDRESS, CROSSVM_SELECTOR } from "./calldata.js";
import { runRawDryRun, type DryRunResult } from "./dryrun.js";

export type TxStatus = "success" | "reverted" | "pending" | "not_found" | "unknown";
export type MessageStatus = "pending" | "executed" | "failed" | "timed_out" | "unknown";

export interface InspectedLog {
  index: number;
  address?: string;
  topics: string[];
  data: string;
  decodedName?: string;
  decodedArgs?: unknown;
}
export interface CrossVmEvent {
  type: "crossvm_request" | "crossvm_response" | "crossvm_timeout";
  msgIndex?: string;
  attributes: Record<string, string>;
  raw: Array<{ key: string; value: string | null }>;
}

export interface MessageLookup {
  id: string;
  state: "found" | "not_found_or_pruned" | "unavailable";
  record?: { status: MessageStatus; raw: Record<string, unknown> };
  explanation: string;
  evidenceIds: string[];
}

export interface Correlation {
  fromId: string;
  toId: string;
  relation:
    "transaction_contains_event" | "event_identifies_message" | "message_result" | "evm_tx_is_cosmos_tx";
  confidence: "exact" | "strong" | "candidate";
  evidenceIds: string[];
  explanation: string;
}

export interface OutcomeCheck {
  name: string;
  passed: boolean | null;
  detail: string;
}
export interface StoredOutcomeView {
  decode: StoredOutcome;
  revert?: RevertReason;
  checks: OutcomeCheck[];
  evidenceIds: string[];
}

export interface TraceCapability {
  method: string;
  available: boolean;
  detail: string;
  evidenceId: string;
}

export interface TransactionInspection {
  input: string;
  hash?: string;
  evm?: {
    hash: string;
    status: TxStatus;
    blockNumber?: string;
    blockHash?: string;
    gasUsed?: string;
    from?: string;
    to?: string | null;
    logs: InspectedLog[];
    precompileCall?: { targetVm: number; targetContract: string; payloadBytes: number; payloadUtf8?: string };
    evidenceIds: string[];
  };
  cosmos?: {
    hash: string;
    height: string;
    code?: number;
    gasUsed?: string;
    timestamp?: string;
    evidenceIds: string[];
  };
  status: TxStatus;
  /** Decoded stored execution outcome (Cosmos tx_response.data). Absent when the Cosmos tx was not read. */
  storedOutcome?: StoredOutcomeView;
  crossvmEvents: CrossVmEvent[];
  messages: MessageLookup[];
  executionModel: {
    value: "in-transaction (sync)" | "queued (async)" | "none-detected" | "unknown";
    basis: string;
  };
  correlations: Correlation[];
  replay?: DryRunResult;
  traces: TraceCapability[];
  limitations: string[];
  gaps: string[];
  evidenceIds: string[];
}

const TRACE_METHODS = ["debug_traceTransaction", "trace_transaction", "debug_traceCall"] as const;
const HEX64 = /^(0x)?[0-9a-fA-F]{64}$/;

export function normalizeHash(input: string): { evm: string; cosmos: string; hasPrefix: boolean } {
  const t = input.trim();
  if (!HEX64.test(t))
    throw new InputError("A transaction hash must be 64 hex characters (optionally 0x-prefixed).");
  const bare = t.replace(/^0x/, "");
  return { evm: `0x${bare.toLowerCase()}`, cosmos: bare.toUpperCase(), hasPrefix: t.startsWith("0x") };
}

export function parseCrossVmEvents(events: CosmosEvent[]): CrossVmEvent[] {
  const out: CrossVmEvent[] = [];
  for (const e of events) {
    if (e.type !== "crossvm_request" && e.type !== "crossvm_response" && e.type !== "crossvm_timeout")
      continue;
    const attributes: Record<string, string> = {};
    const raw = e.attributes.map((a) => ({ key: a.key, value: a.value ?? null }));
    for (const a of e.attributes) attributes[a.key] = a.value ?? "";
    out.push({
      type: e.type,
      ...(attributes["msg_index"] !== undefined ? { msgIndex: attributes["msg_index"] } : {}),
      attributes,
      raw,
    });
  }
  return out;
}

function normalizeStatus(s: unknown): MessageStatus {
  return s === "pending" || s === "executed" || s === "failed" || s === "timed_out" ? s : "unknown";
}

export async function lookupMessage(rest: RestClient, id: string): Promise<MessageLookup> {
  const r = await rest.message(id);
  if (r.status !== "ok") {
    const why = r.status === "http-error" ? `HTTP ${r.httpStatus}` : r.reason;
    return {
      id,
      state: "unavailable",
      explanation: `Message query unavailable (${why}); no state is assumed.`,
      evidenceIds: [r.evidenceId],
    };
  }
  if (!r.value.found || r.value.message === null) {
    return {
      id,
      state: "not_found_or_pruned",
      explanation:
        "No durable record with this id. Absent records are NOT treated as failed: synchronous calls leave events but no stored record, and old records are pruned after record_retention_blocks.",
      evidenceIds: [r.evidenceId],
    };
  }
  const raw = r.value.message;
  return {
    id,
    state: "found",
    record: { status: normalizeStatus(raw["status"]), raw },
    explanation: "Record returned by /qorechain/crossvm/v1/message/{id}.",
    evidenceIds: [r.evidenceId],
  };
}

function logsOf(receiptLogs: unknown): InspectedLog[] {
  if (!Array.isArray(receiptLogs)) return [];
  return receiptLogs.map((l, i) => {
    const o = (l ?? {}) as Record<string, unknown>;
    return {
      index: i,
      ...(typeof o["address"] === "string" ? { address: o["address"] } : {}),
      topics: Array.isArray(o["topics"]) ? (o["topics"] as unknown[]).map(String) : [],
      data: typeof o["data"] === "string" ? o["data"] : "0x",
    };
  });
}

/** Inspect a transaction by EVM or Cosmos hash. Read-only; every claim carries an evidence path. */
export async function inspectTransaction(
  rawHash: string,
  deps: { rest: RestClient; evm: EvmRpcClient; evidence: EvidenceLog; http: HttpOptions },
  opts: { replayRevert?: boolean; probeTraces?: boolean; messageIds?: string[] } = {},
): Promise<TransactionInspection> {
  const h = normalizeHash(rawHash);
  const out: TransactionInspection = {
    input: rawHash,
    status: "unknown",
    crossvmEvents: [],
    messages: [],
    correlations: [],
    traces: [],
    executionModel: { value: "unknown", basis: "not determined" },
    limitations: [
      "A receipt plus events is not an instruction-by-instruction EVM trace; no internal call tree is shown.",
      "Public EVM RPC trace methods are probed at runtime; see `traces`.",
    ],
    gaps: [],
    evidenceIds: [],
  };
  const note = (...ids: string[]) => {
    for (const id of ids) if (!out.evidenceIds.includes(id)) out.evidenceIds.push(id);
  };

  // --- EVM lane
  const [txR, rcR] = await Promise.all([
    deps.evm.call("eth_getTransactionByHash", [h.evm]),
    deps.evm.call("eth_getTransactionReceipt", [h.evm]),
  ]);
  note(txR.evidenceId, rcR.evidenceId);
  const tx =
    txR.status === "ok" && txR.result && typeof txR.result === "object"
      ? (txR.result as Record<string, unknown>)
      : undefined;
  const rc =
    rcR.status === "ok" && rcR.result && typeof rcR.result === "object"
      ? (rcR.result as Record<string, unknown>)
      : undefined;
  const evmUnavailable = txR.status !== "ok" || rcR.status !== "ok";

  if (rc || tx) {
    const status: TxStatus = rc
      ? rc["status"] === "0x1"
        ? "success"
        : rc["status"] === "0x0"
          ? "reverted"
          : "unknown"
      : "pending";
    const evm: NonNullable<TransactionInspection["evm"]> = {
      hash: h.evm,
      status,
      logs: logsOf(rc?.["logs"]),
      evidenceIds: [txR.evidenceId, rcR.evidenceId],
      ...(typeof (rc?.["blockNumber"] ?? tx?.["blockNumber"]) === "string"
        ? { blockNumber: String(rc?.["blockNumber"] ?? tx?.["blockNumber"]) }
        : {}),
      ...(typeof rc?.["gasUsed"] === "string" ? { gasUsed: rc["gasUsed"] } : {}),
      ...(typeof rc?.["blockHash"] === "string" ? { blockHash: rc["blockHash"] } : {}),
      ...(typeof (tx?.["from"] ?? rc?.["from"]) === "string"
        ? { from: String(tx?.["from"] ?? rc?.["from"]) }
        : {}),
      ...((tx?.["to"] ?? rc?.["to"]) !== undefined
        ? { to: (tx?.["to"] ?? rc?.["to"]) as string | null }
        : {}),
    };
    const input = typeof tx?.["input"] === "string" ? (tx["input"] as Hex) : undefined;
    if (
      input &&
      input.toLowerCase().startsWith(CROSSVM_SELECTOR) &&
      String(evm.to ?? "").toLowerCase() === CROSSVM_ADDRESS
    ) {
      try {
        const d = decodeFunctionData({ abi: CROSSVM_ABI, data: input });
        const [vm, target, payload] = d.args as readonly [number, string, Hex];
        const bytes = Buffer.from(payload.slice(2), "hex");
        evm.precompileCall = {
          targetVm: vm,
          targetContract: target,
          payloadBytes: bytes.length,
          payloadUtf8: bytes.toString("utf8"),
        };
      } catch {
        out.gaps.push("Input targets the precompile but did not decode against the canonical ABI.");
      }
    } else if (evm.to) {
      out.gaps.push(
        "The EVM transaction does not call 0x…0901 directly; any bridge call happens in an internal call that public RPC cannot trace. CrossVM facts below come from chain events only.",
      );
    }
    out.evm = evm;
    out.status = status;
    out.hash = h.evm;
  } else if (evmUnavailable) {
    out.gaps.push(
      `EVM lane unavailable (${txR.status === "unavailable" ? txR.reason : rcR.status === "unavailable" ? rcR.reason : "rpc error"}).`,
    );
  }

  // --- Cosmos lane
  let cosmosTx: CosmosTxResponse | undefined;
  let cosmosObs: Observed<unknown> | undefined;
  const wantsEvmFirst = h.hasPrefix || out.evm !== undefined;
  if (wantsEvmFirst && out.evm) {
    const s = await deps.rest.cosmosTxByEthHash(h.evm);
    cosmosObs = s;
    note(s.evidenceId);
    if (s.status === "ok" && s.value.tx_responses.length > 0) cosmosTx = s.value.tx_responses[0];
    else if (s.status !== "ok")
      out.gaps.push("Cosmos lane lookup by ethereumTxHash unavailable; events could not be read.");
  }
  if (!cosmosTx && (!h.hasPrefix || !out.evm)) {
    const s = await deps.rest.cosmosTx(h.cosmos);
    cosmosObs = s;
    note(s.evidenceId);
    if (s.status === "ok") cosmosTx = s.value.tx_response;
  }
  if (cosmosTx) {
    out.cosmos = {
      hash: cosmosTx.txhash,
      height: cosmosTx.height,
      ...(cosmosTx.code !== undefined ? { code: cosmosTx.code } : {}),
      ...(cosmosTx.gas_used ? { gasUsed: cosmosTx.gas_used } : {}),
      ...(cosmosTx.timestamp ? { timestamp: cosmosTx.timestamp } : {}),
      evidenceIds: cosmosObs ? [cosmosObs.evidenceId] : [],
    };
    out.crossvmEvents = parseCrossVmEvents(cosmosTx.events);
    // exact link: the Cosmos tx's ethereum_tx event names the EVM hash
    const ethAttr = cosmosTx.events
      .filter((e) => e.type === "ethereum_tx")
      .flatMap((e) => e.attributes)
      .find((a) => a.key === "ethereumTxHash")?.value;
    if (out.evm && ethAttr && ethAttr.toLowerCase() === out.evm.hash) {
      out.correlations.push({
        fromId: out.evm.hash,
        toId: cosmosTx.txhash,
        relation: "evm_tx_is_cosmos_tx",
        confidence: "exact",
        evidenceIds: cosmosObs ? [cosmosObs.evidenceId] : [],
        explanation: "The Cosmos tx's ethereum_tx event carries ethereumTxHash equal to this EVM hash.",
      });
    } else if (!out.evm && ethAttr) {
      // Cosmos hash given: fetch the EVM view too
      const e2 = ethAttr.toLowerCase();
      const [t2, r2] = await Promise.all([
        deps.evm.call("eth_getTransactionByHash", [e2]),
        deps.evm.call("eth_getTransactionReceipt", [e2]),
      ]);
      note(t2.evidenceId, r2.evidenceId);
      if (r2.status === "ok" && r2.result && typeof r2.result === "object") {
        const rc2 = r2.result as Record<string, unknown>;
        out.evm = {
          hash: e2,
          status: rc2["status"] === "0x1" ? "success" : rc2["status"] === "0x0" ? "reverted" : "unknown",
          logs: logsOf(rc2["logs"]),
          evidenceIds: [t2.evidenceId, r2.evidenceId],
          ...(typeof rc2["blockNumber"] === "string" ? { blockNumber: rc2["blockNumber"] } : {}),
          ...(typeof rc2["gasUsed"] === "string" ? { gasUsed: rc2["gasUsed"] } : {}),
          ...(typeof rc2["blockHash"] === "string" ? { blockHash: rc2["blockHash"] } : {}),
        };
        out.status = out.evm.status;
        out.correlations.push({
          fromId: e2,
          toId: cosmosTx.txhash,
          relation: "evm_tx_is_cosmos_tx",
          confidence: "exact",
          evidenceIds: cosmosObs ? [cosmosObs.evidenceId] : [],
          explanation: "The Cosmos tx's ethereum_tx event names this EVM hash.",
        });
      }
    }
    // After the EVM view exists on both entry paths, so the cross-checks can compare both sides.
    out.storedOutcome = storedOutcomeOf(cosmosTx, out, cosmosObs ? [cosmosObs.evidenceId] : []);
    if (out.status === "unknown" && !out.evm)
      out.status = cosmosTx.code === 0 ? "success" : cosmosTx.code !== undefined ? "reverted" : "unknown";
    for (const ev of out.crossvmEvents) {
      const id = ev.attributes["message_id"];
      if (id)
        out.correlations.push({
          fromId: cosmosTx.txhash,
          toId: id,
          relation: "transaction_contains_event",
          confidence: "exact",
          evidenceIds: cosmosObs ? [cosmosObs.evidenceId] : [],
          explanation: `${ev.type} event with message_id ${id} is part of this Cosmos tx's events.`,
        });
    }
  } else if (
    cosmosObs &&
    cosmosObs.status !== "ok" &&
    !(cosmosObs.status === "http-error" && cosmosObs.httpStatus === 404)
  ) {
    out.gaps.push("Cosmos lane unavailable; CrossVM events could not be read.");
  }
  if (!out.evm && !cosmosTx) {
    // "not_found" requires a definitive miss on every lane; an unavailable lane leaves the answer unknown.
    const evmMiss = !evmUnavailable && !tx && !rc;
    const cosmosMiss =
      cosmosObs !== undefined &&
      ((cosmosObs.status === "http-error" && cosmosObs.httpStatus === 404) || cosmosObs.status === "ok");
    out.status = evmMiss && cosmosMiss ? "not_found" : "unknown";
    if (out.status === "unknown")
      out.gaps.push(
        "Transaction could not be located and at least one lane was unavailable, so absence is not asserted.",
      );
  }

  // --- Message records (only by exact ids from events or the user)
  const ids = new Set<string>(opts.messageIds ?? []);
  for (const ev of out.crossvmEvents) {
    const id = ev.attributes["message_id"];
    if (id) ids.add(id);
  }
  for (const id of ids) {
    const m = await lookupMessage(deps.rest, id);
    out.messages.push(m);
    note(...m.evidenceIds);
    const hasEvent = out.crossvmEvents.some((e) => e.attributes["message_id"] === id);
    if (m.state === "found" && hasEvent)
      out.correlations.push({
        fromId: id,
        toId: id,
        relation: "event_identifies_message",
        confidence: "exact",
        evidenceIds: m.evidenceIds,
        explanation: "A tx event and the message query share this exact message_id.",
      });
  }

  // --- Sync vs async (separate execution models; never merged)
  const requests = out.crossvmEvents.filter((e) => e.type === "crossvm_request");
  const responses = out.crossvmEvents.filter((e) => e.type === "crossvm_response");
  if (requests.length === 0) {
    out.executionModel = {
      value: "none-detected",
      basis: "No crossvm_request event in this transaction's events.",
    };
  } else if (responses.length >= requests.length && out.messages.every((m) => m.state !== "found")) {
    out.executionModel = {
      value: "in-transaction (sync)",
      basis:
        "request and response events were emitted inside the same transaction and no durable message record exists for the id(s) (INFERRED from observed behaviour; docs say the sync path is atomic with the EVM tx).",
    };
  } else if (
    out.messages.some(
      (m) =>
        m.state === "found" && m.record && (m.record.status === "pending" || m.record.status === "timed_out"),
    )
  ) {
    out.executionModel = {
      value: "queued (async)",
      basis: "A durable message record exists with a queue lifecycle status.",
    };
  } else if (out.messages.some((m) => m.state === "found")) {
    out.executionModel = {
      value: "queued (async)",
      basis: "A durable message record exists; lifecycle taken from its status field.",
    };
  } else {
    out.executionModel = {
      value: "unknown",
      basis: "Request event without a same-transaction response and without a durable record.",
    };
  }
  for (const r of responses) {
    const id = r.attributes["message_id"];
    if (id && requests.some((q) => q.attributes["message_id"] === id)) {
      out.correlations.push({
        fromId: id,
        toId: id,
        relation: "message_result",
        confidence: "exact",
        evidenceIds: [],
        explanation: `crossvm_request and crossvm_response share message_id ${id}; status attribute = ${r.attributes["status"] ?? "(absent)"}.`,
      });
    }
  }

  // --- Replay a reverted tx at the previous block to get revert data (documented workaround)
  if (
    opts.replayRevert &&
    out.evm?.status === "reverted" &&
    tx &&
    typeof tx["input"] === "string" &&
    out.evm.blockNumber &&
    out.evm.from &&
    out.evm.to
  ) {
    const prev = "0x" + (BigInt(out.evm.blockNumber) - 1n).toString(16);
    out.replay = await runRawDryRun(
      { from: out.evm.from, to: out.evm.to, data: tx["input"] as Hex, blockTag: prev },
      deps.evm,
    );
    out.replay.notes.push(
      `Replayed at block ${prev} (the block before inclusion). State may differ from the exact in-block state: INFERRED, not a trace.`,
    );
    note(...out.replay.evidenceIds);
  }

  // --- Capability probes (read-only)
  if (opts.probeTraces !== false) {
    for (const m of TRACE_METHODS) {
      const p = await deps.evm.call(m, m === "debug_traceCall" ? [{}, "latest"] : [h.evm]);
      note(p.evidenceId);
      const unavailable =
        p.status === "rpc-error" &&
        (p.code === -32601 || /does not exist|not available|not supported/i.test(p.message));
      out.traces.push({
        method: m,
        available: p.status === "ok",
        detail:
          p.status === "ok"
            ? "method answered"
            : p.status === "rpc-error"
              ? `${unavailable ? "unavailable" : "error"}: ${p.message}`
              : `endpoint unavailable: ${p.reason}`,
        evidenceId: p.evidenceId,
      });
    }
    if (
      out.traces
        .filter((t) => t.method.startsWith("debug_") || t.method.startsWith("trace_"))
        .every((t) => !t.available)
    )
      out.gaps.push(
        "TRACE_METHOD_UNAVAILABLE: no trace method is available on this endpoint; no internal call tree is shown.",
      );
  }
  return out;
}

/**
 * Decodes the stored execution outcome and cross-checks it against the EVM receipt.
 * The outcome is only reported as matching when every identifier that both sides carry agrees.
 */
function storedOutcomeOf(
  cosmosTx: CosmosTxResponse,
  out: TransactionInspection,
  evidenceIds: string[],
): StoredOutcomeView {
  const decode = decodeTxMsgData(cosmosTx.data);
  const checks: OutcomeCheck[] = [];
  let revert: RevertReason | undefined;
  if (decode.status === "decoded" && decode.eth) {
    const e = decode.eth;
    const evm = out.evm;
    checks.push({
      name: "hash_matches_receipt",
      passed: evm && e.hash ? e.hash.toLowerCase() === evm.hash.toLowerCase() : null,
      detail: evm && e.hash ? `stored ${e.hash}` : "no EVM receipt to compare",
    });
    checks.push({
      name: "block_hash_matches_receipt",
      passed:
        evm?.blockHash && e.blockHash ? e.blockHash.toLowerCase() === evm.blockHash.toLowerCase() : null,
      detail:
        evm?.blockHash && e.blockHash ? `stored ${e.blockHash}` : "block hash not available on both sides",
    });
    checks.push({
      name: "height_matches_block",
      passed: evm?.blockNumber ? BigInt(evm.blockNumber) === BigInt(cosmosTx.height) : null,
      detail: evm?.blockNumber
        ? `Cosmos height ${cosmosTx.height}, EVM block ${BigInt(evm.blockNumber)}`
        : "no EVM block to compare",
    });
    checks.push({
      name: "gas_matches_receipt",
      passed: evm?.gasUsed && e.gasUsed ? BigInt(evm.gasUsed) === BigInt(e.gasUsed) : null,
      detail:
        evm?.gasUsed && e.gasUsed
          ? `stored ${e.gasUsed}, receipt ${BigInt(evm.gasUsed)}`
          : "gas not available on both sides",
    });
    if (e.vmError !== undefined || evm?.status === "reverted") revert = decodeRevertData(e.ret);
  }
  return { decode, ...(revert ? { revert } : {}), checks, evidenceIds };
}
