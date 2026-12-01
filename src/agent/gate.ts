import { analyzeAgent } from "./analyze.js";
import { readAgentSnapshot } from "./chain.js";
import { newNonce, signIntent, verifyIntent, type IntentVerdict, type NonceStore } from "./intent.js";
import { readTxRecorded, sealPayment } from "./payments.js";
import { agentPay, toUqor, type Actors, type PaymentResult, type TxContext } from "./tx.js";
import type { TransportEvidence } from "../evidence/transport.js";

export interface Bill {
  to: string;
  qor: string;
  memo?: string;
}

export interface GatedResult {
  verdict: IntentVerdict;
  /** Present only when the request passed verification and was sent to the chain. */
  payment?: PaymentResult;
  recordId?: string;
  recordStatus?: string;
  recordClass?: string;
}

/**
 * One payment through every gate: sign an intent with the agent key, re-read the chain, verify the intent (signature,
 * linked and active key, expiry, nonce, recipient allowlist), and only then send it. The chain's spending rules still
 * decide the payment; the result carries the chain's own decision, read back from the included transaction.
 */
export async function gatedPay(o: {
  tc: TxContext;
  actors: Actors;
  sink: TransportEvidence;
  now: () => Date;
  fetchImpl?: typeof fetch;
  bill: Bill;
  allowedRecipients?: readonly string[];
  nonces: NonceStore;
}): Promise<GatedResult> {
  const { tc, actors: a, sink, now, bill } = o;
  const t0 = now();
  const signed = signIntent(a.agent.sk, {
    chainId: tc.chainId,
    account: a.owner.cosmos,
    keyHex: a.agent.pkHex,
    to: bill.to,
    uqor: toUqor(bill.qor),
    nonce: newNonce(),
    issuedAt: t0.toISOString(),
    expiresAt: new Date(t0.getTime() + 120_000).toISOString(),
  });
  // Re-read the chain for every payment: a key revoked or a rule changed since the last one must stop this one.
  const read = await readAgentSnapshot({
    rest: tc.rest,
    address: a.owner.cosmos,
    sink,
    now,
    ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}),
  });
  const verdict = verifyIntent(signed, {
    ...(o.allowedRecipients ? { allowedRecipients: o.allowedRecipients } : {}),
    analysis: analyzeAgent(read.snapshot, now()),
    chainId: tc.chainId,
    now: now(),
    nonces: o.nonces,
  });
  if (!verdict.accepted) return { verdict };
  const ids: string[] = [];
  const payment = await agentPay(tc, a, bill.to, toUqor(bill.qor), bill.memo ?? "agent payment", (h) =>
    readTxRecorded(sink, tc.rest, h, ids, now, o.fetchImpl),
  );
  const rec = sealPayment(sink, payment, ids, now());
  return { verdict, payment, recordId: rec.id, recordStatus: rec.verification.status, recordClass: rec.class };
}
