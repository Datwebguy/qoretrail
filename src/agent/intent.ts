import { ed25519 } from "@noble/curves/ed25519";
import type { AgentAnalysis } from "./analyze.js";

/**
 * Signed payment intents: authenticated messaging between an agent and whatever submits its payments.
 *
 * An intent is a short text that names the chain, the owner account, the agent key, the recipient, the amount, a random
 * nonce and an expiry. The agent signs it with its linked ed25519 key. A verifier accepts it only if the signature is
 * valid, the key is an active linked key of that account, the intent has not expired, and its nonce was never seen.
 * Intents are not on-chain objects: the chain's spending rules still decide every payment. Verification only keeps
 * forged, stale and replayed requests from reaching the chain.
 */

export const INTENT_TAG = "qoretrail.intent.v1";
/** Longest lifetime a verifier accepts, regardless of what the intent claims. */
export const MAX_TTL_SECONDS = 600;

export interface Intent {
  chainId: string;
  account: string;
  keyHex: string;
  to: string;
  uqor: bigint;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
}

export interface SignedIntent {
  text: string;
  signatureHex: string;
}

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const NONCE = /^[0-9a-f]{32}$/;
const ADDR = /^qor1[02-9ac-hj-np-z]{38,58}$/;

/** The exact text that is signed. */
export function renderIntent(i: Intent): string {
  return [
    INTENT_TAG,
    `chain: ${i.chainId}`,
    `account: ${i.account}`,
    `key: ${i.keyHex}`,
    "action: send",
    `to: ${i.to}`,
    `amount: ${i.uqor} uqor`,
    `nonce: ${i.nonce}`,
    `issued: ${i.issuedAt}`,
    `expires: ${i.expiresAt}`,
  ].join("\n");
}

/** Parses an intent text strictly: re-rendering the result must reproduce the input byte for byte. */
export function parseIntent(text: string): Intent | null {
  const lines = text.split("\n");
  if (lines.length !== 10 || lines[0] !== INTENT_TAG) return null;
  const f = (n: number, k: string): string | null => (lines[n]!.startsWith(`${k}: `) ? lines[n]!.slice(k.length + 2) : null);
  const amount = f(6, "amount");
  const m = amount?.match(/^(0|[1-9]\d{0,38}) uqor$/);
  const [chainId, account, keyHex, to, nonce, issuedAt, expiresAt] = [f(1, "chain"), f(2, "account"), f(3, "key"), f(5, "to"), f(7, "nonce"), f(8, "issued"), f(9, "expires")];
  if (!m || f(4, "action") !== "send" || !chainId || !account || !keyHex || !to || !nonce || !issuedAt || !expiresAt) return null;
  const i: Intent = { chainId, account, keyHex, to, uqor: BigInt(m[1]!), nonce, issuedAt, expiresAt };
  return renderIntent(i) === text ? i : null;
}

export function newNonce(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return hex(random(16));
}

export function signIntent(sk: Uint8Array, i: Intent): SignedIntent {
  const text = renderIntent(i);
  return { text, signatureHex: hex(ed25519.sign(new TextEncoder().encode(text), sk)) };
}

/** Where used nonces are remembered. A nonce is consumed only when every other check has passed. */
export interface NonceStore {
  has(nonce: string): boolean;
  add(nonce: string): void;
}

export class MemoryNonceStore implements NonceStore {
  private readonly seen = new Set<string>();
  has(n: string): boolean {
    return this.seen.has(n);
  }
  add(n: string): void {
    this.seen.add(n);
  }
}

export interface IntentCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface IntentVerdict {
  accepted: boolean;
  intent: Intent | null;
  checks: IntentCheck[];
  /** Facts the chain will enforce anyway, shown so a refusal is not a surprise. Never part of `accepted`. */
  advisories: string[];
}

export function verifyIntent(
  signed: SignedIntent,
  ctx: { analysis: AgentAnalysis; chainId: string; now: Date; nonces: NonceStore; allowedRecipients?: readonly string[] },
): IntentVerdict {
  const checks: IntentCheck[] = [];
  const add = (name: string, passed: boolean, detail: string) => checks.push({ name, passed, detail });
  const done = (intent: Intent | null, advisories: string[] = []): IntentVerdict => ({
    accepted: checks.length > 0 && checks.every((c) => c.passed),
    intent,
    checks,
    advisories,
  });

  const intent = parseIntent(signed.text);
  add("format", intent !== null, intent ? "the text is a well-formed intent" : "the text is not a well-formed intent");
  if (!intent) return done(null);

  add("chain", intent.chainId === ctx.chainId, `intent names ${intent.chainId}, verifier expects ${ctx.chainId}`);
  add("account", intent.account === ctx.analysis.address, `intent is for ${intent.account}`);
  add("recipient", ADDR.test(intent.to), "the recipient is a qor1 address");
  if (ctx.allowedRecipients) {
    const ok = ctx.allowedRecipients.includes(intent.to);
    add("recipient_allowed", ok, ok ? "the recipient is on the allowlist" : "the recipient is not on the allowlist");
  }
  add("nonce_format", NONCE.test(intent.nonce), "the nonce is 128 random bits in hex");

  let sigOk: boolean;
  try {
    sigOk = /^[0-9a-f]{128}$/.test(signed.signatureHex) && /^[0-9a-f]{64}$/.test(intent.keyHex) &&
      ed25519.verify(signed.signatureHex, new TextEncoder().encode(signed.text), intent.keyHex);
  } catch {
    sigOk = false;
  }
  add("signature", sigOk, sigOk ? "ed25519 signature matches the named key" : "signature does not match the named key");

  const key = ctx.analysis.keys.find((k) => k.pubkeyHex.toLowerCase() === intent.keyHex);
  add("key_linked", key !== undefined, key ? `the key is linked to the account (${key.label})` : "the key is not linked to the account");
  add("key_active", key?.status === "active", key ? `the key is ${key.status}` : "no such key");

  const issued = Date.parse(intent.issuedAt);
  const expires = Date.parse(intent.expiresAt);
  const now = ctx.now.getTime();
  const wellTimed = Number.isFinite(issued) && Number.isFinite(expires) && new Date(issued).toISOString() === intent.issuedAt && new Date(expires).toISOString() === intent.expiresAt;
  add("timestamps", wellTimed, wellTimed ? "timestamps are valid" : "timestamps are not ISO-8601 UTC");
  if (wellTimed) {
    add("lifetime", expires > issued && expires - issued <= MAX_TTL_SECONDS * 1000, `lifetime is ${(expires - issued) / 1000}s (max ${MAX_TTL_SECONDS}s)`);
    add("not_expired", now < expires, now < expires ? "the intent has not expired" : "the intent has expired");
    add("not_from_future", issued <= now + 30_000, "issued time is not in the future (30s clock skew allowed)");
  }

  const fresh = !ctx.nonces.has(intent.nonce);
  add("nonce_unused", fresh, fresh ? "the nonce has not been seen" : "the nonce was already used (replay)");

  const advisories: string[] = [];
  const cap = key?.denoms.find((d) => d.denom === "uqor");
  if (cap && cap.perTx.kind === "bounded" && intent.uqor > cap.perTx.amount)
    advisories.push(`the amount exceeds the key's per-payment limit of ${cap.perTx.amount} uqor; the chain will refuse it`);
  if (cap && cap.daily.kind === "bounded" && intent.uqor > cap.daily.amount)
    advisories.push(`the amount exceeds the key's daily limit of ${cap.daily.amount} uqor; the chain will refuse it`);
  if (key && !cap) advisories.push("no native-token cap was found for this key; the chain decides");

  const verdict = done(intent, advisories);
  if (verdict.accepted) ctx.nonces.add(intent.nonce);
  return verdict;
}
