import { ed25519 } from "@noble/curves/ed25519";
import { describe, expect, it } from "vitest";
import { analyzeAgent } from "../../src/agent/analyze.js";
import {
  MAX_TTL_SECONDS,
  MemoryNonceStore,
  parseIntent,
  renderIntent,
  signIntent,
  verifyIntent,
  type Intent,
} from "../../src/agent/intent.js";
import type { AgentSnapshot, RuleView } from "../../src/agent/model.js";

const ACCOUNT = "qor14kxn8utcs8g6dyz8tudksztp0q7y4fczh08jea";
const TO = "qor1e6r43qcymdu0mksakklylt35n8k58ns2santd2";
const NOW = new Date("2026-12-01T16:00:00.000Z");
const sk = ed25519.utils.randomPrivateKey();
const keyHex = Buffer.from(ed25519.getPublicKey(sk)).toString("hex");

const rule: RuleView = {
  id: "agent",
  enabled: true,
  perTxLimit: 1_000_000n,
  dailyLimit: 3_000_000n,
  allowedDenoms: ["uqor"],
  allowedEvmCalls: [],
  denomLimits: [],
};
function snapshot(over: Partial<AgentSnapshot["keys"][number]> = {}): AgentSnapshot {
  return {
    address: ACCOUNT,
    observedAt: NOW.toISOString(),
    accountRules: [rule],
    keyRules: [],
    keys: [
      {
        scheme: "ed25519",
        pubkeyHex: keyHex,
        permissions: ["send"],
        expiryUnix: BigInt(Math.floor(NOW.getTime() / 1000) + 86_400),
        label: "demo",
        revoked: false,
        hasSpendRule: false,
        ...over,
      },
    ],
    window: null,
    permissionSchema: null,
  };
}
const intent = (o: Partial<Intent> = {}): Intent => ({
  chainId: "qorechain-diana",
  account: ACCOUNT,
  keyHex,
  to: TO,
  uqor: 500_000n,
  nonce: "00112233445566778899aabbccddeeff",
  issuedAt: "2026-12-01T15:59:50.000Z",
  expiresAt: "2026-12-01T16:04:50.000Z",
  ...o,
});
const verify = (
  signed: ReturnType<typeof signIntent>,
  nonces = new MemoryNonceStore(),
  snap = snapshot(),
  now = NOW,
) => verifyIntent(signed, { analysis: analyzeAgent(snap, now), chainId: "qorechain-diana", now, nonces });
const failed = (v: ReturnType<typeof verify>) => v.checks.filter((c) => !c.passed).map((c) => c.name);

describe("signed payment intents", () => {
  it("round-trips the text and accepts a valid intent", () => {
    const i = intent();
    expect(parseIntent(renderIntent(i))).toEqual(i);
    const v = verify(signIntent(sk, i));
    expect(v.accepted).toBe(true);
    expect(v.advisories).toEqual([]);
  });

  it("rejects text that does not re-render identically", () => {
    expect(parseIntent(renderIntent(intent()) + "\n")).toBeNull();
    expect(parseIntent(renderIntent(intent()).replace("amount: 500000", "amount: 0500000"))).toBeNull();
    expect(parseIntent("nonsense")).toBeNull();
  });

  it("rejects a tampered amount", () => {
    const s = signIntent(sk, intent());
    const t = { ...s, text: s.text.replace("500000", "900000") };
    expect(failed(verify(t))).toContain("signature");
  });

  it("rejects a signature from a key that is not the named key", () => {
    const other = ed25519.utils.randomPrivateKey();
    expect(failed(verify(signIntent(other, intent())))).toContain("signature");
  });

  it("rejects an unlinked, revoked or expired key", () => {
    const s = signIntent(sk, intent());
    expect(failed(verify(s, new MemoryNonceStore(), { ...snapshot(), keys: [] }))).toContain("key_linked");
    expect(failed(verify(s, new MemoryNonceStore(), snapshot({ revoked: true })))).toContain("key_active");
    expect(failed(verify(s, new MemoryNonceStore(), snapshot({ expiryUnix: 1n })))).toContain("key_active");
  });

  it("rejects an expired intent, a too-long lifetime and a wrong chain or account", () => {
    expect(
      failed(
        verify(
          signIntent(sk, intent()),
          new MemoryNonceStore(),
          snapshot(),
          new Date("2026-12-01T16:10:00Z"),
        ),
      ),
    ).toContain("not_expired");
    const long = intent({
      expiresAt: new Date(Date.parse("2026-12-01T15:59:50Z") + (MAX_TTL_SECONDS + 1) * 1000).toISOString(),
    });
    expect(failed(verify(signIntent(sk, long)))).toContain("lifetime");
    expect(failed(verify(signIntent(sk, intent({ chainId: "qorechain-vladi" }))))).toContain("chain");
    expect(failed(verify(signIntent(sk, intent({ account: TO }))))).toContain("account");
  });

  it("rejects a replay, and consumes a nonce only when every check passed", () => {
    const nonces = new MemoryNonceStore();
    const s = signIntent(sk, intent());
    expect(verify(s, nonces).accepted).toBe(true);
    expect(failed(verify(s, nonces))).toContain("nonce_unused");
    const bad = signIntent(
      ed25519.utils.randomPrivateKey(),
      intent({ nonce: "ffffffffffffffffffffffffffffffff" }),
    );
    expect(verify(bad, nonces).accepted).toBe(false);
    expect(nonces.has("ffffffffffffffffffffffffffffffff")).toBe(false);
  });

  it("warns, without rejecting, when the amount exceeds the chain's limits", () => {
    const v = verify(signIntent(sk, intent({ uqor: 5_000_000n })));
    expect(v.accepted).toBe(true);
    expect(v.advisories.join(" ")).toContain("per-payment limit");
  });
});

describe("recipient allowlist", () => {
  const ctx = (allowed?: string[]) => ({
    analysis: analyzeAgent(snapshot(), NOW),
    chainId: "qorechain-diana",
    now: NOW,
    nonces: new MemoryNonceStore(),
    ...(allowed ? { allowedRecipients: allowed } : {}),
  });
  it("accepts a listed recipient and rejects any other", () => {
    expect(verifyIntent(signIntent(sk, intent()), ctx([TO])).accepted).toBe(true);
    const v = verifyIntent(signIntent(sk, intent()), ctx([ACCOUNT]));
    expect(v.accepted).toBe(false);
    expect(v.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(["recipient_allowed"]);
  });
  it("does not check recipients when no list is given", () => {
    expect(
      verifyIntent(signIntent(sk, intent()), ctx()).checks.some((c) => c.name === "recipient_allowed"),
    ).toBe(false);
  });
});
