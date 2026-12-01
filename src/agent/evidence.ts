import { sealRecord } from "../evidence/seal.js";
import type { TransportEvidence } from "../evidence/transport.js";
import type { Check, EvidenceRecord } from "../evidence/types.js";
import type { AgentAnalysis } from "./analyze.js";

export const ANALYSIS_CHECKS = ["premises_present", "premises_verified", "analysis_computed"] as const;

/** A plain JSON copy: bigints become decimal strings, undefined is dropped. */
export function toJson<T = unknown>(v: unknown): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))) as T;
}

/**
 * Seals an analysis as a derived record whose premises are the sealed observations it was computed from.
 * Its class is the lowest class among the premises and it is `verified` only when every premise is.
 */
export function sealAnalysis(
  sink: TransportEvidence,
  analysis: AgentAnalysis,
  premiseIds: readonly string[],
  now: Date,
): EvidenceRecord {
  const ids = [...new Set(premiseIds)];
  const premises = ids.map((id) => sink.store.get(id)).filter((r): r is EvidenceRecord => r !== undefined);
  const notVerified = premises.filter((p) => p.verification.status !== "verified");
  const allVerified = premises.length > 0 && notVerified.length === 0;
  const checks: Check[] = [
    {
      name: "premises_present",
      passed: premises.length > 0 ? true : null,
      detail: premises.length > 0 ? `${premises.length} sealed observation(s)` : "no observation backs this analysis",
    },
    {
      name: "premises_verified",
      passed: allVerified ? true : null,
      detail: allVerified
        ? "every observation is verified"
        : notVerified.map((p) => `${p.source.method}: ${p.verification.status}`).join("; ") || "nothing to verify",
    },
    { name: "analysis_computed", passed: true, detail: "computed from the parsed observations; no value was assumed" },
  ];
  const iso = now.toISOString();
  const base = {
    subject: `agent-analysis:${analysis.address}`,
    createdAt: iso,
    network: { ...sink.opts.network },
    source: {
      kind: "sdk" as const,
      endpoint: "qoretrail",
      method: "agent/analyze",
      clientVersion: sink.opts.clientVersion,
    },
    observedAt: analysis.observedAt,
    availability: "ok" as const,
    value: toJson(analysis),
    valueSchema: "qoretrail/agent-analysis/v1",
    freshness: { policy: "point-in-time" },
    redaction: { applied: false, rules: [] },
  };
  const profile = { name: "agent.analysis.v1", checks: ANALYSIS_CHECKS };
  if (premises.length === 0)
    return sink.add(
      sealRecord({
        draft: base,
        class: sink.opts.transport === "fixture" ? "test_fixture" : "unknown",
        profile,
        method: "analysis over sealed observations",
        checks,
      }),
    );
  return sink.add(
    sealRecord({
      draft: { ...base, derivation: { rule: "qoretrail/agent-analysis/v1", premises: ids, ruleSources: [] } },
      premiseClasses: premises.map((p) => p.class),
      profile,
      method: "analysis over sealed observations",
      checks,
      premisesVerified: allVerified,
      verifiedAt: iso,
    }),
  );
}
