import type { AgentSnapshot, KeyView, RuleView } from "./model.js";

export type Severity = "high" | "medium" | "low" | "info";

export interface AnalysisFinding {
  code: string;
  severity: Severity;
  text: string;
}

/** A cap is a number of base units, or unbounded (the chain applies no limit of that kind). */
export type Cap = { kind: "bounded"; amount: bigint } | { kind: "unbounded" };

export interface DenomCap {
  /** A denom, or "(any other denom)" when the rule lists no allowed denoms. */
  denom: string;
  perTx: Cap;
  daily: Cap;
  source: "denom_limit" | "rule";
  /** Upper bound over the days until the key expires; unbounded when the daily limit is. */
  untilExpiry: Cap;
}

export interface ReachItem {
  kind:
    | "native_send"
    | "evm_value"
    | "erc20"
    | "evm_call_any_function"
    | "evm_call_function"
    | "deploy"
    | "svm"
    | "nft_uncapped"
    | "other_permission";
  text: string;
  /** Whether the chain itself restricts who can receive the value or rights. */
  recipientConstrainedByChain: boolean;
}

export interface KeyAnalysis {
  label: string;
  pubkeyHex: string;
  scheme: string;
  status: "active" | "expired" | "revoked";
  expiresAtIso: string;
  permissions: string[];
  unknownPermissions: string[];
  governingRule: { source: "key" | "account" | "none"; id?: string };
  denoms: DenomCap[];
  /** UTC calendar days from today to expiry, both included. Zero when not active. */
  utcDaysUntilExpiry: number;
  reach: ReachItem[];
  findings: AnalysisFinding[];
}

export interface WindowSummary {
  live: boolean;
  remainingBlocks: bigint;
  remainingTxs: bigint;
  remainingValueUqor: bigint;
  nativeOnly: boolean;
  allowedTargets: string[];
}

export interface AgentAnalysis {
  address: string;
  observedAt: string;
  keys: KeyAnalysis[];
  window: WindowSummary | null;
  findings: AnalysisFinding[];
  notes: string[];
}

/**
 * The permissions that move value; the chain requires an enabled, bounding spending rule for a key holding one.
 * Mirrors `VALUE_PERMISSIONS` in @qorechain/sdk 0.14.0 (a test pins it), so this file has no dependencies and also
 * runs in the browser.
 */
export const VALUE_PERMISSIONS = ["send", "evm", "deploy", "svm", "all"] as const;

/**
 * Standard functions whose arguments name a recipient or a spender, by 4-byte selector.
 * A test recomputes every selector from its signature with viem.
 */
export const RECIPIENT_FUNCTIONS: Readonly<Record<string, string>> = {
  "0xa9059cbb": "transfer(address,uint256)",
  "0x23b872dd": "transferFrom(address,address,uint256)",
  "0x095ea7b3": "approve(address,uint256)",
  "0x39509351": "increaseAllowance(address,uint256)",
  "0x42842e0e": "safeTransferFrom(address,address,uint256)",
  "0xb88d4fde": "safeTransferFrom(address,address,uint256,bytes)",
  "0xf242432a": "safeTransferFrom(address,address,uint256,uint256,bytes)",
  "0x2eb2c2d6": "safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)",
  "0xa22cb465": "setApprovalForAll(address,bool)",
};

const VALUE_SET = new Set<string>(VALUE_PERMISSIONS);

const bounded = (n: bigint): Cap => ({ kind: "bounded", amount: n });
const UNBOUNDED: Cap = { kind: "unbounded" };

/** Zero or empty means "no limit of that kind". */
function capFrom(v: bigint | string): Cap {
  const s = typeof v === "bigint" ? v.toString() : v.trim();
  if (s === "" || /^0+$/.test(s)) return UNBOUNDED;
  if (!/^\d+$/.test(s)) return UNBOUNDED;
  return bounded(BigInt(s));
}

/** UTC calendar days from `now` to `expiry`, both days included. 0 when expiry is not after now. */
export function utcDaysUntil(now: Date, expiryUnix: bigint): number {
  const expiryMs = Number(expiryUnix) * 1000;
  if (!(expiryMs > now.getTime())) return 0;
  const day = (ms: number) => Math.floor(ms / 86_400_000);
  return day(expiryMs) - day(now.getTime()) + 1;
}

function mulCap(c: Cap, days: number): Cap {
  return c.kind === "unbounded" ? UNBOUNDED : bounded(c.amount * BigInt(days));
}

function denomCaps(rule: RuleView, days: number): DenomCap[] {
  const out: DenomCap[] = [];
  const entries = new Map(rule.denomLimits.map((d) => [d.denom.toLowerCase(), d]));
  const row = (denom: string, perTx: Cap, daily: Cap, source: DenomCap["source"]): DenomCap => ({
    denom,
    perTx,
    daily,
    source,
    untilExpiry: mulCap(daily, days),
  });
  const ruleLevel = (denom: string) =>
    row(denom, capFrom(rule.perTxLimit), capFrom(rule.dailyLimit), "rule");
  const named = (denom: string): DenomCap => {
    const e = entries.get(denom.toLowerCase());
    return e ? row(denom, capFrom(e.perTxLimit), capFrom(e.dailyLimit), "denom_limit") : ruleLevel(denom);
  };
  if (rule.allowedDenoms.length > 0) {
    for (const d of rule.allowedDenoms) out.push(named(d));
    return out;
  }
  // No allowed list: any denom may move. Named entries replace the rule-level limits for their denoms.
  for (const e of rule.denomLimits) out.push(named(e.denom));
  out.push(ruleLevel("(any other denom)"));
  return out;
}

function reachOf(permissions: string[], rule: RuleView | undefined, findings: AnalysisFinding[]): ReachItem[] {
  const reach: ReachItem[] = [];
  const has = (p: string) => permissions.includes(p) || permissions.includes("all");
  if (has("send")) {
    reach.push({
      kind: "native_send",
      text: "Can send native tokens to any recipient. The spending rule has no recipient field, so the chain does not restrict who receives them.",
      recipientConstrainedByChain: false,
    });
    findings.push({
      code: "NATIVE_SEND_ANY_RECIPIENT",
      severity: "medium",
      text: "Native sends are bounded in amount but not in destination. A hijacked agent can pay any address up to the limits. Recipient allowlists must be enforced before signing.",
    });
  }
  if (has("evm")) {
    reach.push({
      kind: "evm_value",
      text: "Can send EVM value to any address within the limits.",
      recipientConstrainedByChain: false,
    });
    const listed = rule?.allowedDenoms.filter((d) => /^erc20[/:]/i.test(d)) ?? [];
    if (listed.length > 0)
      reach.push({
        kind: "erc20",
        text: `Can move these ERC-20 tokens (limits apply per token): ${listed.join(", ")}.`,
        recipientConstrainedByChain: false,
      });
    for (const entry of rule?.allowedEvmCalls ?? []) {
      const m = /^(0x[0-9a-fA-F]{40})(?:\/(0x[0-9a-fA-F]{8}))?$/.exec(entry);
      if (!m) {
        findings.push({
          code: "MALFORMED_EVM_CALL_ENTRY",
          severity: "low",
          text: `Allowed EVM call entry "${entry}" is not in the form 0x<target> or 0x<target>/0x<selector>.`,
        });
        continue;
      }
      const target = m[1] as string;
      const selector = m[2]?.toLowerCase();
      if (!selector) {
        reach.push({
          kind: "evm_call_any_function",
          text: `Can call ANY function of ${target} with any arguments. The chain trusts every argument of calls to an allowed target, recipients included.`,
          recipientConstrainedByChain: false,
        });
        findings.push({
          code: "EVM_TARGET_ANY_FUNCTION",
          severity: "high",
          text: `${target} is allowed for every function. Whatever that contract can do with the account's assets, the agent can do.`,
        });
      } else {
        const sig = RECIPIENT_FUNCTIONS[selector];
        reach.push({
          kind: "evm_call_function",
          text: sig
            ? `Can call ${sig} on ${target}. The recipient or spender is an argument, and the chain does not constrain arguments.`
            : `Can call function ${selector} on ${target}. The chain does not constrain its arguments.`,
          recipientConstrainedByChain: false,
        });
        if (sig)
          findings.push({
            code: "ALLOWED_FUNCTION_ANY_RECIPIENT",
            severity: "medium",
            text: `${sig} on ${target} is allowed, but the destination is a call argument. The function is restricted; the recipient is not.`,
          });
      }
    }
    if ((rule?.allowedEvmCalls.length ?? 0) > 0)
      reach.push({
        kind: "nft_uncapped",
        text: "If an allowed target is an NFT contract, its tokens move uncapped: ERC-721 and ERC-1155 transfers are not covered by the spending limits.",
        recipientConstrainedByChain: false,
      });
  }
  if (has("deploy"))
    reach.push({ kind: "deploy", text: "Can deploy contracts from the account.", recipientConstrainedByChain: false });
  if (has("svm"))
    reach.push({ kind: "svm", text: "Can act on the SVM lane (not analysed further here).", recipientConstrainedByChain: false });
  return reach;
}

function analyzeKey(snap: AgentSnapshot, key: KeyView, now: Date): KeyAnalysis {
  const findings: AnalysisFinding[] = [];
  const expired = Number(key.expiryUnix) * 1000 <= now.getTime();
  const status: KeyAnalysis["status"] = key.revoked ? "revoked" : expired ? "expired" : "active";
  const label = key.label || key.pubkeyHex.slice(0, 12);
  const schema = snap.permissionSchema;
  // A permission is unknown only when the chain's own list was read and does not contain it.
  const unknown = key.permissions.filter((p) => (schema ? !schema.permissions.includes(p) : !VALUE_SET.has(p)));
  const outside = key.permissions.filter((p) => !VALUE_SET.has(p) && !unknown.includes(p));
  const base = {
    label,
    pubkeyHex: key.pubkeyHex,
    scheme: key.scheme,
    status,
    expiresAtIso: new Date(Number(key.expiryUnix) * 1000).toISOString(),
    permissions: [...key.permissions],
    unknownPermissions: unknown,
    findings,
  };
  if (status !== "active")
    return {
      ...base,
      governingRule: { source: "none" },
      denoms: [],
      utcDaysUntilExpiry: 0,
      reach: [],
    };

  const own = snap.keyRules.find((k) => k.pubkeyHex.toLowerCase() === key.pubkeyHex.toLowerCase())?.rule;
  const acct = snap.accountRules.find((r) => r.enabled);
  const rule = own ?? acct;
  const source: KeyAnalysis["governingRule"] = own
    ? { source: "key", id: own.id }
    : acct
      ? { source: "account", id: acct.id }
      : { source: "none" };
  const days = utcDaysUntil(now, key.expiryUnix);
  const movesValue = key.permissions.some((p) => VALUE_SET.has(p));

  for (const p of unknown)
    findings.push({
      code: "UNKNOWN_PERMISSION",
      severity: "low",
      text: schema
        ? `Permission "${p}" is not in the chain's permission list. Its effect is not analysed.`
        : `Permission "${p}" is not a value permission and the chain's permission list could not be read. Its effect is not analysed.`,
    });
  for (const p of outside) {
    const msgs = schema?.messages[p] ?? [];
    findings.push({
      code: "PERMISSION_OUTSIDE_SPENDING_RULES",
      severity: p === "delegate" || p === "withdraw" || p === "vote" ? "low" : "medium",
      text: `Permission "${p}"${msgs.length ? ` (${msgs.slice(0, 3).join(", ")}${msgs.length > 3 ? ", …" : ""})` : ""} is not among the value permissions that require a spending rule (${[...VALUE_SET].join(", ")}). The documentation read does not say whether spending limits bound it. Check it before relying on the limits.`,
    });
  }

  if (movesValue && !rule) {
    findings.push({
      code: "NO_GOVERNING_RULE",
      severity: "high",
      text: "The key can move value but no enabled spending rule governs it. No limit was found.",
    });
    return { ...base, governingRule: source, denoms: [], utcDaysUntilExpiry: days, reach: reachOf(key.permissions, undefined, findings) };
  }

  const denoms = rule && movesValue ? denomCaps(rule, days) : [];
  for (const d of denoms) {
    if (d.daily.kind === "unbounded")
      findings.push({
        code: "NO_DAILY_LIMIT",
        severity: "high",
        text: `No daily limit for ${d.denom}: the agent can move the whole balance in one UTC day, as often as it likes.`,
      });
    if (d.perTx.kind === "unbounded")
      findings.push({
        code: "NO_PER_TX_LIMIT",
        severity: "medium",
        text: `No per-transaction limit for ${d.denom}.`,
      });
  }
  if (rule && movesValue && rule.allowedDenoms.length === 0)
    findings.push({
      code: "ANY_DENOM_ALLOWED",
      severity: "medium",
      text: "The rule lists no allowed denoms, so any token is movable. Rule-level numbers are in each token's own base units and mean different amounts for different tokens.",
    });
  if (days > 30 || (days === 0 && !expired))
    findings.push({ code: "LONG_EXPIRY", severity: "low", text: "The key's expiry is unusually far away." });
  if (days <= 1)
    findings.push({ code: "EXPIRES_WITHIN_A_DAY", severity: "info", text: "The key expires within one UTC day." });

  return {
    ...base,
    governingRule: source,
    denoms,
    utcDaysUntilExpiry: days,
    reach: [
      ...reachOf(key.permissions, rule, findings),
      ...outside.map(
        (p): ReachItem => ({
          kind: "other_permission",
          text: `Holds permission "${p}", which is not covered by the spending-rule definition of value permissions.`,
          recipientConstrainedByChain: false,
        }),
      ),
    ],
  };
}

export function analyzeAgent(snap: AgentSnapshot, now: Date): AgentAnalysis {
  const keys = snap.keys.map((k) => analyzeKey(snap, k, now));
  const findings: AnalysisFinding[] = [];
  if (snap.keys.length === 0)
    findings.push({ code: "NO_LINKED_KEYS", severity: "info", text: "No agent keys are linked to this account." });
  const orphan = snap.keyRules.filter((r) => !snap.keys.some((k) => k.pubkeyHex.toLowerCase() === r.pubkeyHex.toLowerCase()));
  if (orphan.length > 0)
    findings.push({ code: "RULE_WITHOUT_KEY", severity: "low", text: `${orphan.length} per-key rule(s) belong to keys that are not linked.` });
  const enabledAccount = snap.accountRules.filter((r) => r.enabled);
  if (enabledAccount.length > 1)
    findings.push({
      code: "SHADOWED_ACCOUNT_RULES",
      severity: "low",
      text: "More than one account-wide rule is enabled. The chain applies only the first one to keys without their own rule.",
    });

  const window: WindowSummary | null = snap.window
    ? {
        live: snap.window.found && snap.window.live,
        remainingBlocks: snap.window.remainingBlocks,
        remainingTxs: snap.window.remainingTxs,
        remainingValueUqor: snap.window.remainingValue,
        nativeOnly: snap.window.nativeOnly,
        allowedTargets: [...snap.window.allowedTargets],
      }
    : null;

  const notes = [
    "Daily limits count per UTC calendar day. The rules query does not expose how much was already spent today (a refused payment reports it), so today's full cap is counted: the until-expiry figure is an upper bound.",
    "A limit of zero means no limit. Amounts are in each denom's base units (uqor has 6 decimals).",
    "The EVM window bounds the account's own EVM signing. A linked key's EVM calls are bounded by its spending rule instead: observed on the testnet, a key moved 0.5 QOR by EVM while a 0.05 QOR window stayed unused, and a 2 QOR EVM call was refused by the per-payment rule (evidence/diana-2026-12-01).",
  ];
  return { address: snap.address, observedAt: snap.observedAt, keys, window, findings, notes };
}
