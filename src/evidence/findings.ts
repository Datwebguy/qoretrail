import type { Finding } from "../domain/findings.js";

/** Structural view of a finding (domain Finding or a finding read back from a report). */
export type FindingLike = Pick<
  Finding,
  "code" | "status" | "severity" | "required" | "title" | "detail" | "evidenceIds"
> & {
  errorCode?: string | undefined;
};
import { sealRecord } from "./seal.js";
import type { TransportEvidence } from "./transport.js";
import type { Check, EvidenceClass, EvidenceRecord } from "./types.js";

/**
 * Phase 3 bridge: every finding becomes a sealed derived record whose premises are the
 * transport records it cites. The finding's own logic is unchanged; this only records it.
 *
 * Verification of a finding record means "the conclusion is supported by verified observations",
 * not "the conclusion is good". A failed precompile check can be a verified negative.
 */
export const FINDING_CHECKS = ["premises_present", "premises_verified", "rule_evaluated"] as const;

export function sealFinding(sink: TransportEvidence, f: FindingLike, now: string): EvidenceRecord {
  const premiseIds = [
    ...new Set(f.evidenceIds.map((id) => sink.recordFor(id)).filter((x): x is string => !!x)),
  ];
  const missing = f.evidenceIds.filter((id) => !sink.recordFor(id));
  const premises = premiseIds.map((id) => sink.store.get(id)!);
  const allVerified = premises.length > 0 && premises.every((p) => p.verification.status === "verified");
  const evaluated = f.status === "pass" || f.status === "fail" || f.status === "warning";

  const checks: Check[] = [
    {
      name: "premises_present",
      passed: premises.length > 0 && missing.length === 0 ? true : null,
      detail:
        premises.length === 0
          ? "no direct observation backs this finding"
          : missing.length > 0
            ? `evidence ${missing.join(", ")} has no sealed record`
            : `${premises.length} observation(s)`,
    },
    {
      name: "premises_verified",
      passed: allVerified ? true : null,
      detail:
        premises.length === 0
          ? "nothing to verify"
          : allVerified
            ? "every cited observation is verified"
            : premises
                .filter((p) => p.verification.status !== "verified")
                .map((p) => `${p.id.slice(0, 11)}… ${p.verification.status}`)
                .join("; "),
    },
    {
      name: "rule_evaluated",
      passed: evaluated ? true : null,
      detail: evaluated ? `rule produced "${f.status}"` : `rule could not decide ("${f.status}")`,
    },
  ];

  const value = {
    code: f.code,
    status: f.status,
    severity: f.severity,
    required: f.required,
    title: f.title,
    detail: f.detail,
    ...(f.errorCode ? { errorCode: f.errorCode } : {}),
  };
  const base = {
    subject: `finding:${f.code}`,
    createdAt: now,
    network: { ...sink.opts.network },
    source: {
      kind: "sdk" as const,
      endpoint: "qoretrail",
      method: `finding/${f.code}`,
      clientVersion: sink.opts.clientVersion,
    },
    observedAt: now,
    availability: "ok" as const,
    value,
    valueSchema: "qoretrail/finding/v1",
    freshness: { policy: "point-in-time" },
    redaction: { applied: false, rules: [] },
  };
  const profile = { name: `finding.${f.code}.v1`, checks: FINDING_CHECKS };

  if (premises.length === 0) {
    // No observation behind it (e.g. a documented limitation). Never verified.
    const cls: EvidenceClass = sink.opts.transport === "fixture" ? "test_fixture" : "unknown";
    return sink.add(
      sealRecord({ draft: base, class: cls, profile, method: "finding rule over observations", checks }),
    );
  }
  return sink.add(
    sealRecord({
      draft: {
        ...base,
        derivation: { rule: `qoretrail/finding/${f.code}/v1`, premises: premiseIds, ruleSources: [] },
      },
      premiseClasses: premises.map((p) => p.class),
      profile,
      method: "finding rule over observations",
      checks,
      premisesVerified: allVerified,
      verifiedAt: now,
    }),
  );
}

export function sealFindings(
  sink: TransportEvidence | undefined,
  findings: readonly FindingLike[],
  now: Date,
): EvidenceRecord[] {
  if (!sink) return [];
  return findings.map((f) => sealFinding(sink, f, now.toISOString()));
}
