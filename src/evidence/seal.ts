import { contentId } from "./canonical.js";
import { derivedClass, determineStatus, type VerificationProfile } from "./policy.js";
import {
  RECORD_SCHEMA_VERSION,
  evidenceLinkSchema,
  evidenceRecordSchema,
  type Check,
  type EvidenceClass,
  type EvidenceLink,
  type EvidenceRecord,
  type RecordDraft,
} from "./types.js";

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** Drop undefined properties so the record is canonicalisable (JCS rejects undefined). */
function prune<T>(v: T): T {
  if (Array.isArray(v)) return v.map(prune) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = prune(x);
    return out as T;
  }
  return v;
}

export interface SealInput {
  draft: RecordDraft;
  /** Required for primary records. Derived/inference records get their class from premises. */
  class?: EvidenceClass;
  premiseClasses?: readonly EvidenceClass[];
  profile: VerificationProfile | undefined;
  method: string;
  checks: readonly Check[];
  premisesVerified?: boolean;
  conflicting?: boolean;
  verifiedAt?: string;
}

/** Computes class and status, assigns the content id, validates and deep-freezes. */
export function sealRecord(input: SealInput): EvidenceRecord {
  const { draft } = input;
  const isDerived = draft.derivation !== undefined || draft.inference !== undefined;
  let cls: EvidenceClass;
  if (isDerived) {
    if (!input.premiseClasses || input.premiseClasses.length === 0)
      throw new Error("sealRecord: derived record needs premise classes");
    cls = derivedClass(input.premiseClasses);
    if (draft.inference !== undefined && cls !== "test_fixture" && cls !== "unknown") cls = "inference";
  } else {
    if (!input.class) throw new Error("sealRecord: primary record needs an explicit class");
    cls = input.class;
  }
  if (draft.raw && draft.availability === "ok" && cls === "unknown")
    throw new Error("sealRecord: an ok record with raw bytes cannot be class unknown");
  const status = determineStatus({
    profile: input.profile,
    checks: input.checks,
    availability: draft.availability,
    premisesVerified: input.premisesVerified,
    conflicting: input.conflicting,
  });
  const body = prune({
    ...draft,
    schemaVersion: RECORD_SCHEMA_VERSION,
    class: cls,
    lifecycle: draft.lifecycle ?? {},
    verification: {
      status,
      method: input.method,
      checks: [...input.checks],
      verifiedAt: status === "verified" ? input.verifiedAt : undefined,
    },
  });
  const rec = { id: contentId("ev_", body), ...body };
  return deepFreeze(evidenceRecordSchema.parse(rec));
}

export function sealLink(draft: Omit<EvidenceLink, "id">): EvidenceLink {
  const body = prune(draft);
  return deepFreeze(evidenceLinkSchema.parse({ id: contentId("ln_", body), ...body }));
}

/** Recomputes the id; true only when the stored id matches the content. */
export function verifyId(obj: { id: string } & Record<string, unknown>): boolean {
  const prefix = obj.id.slice(0, 3);
  if (prefix !== "ev_" && prefix !== "ln_" && prefix !== "fd_") return false;
  return contentId(prefix, obj) === obj.id;
}
