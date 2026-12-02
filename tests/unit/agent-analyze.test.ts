import { describe, expect, it } from "vitest";
import { VALUE_PERMISSIONS as SDK_VALUE_PERMISSIONS } from "@qorechain/sdk";
import { toFunctionSelector } from "viem";
import {
  RECIPIENT_FUNCTIONS,
  VALUE_PERMISSIONS,
  analyzeAgent,
  utcDaysUntil,
} from "../../src/agent/analyze.js";
import type { AgentSnapshot, KeyView, RuleView } from "../../src/agent/model.js";

// Test data only: hand-built snapshots with hand-computed expectations. Not network results.
const NOW = new Date("2026-12-01T23:00:00Z");
const unix = (iso: string) => BigInt(Math.floor(new Date(iso).getTime() / 1000));
const TOKEN = "0x1111111111111111111111111111111111111111";
const rule = (o: Partial<RuleView> = {}): RuleView => ({
  id: "r1",
  enabled: true,
  perTxLimit: 1_000_000n,
  dailyLimit: 3_000_000n,
  allowedDenoms: ["uqor"],
  allowedEvmCalls: [],
  denomLimits: [],
  ...o,
});
const key = (o: Partial<KeyView> = {}): KeyView => ({
  scheme: "ed25519",
  pubkeyHex: "aa".repeat(32),
  permissions: ["send"],
  expiryUnix: unix("2026-12-03T01:00:00Z"),
  label: "agent",
  revoked: false,
  hasSpendRule: false,
  ...o,
});
// The permission list the testnet published on 2026-12-01 (recorded; test data here).
const SCHEMA = {
  permissions: ["all", "send", "delegate", "withdraw", "vote", "evm", "wasm", "svm", "amm", "ibc", "deploy"],
  messages: { amm: ["/qorechain.amm.v1.MsgSwap"], send: ["/cosmos.bank.v1beta1.MsgSend"] },
};
const snap = (o: Partial<AgentSnapshot> = {}): AgentSnapshot => ({
  address: "qor1test",
  observedAt: NOW.toISOString(),
  accountRules: [rule()],
  keyRules: [],
  keys: [key()],
  window: null,
  permissionSchema: SCHEMA,
  ...o,
});

describe("utcDaysUntil", () => {
  it("counts UTC calendar days, both ends included", () => {
    expect(utcDaysUntil(NOW, unix("2026-12-03T01:00:00Z"))).toBe(3); // Dec 1, 2, 3
    expect(utcDaysUntil(new Date("2026-12-01T12:00:00Z"), unix("2026-12-01T20:00:00Z"))).toBe(1);
    expect(utcDaysUntil(NOW, unix("2026-12-01T22:00:00Z"))).toBe(0); // already expired
  });
});

describe("worst case per key", () => {
  it("daily limit times UTC days until expiry, per-tx limit kept", () => {
    const a = analyzeAgent(snap(), NOW);
    const k = a.keys[0]!;
    expect(k.status).toBe("active");
    expect(k.utcDaysUntilExpiry).toBe(3);
    const q = k.denoms.find((d) => d.denom === "uqor")!;
    expect(q.daily).toEqual({ kind: "bounded", amount: 3_000_000n });
    expect(q.untilExpiry).toEqual({ kind: "bounded", amount: 9_000_000n });
    expect(q.perTx).toEqual({ kind: "bounded", amount: 1_000_000n });
  });
  it("zero means no limit and is flagged", () => {
    const a = analyzeAgent(snap({ accountRules: [rule({ dailyLimit: 0n, perTxLimit: 0n })] }), NOW);
    const q = a.keys[0]!.denoms[0]!;
    expect(q.daily.kind).toBe("unbounded");
    expect(q.untilExpiry.kind).toBe("unbounded");
    expect(a.keys[0]!.findings.map((f) => f.code)).toEqual(
      expect.arrayContaining(["NO_DAILY_LIMIT", "NO_PER_TX_LIMIT"]),
    );
  });
  it("a denom_limits entry replaces the rule-level limits for that denom only", () => {
    const r = rule({
      allowedDenoms: ["uqor", "erc20/" + TOKEN],
      denomLimits: [{ denom: "erc20/" + TOKEN, perTxLimit: "500", dailyLimit: "900" }],
    });
    const a = analyzeAgent(snap({ accountRules: [r] }), NOW);
    const t = a.keys[0]!.denoms.find((d) => d.denom.startsWith("erc20/"))!;
    expect(t.source).toBe("denom_limit");
    expect(t.daily).toEqual({ kind: "bounded", amount: 900n });
    expect(a.keys[0]!.denoms.find((d) => d.denom === "uqor")!.source).toBe("rule");
  });
  it("no allowed list adds an any-other-denom row and a warning", () => {
    const a = analyzeAgent(snap({ accountRules: [rule({ allowedDenoms: [] })] }), NOW);
    expect(a.keys[0]!.denoms.map((d) => d.denom)).toContain("(any other denom)");
    expect(a.keys[0]!.findings.map((f) => f.code)).toContain("ANY_DENOM_ALLOWED");
  });
});

describe("which rule governs a key", () => {
  it("the key's own rule beats the first enabled account rule", () => {
    const own = rule({ id: "own", dailyLimit: 100n });
    const a = analyzeAgent(
      snap({
        accountRules: [rule({ id: "acct" })],
        keyRules: [{ pubkeyHex: "aa".repeat(32), rule: own }],
        keys: [key({ hasSpendRule: true })],
      }),
      NOW,
    );
    expect(a.keys[0]!.governingRule).toEqual({ source: "key", id: "own" });
    expect(a.keys[0]!.denoms[0]!.daily).toEqual({ kind: "bounded", amount: 100n });
  });
  it("the first ENABLED account rule governs; disabled ones are skipped", () => {
    const a = analyzeAgent(
      snap({
        accountRules: [rule({ id: "off", enabled: false }), rule({ id: "on" }), rule({ id: "second" })],
      }),
      NOW,
    );
    expect(a.keys[0]!.governingRule).toEqual({ source: "account", id: "on" });
    expect(a.findings.map((f) => f.code)).toContain("SHADOWED_ACCOUNT_RULES");
  });
  it("no enabled rule with a value permission is a high finding", () => {
    const a = analyzeAgent(snap({ accountRules: [] }), NOW);
    expect(a.keys[0]!.governingRule.source).toBe("none");
    expect(a.keys[0]!.findings.find((f) => f.code === "NO_GOVERNING_RULE")?.severity).toBe("high");
  });
});

describe("reach", () => {
  it("native send is bounded in amount but not in destination", () => {
    const k = analyzeAgent(snap(), NOW).keys[0]!;
    expect(k.reach[0]).toMatchObject({ kind: "native_send", recipientConstrainedByChain: false });
    expect(k.findings.map((f) => f.code)).toContain("NATIVE_SEND_ANY_RECIPIENT");
  });
  it("an allowed transfer selector still lets the agent choose the recipient", () => {
    const r = rule({ allowedEvmCalls: [`${TOKEN}/0xa9059cbb`] }); // transfer(address,uint256)
    const k = analyzeAgent(snap({ accountRules: [r], keys: [key({ permissions: ["evm"] })] }), NOW).keys[0]!;
    expect(k.findings.map((f) => f.code)).toContain("ALLOWED_FUNCTION_ANY_RECIPIENT");
    expect(k.reach.map((x) => x.kind)).toEqual(expect.arrayContaining(["evm_call_function", "nft_uncapped"]));
  });
  it("a target without a selector allows every function and is high severity", () => {
    const r = rule({ allowedEvmCalls: [TOKEN] });
    const k = analyzeAgent(snap({ accountRules: [r], keys: [key({ permissions: ["evm"] })] }), NOW).keys[0]!;
    expect(k.findings.find((f) => f.code === "EVM_TARGET_ANY_FUNCTION")?.severity).toBe("high");
  });
  it("malformed call entries are reported, not guessed", () => {
    const r = rule({ allowedEvmCalls: ["0x123"] });
    const k = analyzeAgent(snap({ accountRules: [r], keys: [key({ permissions: ["evm"] })] }), NOW).keys[0]!;
    expect(k.findings.map((f) => f.code)).toContain("MALFORMED_EVM_CALL_ENTRY");
  });
});

describe("key state", () => {
  it("revoked and expired keys carry no worst case", () => {
    const a = analyzeAgent(
      snap({
        keys: [
          key({ revoked: true }),
          key({ pubkeyHex: "bb".repeat(32), expiryUnix: unix("2026-12-01T10:00:00Z") }),
        ],
      }),
      NOW,
    );
    expect(a.keys.map((k) => k.status)).toEqual(["revoked", "expired"]);
    expect(a.keys.every((k) => k.denoms.length === 0 && k.reach.length === 0)).toBe(true);
  });
  it("a permission missing from the chain's own list is unknown and not analysed", () => {
    const k = analyzeAgent(snap({ keys: [key({ permissions: ["send", "teleport"] })] }), NOW).keys[0]!;
    expect(k.unknownPermissions).toEqual(["teleport"]);
    expect(k.findings.map((f) => f.code)).toContain("UNKNOWN_PERMISSION");
  });
  it("amm is a real chain permission but outside the spending-rule value permissions", () => {
    const k = analyzeAgent(snap({ keys: [key({ permissions: ["evm", "amm"] })] }), NOW).keys[0]!;
    expect(k.unknownPermissions).toEqual([]);
    const f = k.findings.find((x) => x.code === "PERMISSION_OUTSIDE_SPENDING_RULES")!;
    expect(f.severity).toBe("medium");
    expect(f.text).toMatch(/MsgSwap/);
  });
  it("without the chain's permission list, non-value permissions are reported as not analysed", () => {
    const k = analyzeAgent(snap({ permissionSchema: null, keys: [key({ permissions: ["amm"] })] }), NOW)
      .keys[0]!;
    expect(k.unknownPermissions).toEqual(["amm"]);
  });
});

describe("window", () => {
  it("is reported as a fact about the account, with the caveat in the notes", () => {
    const a = analyzeAgent(
      snap({
        window: {
          found: true,
          live: true,
          remainingBlocks: 500n,
          remainingTxs: 3n,
          remainingValue: 2_000_000n,
          nativeOnly: false,
          allowedTargets: [TOKEN],
        },
      }),
      NOW,
    );
    expect(a.window).toMatchObject({ live: true, remainingValueUqor: 2_000_000n, allowedTargets: [TOKEN] });
    expect(a.notes.join(" ")).toMatch(/linked key's EVM calls are governed by its spending rule/);
  });
});

describe("constants mirrored from other packages", () => {
  it("VALUE_PERMISSIONS equals the SDK's list", () => {
    expect([...VALUE_PERMISSIONS]).toEqual([...SDK_VALUE_PERMISSIONS]);
  });
  it("every recipient-function selector matches its signature", () => {
    for (const [selector, signature] of Object.entries(RECIPIENT_FUNCTIONS))
      expect(toFunctionSelector(signature)).toBe(selector);
  });
});
