import { sanitizeText } from "../app/render.js";
import type { AgentAnalysis, Cap, DenomCap, KeyAnalysis } from "./analyze.js";

const qor = (n: bigint): string => {
  const whole = (n / 1_000_000n).toString();
  const frac = (n % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole}${frac ? "." + frac : ""} QOR`;
};

const shortDenom = (d: string) => (d.length > 26 ? `${d.slice(0, 14)}…${d.slice(-8)}` : d);

function fmt(denom: string, c: Cap): string {
  if (c.kind === "unbounded") return "NO LIMIT";
  return denom === "uqor" ? qor(c.amount) : `${c.amount.toString()} base units`;
}

function denomLine(d: DenomCap): string {
  const where = d.source === "denom_limit" ? "per-token limit" : "rule limit";
  return `  ${shortDenom(d.denom).padEnd(26)} per payment ${fmt(d.denom, d.perTx).padEnd(14)} per UTC day ${fmt(d.denom, d.daily).padEnd(14)} until expiry (upper bound) ${fmt(d.denom, d.untilExpiry)}   [${where}]`;
}

function keyBlock(k: KeyAnalysis): string[] {
  const out: string[] = [];
  out.push(
    `Key "${sanitizeText(k.label)}"  ${k.status.toUpperCase()}  ${k.status === "active" ? `expires ${k.expiresAtIso.replace("T", " ").slice(0, 16)} UTC (${k.utcDaysUntilExpiry} UTC day${k.utcDaysUntilExpiry === 1 ? "" : "s"})` : `expiry ${k.expiresAtIso.slice(0, 10)}`}`,
  );
  out.push(`  scheme ${k.scheme}   permissions: ${k.permissions.join(", ") || "none"}`);
  if (k.status !== "active") return out;
  out.push(
    `  governing rule: ${k.governingRule.source === "none" ? "NONE" : `${k.governingRule.source === "key" ? "the key's own rule" : "the account rule"} "${sanitizeText(k.governingRule.id ?? "")}"`}`,
  );
  if (k.denoms.length > 0) {
    out.push("  If this key is fully hijacked it can move at most:");
    for (const d of k.denoms) out.push(denomLine(d));
  }
  if (k.reach.length > 0) {
    out.push("  It can reach:");
    for (const r of k.reach) out.push(`    - ${sanitizeText(r.text)}`);
  }
  if (k.findings.length > 0) {
    out.push("  Findings:");
    for (const f of k.findings) out.push(`    [${f.severity}] ${sanitizeText(f.text)}`);
  }
  return out;
}

export function renderAnalysis(
  a: AgentAnalysis,
  meta: { rest: string; readNotes: string[]; transportRecords: number; analysisRecordId: string; analysisStatus: string },
): string {
  const lines: string[] = [];
  lines.push(`Agent permissions for ${a.address}`);
  lines.push(`Read live from ${meta.rest} at ${a.observedAt.replace("T", " ").slice(0, 19)} UTC`);
  lines.push("");
  for (const k of a.keys) lines.push(...keyBlock(k), "");
  if (a.window)
    lines.push(
      a.window.live
        ? `Account EVM window: live, ${a.window.remainingBlocks} blocks, ${a.window.remainingTxs} transactions and ${qor(a.window.remainingValueUqor)} left${a.window.nativeOnly ? ", native transfers only" : ""}${a.window.allowedTargets.length ? `, targets: ${a.window.allowedTargets.join(", ")}` : ""}`
        : "Account EVM window: none open",
      "",
    );
  for (const f of a.findings) lines.push(`[${f.severity}] ${sanitizeText(f.text)}`);
  for (const n of meta.readNotes) lines.push(`Note: ${n}`);
  lines.push("");
  lines.push("How to read this");
  for (const n of a.notes) lines.push(`  - ${n}`);
  lines.push("");
  lines.push(
    `Evidence: ${meta.transportRecords} sealed observation(s) and analysis record ${meta.analysisRecordId} (${meta.analysisStatus}).`,
  );
  return lines.join("\n");
}
