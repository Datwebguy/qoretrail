import type { AgentAnalysis, Cap } from "./analyze.js";

/**
 * A policy states what you intend an agent to be able to do. It is checked against what the chain actually holds, so a
 * mistyped limit, a forgotten expiry or a rule changed later shows up as a violation instead of as a loss.
 * All amounts are in QOR (decimal strings). Every field is optional; only the fields you set are checked.
 */
export interface Policy {
  /** Largest single native payment any active key may make. */
  maxPerPaymentQor?: string;
  /** Largest native amount any active key may move per UTC day. */
  maxPerDayQor?: string;
  /** Largest native amount any active key could move before it expires (the analyzer's upper bound). */
  maxWorstCaseQor?: string;
  /** Furthest expiry allowed for an active key, in days from now. */
  maxExpiryDays?: number;
  /** Permissions an active key may hold. Anything else is a violation. */
  allowedPermissions?: string[];
  /** Fail when an active key can move native tokens with no limit of a given kind. Default: true. */
  forbidUnbounded?: boolean;
  /**
   * Recipients an agent's payments may go to. The chain cannot restrict this, so it is enforced before signing:
   * `agent intent verify` and `agent run` reject any request to another address. `agent check` cannot see recipients.
   */
  allowedRecipients?: string[];
  /** Fail when no key is active (a policy for an agent that must exist). Default: false. */
  requireActiveKey?: boolean;
}

export interface Violation {
  key: string | null;
  rule: string;
  text: string;
}

export interface PolicyResult {
  ok: boolean;
  checked: string[];
  violations: Violation[];
}

const UQOR = 1_000_000n;

/** Parses a decimal QOR string into uqor. Returns null when it is not a non-negative number with at most 6 decimals. */
export function parseQor(s: string): bigint | null {
  const m = /^(\d{1,24})(?:\.(\d{1,6}))?$/.exec(s.trim());
  if (!m) return null;
  return BigInt(m[1]!) * UQOR + BigInt((m[2] ?? "").padEnd(6, "0"));
}

const fmt = (n: bigint): string => {
  const frac = (n % UQOR).toString().padStart(6, "0").replace(/0+$/, "");
  return `${n / UQOR}${frac ? "." + frac : ""} QOR`;
};

export function validatePolicy(p: unknown): { policy: Policy; errors: string[] } {
  const errors: string[] = [];
  const o = (p ?? {}) as Record<string, unknown>;
  const known = new Set(["maxPerPaymentQor", "maxPerDayQor", "maxWorstCaseQor", "maxExpiryDays", "allowedPermissions", "allowedRecipients", "forbidUnbounded", "requireActiveKey"]);
  if (typeof p !== "object" || p === null || Array.isArray(p)) return { policy: {}, errors: ["the policy must be a JSON object"] };
  for (const k of Object.keys(o)) if (!known.has(k)) errors.push(`unknown field "${k}"`);
  for (const k of ["maxPerPaymentQor", "maxPerDayQor", "maxWorstCaseQor"] as const)
    if (o[k] !== undefined && (typeof o[k] !== "string" || parseQor(o[k]) === null)) errors.push(`${k} must be a QOR amount string such as "1.5"`);
  if (o["maxExpiryDays"] !== undefined && (typeof o["maxExpiryDays"] !== "number" || !Number.isFinite(o["maxExpiryDays"]) || o["maxExpiryDays"] < 0)) errors.push("maxExpiryDays must be a number of days, zero or more");
  if (o["allowedPermissions"] !== undefined && (!Array.isArray(o["allowedPermissions"]) || o["allowedPermissions"].some((x) => typeof x !== "string"))) errors.push("allowedPermissions must be a list of permission names");
  if (o["allowedRecipients"] !== undefined && (!Array.isArray(o["allowedRecipients"]) || o["allowedRecipients"].some((x) => typeof x !== "string" || !/^qor1[02-9ac-hj-np-z]{38,58}$/.test(x))))
    errors.push("allowedRecipients must be a list of qor1 addresses");
  for (const k of ["forbidUnbounded", "requireActiveKey"]) if (o[k] !== undefined && typeof o[k] !== "boolean") errors.push(`${k} must be true or false`);
  return { policy: errors.length ? {} : (o as Policy), errors };
}

export function checkPolicy(analysis: AgentAnalysis, policy: Policy, now: Date): PolicyResult {
  const violations: Violation[] = [];
  const checked: string[] = [];
  const active = analysis.keys.filter((k) => k.status === "active");
  const v = (key: string | null, rule: string, text: string) => violations.push({ key, rule, text });

  if (policy.requireActiveKey) {
    checked.push("requireActiveKey");
    if (active.length === 0) v(null, "requireActiveKey", "no agent key is active on this account");
  }
  const cap = (c: Cap): bigint | null => (c.kind === "bounded" ? c.amount : null);
  const limits: Array<[keyof Policy, "perTx" | "daily" | "untilExpiry", string]> = [
    ["maxPerPaymentQor", "perTx", "per payment"],
    ["maxPerDayQor", "daily", "per UTC day"],
    ["maxWorstCaseQor", "untilExpiry", "until expiry"],
  ];
  for (const [field, which, label] of limits) {
    const raw = policy[field];
    if (typeof raw !== "string") continue;
    checked.push(field);
    const max = parseQor(raw)!;
    for (const k of active) {
      const native = k.denoms.filter((d) => d.denom === "uqor" || d.denom === "(any other denom)");
      if (native.length === 0) {
        v(k.label, field, `no native-token limit was found for this key, so it can move more than ${fmt(max)} ${label}`);
        continue;
      }
      for (const d of native) {
        const got = cap(d[which]);
        if (got === null) v(k.label, field, `no limit ${label} (policy: at most ${fmt(max)})`);
        else if (got > max) v(k.label, field, `${fmt(got)} ${label} exceeds the policy of ${fmt(max)}`);
      }
    }
  }
  if (policy.maxExpiryDays !== undefined) {
    checked.push("maxExpiryDays");
    for (const k of active) {
      const days = (Date.parse(k.expiresAtIso) - now.getTime()) / 86_400_000;
      if (days > policy.maxExpiryDays) v(k.label, "maxExpiryDays", `expires in ${days.toFixed(1)} days; the policy allows ${policy.maxExpiryDays}`);
    }
  }
  if (policy.allowedPermissions) {
    checked.push("allowedPermissions");
    const ok = new Set(policy.allowedPermissions);
    for (const k of active) {
      const extra = k.permissions.filter((p) => !ok.has(p));
      if (extra.length) v(k.label, "allowedPermissions", `holds ${extra.join(", ")}, which the policy does not allow`);
    }
  }
  if (policy.forbidUnbounded !== false) {
    checked.push("forbidUnbounded");
    for (const k of active)
      for (const d of k.denoms)
        if (d.perTx.kind === "unbounded" || d.daily.kind === "unbounded")
          v(k.label, "forbidUnbounded", `${d.denom} has ${d.perTx.kind === "unbounded" ? "no per-payment limit" : "no daily limit"}`);
  }
  return { ok: violations.length === 0, checked, violations };
}
