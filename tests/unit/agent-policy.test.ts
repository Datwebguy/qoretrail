import { describe, expect, it } from "vitest";
import { analyzeAgent } from "../../src/agent/analyze.js";
import type { AgentSnapshot, RuleView } from "../../src/agent/model.js";
import { checkPolicy, parseQor, validatePolicy } from "../../src/agent/policy.js";

const NOW = new Date("2026-12-01T16:00:00Z");
const rule = (o: Partial<RuleView> = {}): RuleView => ({
  id: "agent",
  enabled: true,
  perTxLimit: 1_000_000n,
  dailyLimit: 3_000_000n,
  allowedDenoms: ["uqor"],
  allowedEvmCalls: [],
  denomLimits: [],
  ...o,
});
const snap = (r: RuleView, days = 30, permissions = ["send"]): AgentSnapshot => ({
  address: "qor14kxn8utcs8g6dyz8tudksztp0q7y4fczh08jea",
  observedAt: NOW.toISOString(),
  accountRules: [r],
  keyRules: [],
  keys: [
    {
      scheme: "ed25519",
      pubkeyHex: "ab".repeat(32),
      permissions,
      expiryUnix: BigInt(Math.floor(NOW.getTime() / 1000) + days * 86_400),
      label: "demo",
      revoked: false,
      hasSpendRule: false,
    },
  ],
  window: null,
  permissionSchema: null,
});
const run = (s: AgentSnapshot, p: object) => checkPolicy(analyzeAgent(s, NOW), validatePolicy(p).policy, NOW);

describe("policy check", () => {
  it("parses QOR amounts exactly", () => {
    expect(parseQor("1")).toBe(1_000_000n);
    expect(parseQor("0.000001")).toBe(1n);
    expect(parseQor("1.1234567")).toBeNull();
    expect(parseQor("-1")).toBeNull();
    expect(parseQor("1e3")).toBeNull();
  });
  it("rejects unknown fields and bad types", () => {
    expect(validatePolicy({ maxPerDay: "1" }).errors[0]).toContain("unknown field");
    expect(validatePolicy({ maxPerDayQor: 3 }).errors.length).toBe(1);
    expect(validatePolicy([]).errors.length).toBe(1);
  });
  it("passes when the chain is within the policy", () => {
    const r = run(snap(rule()), {
      maxPerPaymentQor: "1",
      maxPerDayQor: "3",
      maxExpiryDays: 31,
      allowedPermissions: ["send"],
    });
    expect(r.ok).toBe(true);
    expect(r.checked).toContain("maxPerPaymentQor");
  });
  it("flags limits above the policy", () => {
    const r = run(snap(rule({ perTxLimit: 5_000_000n })), { maxPerPaymentQor: "1" });
    expect(r.violations.map((x) => x.rule)).toEqual(["maxPerPaymentQor"]);
  });
  it("flags a missing limit as a violation, never as a pass", () => {
    const r = run(snap(rule({ dailyLimit: 0n })), { maxPerDayQor: "10" });
    expect(r.ok).toBe(false);
    expect(r.violations.some((x) => x.rule === "maxPerDayQor" && x.text.includes("no limit"))).toBe(true);
    expect(r.violations.some((x) => x.rule === "forbidUnbounded")).toBe(true);
  });
  it("flags a worst case over the policy, an expiry too far out and extra permissions", () => {
    const r = run(snap(rule(), 30, ["send", "evm"]), {
      maxWorstCaseQor: "10",
      maxExpiryDays: 7,
      allowedPermissions: ["send"],
    });
    expect(r.violations.map((x) => x.rule).sort()).toEqual([
      "allowedPermissions",
      "maxExpiryDays",
      "maxWorstCaseQor",
    ]);
  });
  it("fails requireActiveKey when the key is expired", () => {
    const s = snap(rule(), -1);
    expect(run(s, { requireActiveKey: true }).ok).toBe(false);
  });
});

describe("allowedRecipients", () => {
  it("accepts qor1 addresses only", () => {
    expect(
      validatePolicy({ allowedRecipients: ["qor1e6r43qcymdu0mksakklylt35n8k58ns2santd2"] }).errors,
    ).toEqual([]);
    expect(validatePolicy({ allowedRecipients: ["0xabc"] }).errors.length).toBe(1);
  });
});

describe("planAgent", () => {
  it("computes the worst case from limits and a lifetime", async () => {
    const { planAgent } = await import("../../src/agent/plan.js");
    const a = planAgent("1", "3", 24, new Date("2026-12-01T10:00:00Z"));
    const d = a.keys[0]!.denoms[0]!;
    expect(d.perTx).toEqual({ kind: "bounded", amount: 1_000_000n });
    expect(d.untilExpiry).toEqual({ kind: "bounded", amount: 6_000_000n });
    expect(() => planAgent("x", "3", 24, new Date())).toThrow();
    expect(() => planAgent("1", "3", 0, new Date())).toThrow();
  });
});
