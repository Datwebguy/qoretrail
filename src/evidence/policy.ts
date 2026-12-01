import type { Availability, Check, EvidenceClass, VerifyStatus } from "./types.js";

/**
 * Architecture v2 §2.1: deterministic class precedence for derived records.
 * The lowest-ranked premise class wins. `test_fixture` is absorbing.
 */
export const CLASS_RANK: Readonly<Record<EvidenceClass, number>> = Object.freeze({
  test_fixture: 0,
  unknown: 1,
  inference: 2,
  simulation: 3,
  source_documented: 4,
  live_observation: 5,
  historical_observation: 6,
});

export function derivedClass(premiseClasses: readonly EvidenceClass[]): EvidenceClass {
  if (premiseClasses.length === 0)
    throw new Error("derivedClass: a derived record needs at least one premise");
  return premiseClasses.reduce((lo, c) => (CLASS_RANK[c] < CLASS_RANK[lo] ? c : lo));
}

/** A verification profile lists the checks applicable to a subject. A profile with zero checks is invalid (§5.0.1). */
export interface VerificationProfile {
  readonly name: string;
  readonly checks: readonly string[];
}

export class ProfileRegistry {
  private readonly profiles = new Map<string, VerificationProfile>();
  register(subject: string, profile: VerificationProfile): void {
    if (profile.checks.length === 0)
      throw new Error(
        `profile "${profile.name}" for ${subject} has no applicable checks; a profile must define at least one`,
      );
    if (new Set(profile.checks).size !== profile.checks.length)
      throw new Error(`profile "${profile.name}" lists a check twice`);
    if (this.profiles.has(subject)) throw new Error(`a profile is already registered for ${subject}`);
    this.profiles.set(
      subject,
      Object.freeze({ name: profile.name, checks: Object.freeze([...profile.checks]) }),
    );
  }
  get(subject: string): VerificationProfile | undefined {
    return this.profiles.get(subject);
  }
}

/**
 * Architecture v2 §5.0.2: status is computed, never set.
 * - verified: ≥1 applicable check, all executed, all passed, availability ok, no unverified required premise, no conflict
 * - failed: any executed check failed (and no conflict)
 * - inconclusive: conflicting evidence, or a required premise not verified
 * - unverified: anything else (empty list, a check not executed, availability not ok, missing applicable check)
 */
export function determineStatus(input: {
  profile: VerificationProfile | undefined;
  checks: readonly Check[];
  availability: Availability;
  premisesVerified?: boolean | undefined;
  conflicting?: boolean | undefined;
}): VerifyStatus {
  const { profile, checks, availability } = input;
  if (input.conflicting) return "inconclusive";
  if (!profile || profile.checks.length === 0) return "unverified";
  const byName = new Map(checks.map((c) => [c.name, c]));
  const applicable = profile.checks.map((n) => byName.get(n));
  if (applicable.some((c) => c !== undefined && c.passed === false)) return "failed";
  if (input.premisesVerified === false) return "inconclusive";
  if (availability !== "ok") return "unverified";
  if (applicable.some((c) => c === undefined || c.passed === null)) return "unverified";
  return applicable.length >= 1 && applicable.every((c) => c !== undefined && c.passed === true)
    ? "verified"
    : "unverified";
}
