import { decodeMsgResponses } from "../core/protobuf.js";
import type { TransportEvidence } from "../evidence/transport.js";
import { sealRecord } from "../evidence/seal.js";
import type { Check, EvidenceRecord } from "../evidence/types.js";
import { recordingFetch } from "./chain.js";
import { toJson } from "./evidence.js";
import type { PaymentResult } from "./tx.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reads an included transaction from the REST API through the evidence layer (class: on-chain record). */
export async function readTxRecorded(
  sink: TransportEvidence,
  rest: string,
  hash: string,
  ids: string[],
  now: () => Date,
  fetchImpl?: typeof fetch,
): Promise<{ code: number; events: unknown[]; msgResponses: unknown[] } | null> {
  const f = recordingFetch(sink, rest, ids, now, fetchImpl, new Map(), "committed");
  for (let i = 0; i < 8; i++) {
    await sleep(i === 0 ? 3000 : 2500);
    const r = await f(`${rest.replace(/\/+$/, "")}/cosmos/tx/v1beta1/txs/${encodeURIComponent(hash)}`);
    if (r.status === 200) {
      const j = (await r.json()) as { tx_response?: { code?: number; events?: unknown[]; data?: string } };
      return {
        code: j.tx_response?.code ?? 0,
        events: j.tx_response?.events ?? [],
        msgResponses: decodeMsgResponses(j.tx_response?.data),
      };
    }
  }
  return null;
}

/**
 * Seals the outcome of one agent payment. A payment decided inside a block is derived from the sealed read of that
 * transaction (class: on-chain record). A refusal before inclusion has no on-chain record and no stored raw response, so
 * it is sealed as an unverified observation and says so.
 */
export function sealPayment(sink: TransportEvidence, p: PaymentResult, premiseIds: readonly string[], now: Date): EvidenceRecord {
  const iso = now.toISOString();
  const premises = premiseIds.map((id) => sink.store.get(id)).filter((r): r is EvidenceRecord => r !== undefined);
  const inBlock = p.outcome === "paid" || p.outcome === "refused_in_block";
  // The raw events and responses stay in the sealed transaction read; the record keeps only the decision.
  const value: Partial<PaymentResult> = { ...p };
  delete value.events;
  delete value.msgResponses;
  const allVerified = premises.length > 0 && premises.every((r) => r.verification.status === "verified");
  const checks: Check[] = inBlock
    ? [
        { name: "transaction_read_from_chain", passed: allVerified ? true : null, detail: allVerified ? "the transaction was read back and the read is verified" : "the read-back is missing or not verified" },
        { name: "outcome_decoded", passed: true, detail: "decoded from the transaction's authenticated-execution events" },
      ]
    : [
        { name: "transaction_read_from_chain", passed: null, detail: "refused before inclusion: there is no on-chain record" },
        { name: "outcome_decoded", passed: null, detail: "the node's refusal text was captured, but no raw response was stored" },
      ];
  const base = {
    subject: `agent-payment:${p.txHash ?? "not-included"}`,
    createdAt: iso,
    network: { ...sink.opts.network },
    source: { kind: "sdk" as const, endpoint: "qoretrail", method: "agent/payment", clientVersion: sink.opts.clientVersion },
    ...(p.txHash ? { identifiers: { cosmosTxHash: p.txHash } } : {}),
    observedAt: iso,
    availability: "ok" as const,
    value: toJson(value),
    valueSchema: "qoretrail/agent-payment/v1",
    freshness: { policy: inBlock ? "immutable-once-committed" : "point-in-time" },
    redaction: { applied: false, rules: [] },
  };
  const profile = { name: "agent.payment.v1", checks: ["transaction_read_from_chain", "outcome_decoded"] };
  if (inBlock && premises.length > 0)
    return sink.add(
      sealRecord({
        draft: { ...base, derivation: { rule: "qoretrail/agent-payment/v1", premises: [...premiseIds], ruleSources: [] } },
        premiseClasses: premises.map((r) => r.class),
        profile,
        method: "authenticated-execution events of the included transaction",
        checks,
        premisesVerified: allVerified,
        verifiedAt: iso,
      }),
    );
  return sink.add(
    sealRecord({
      draft: base,
      class: sink.opts.transport === "fixture" ? "test_fixture" : "live_observation",
      profile,
      method: "node response to the broadcast",
      checks,
    }),
  );
}
