import { CLASS_RANK } from "./policy.js";
import { verifyId } from "./seal.js";
import {
  evidenceLinkSchema,
  evidenceRecordSchema,
  type EvidenceClass,
  type EvidenceLink,
  type EvidenceRecord,
} from "./types.js";

/**
 * Append-only, in-memory store. Records are never mutated; a correction is a new record
 * with lifecycle.supersedes. Contradictions are new records with lifecycle.conflictsWith.
 */
export class EvidenceStore {
  private readonly records = new Map<string, EvidenceRecord>();
  private readonly links = new Map<string, EvidenceLink>();
  private readonly supersededBy = new Map<string, string>();
  private readonly order: string[] = [];

  addRecord(rec: EvidenceRecord): EvidenceRecord {
    evidenceRecordSchema.parse(rec);
    if (!verifyId(rec as unknown as { id: string } & Record<string, unknown>))
      throw new Error(`record ${rec.id}: id does not match content`);
    if (this.records.has(rec.id)) return this.records.get(rec.id)!;
    const sup = rec.lifecycle.supersedes;
    if (sup !== undefined) {
      if (!this.records.has(sup)) throw new Error(`record ${rec.id} supersedes unknown record ${sup}`);
      if (this.supersededBy.has(sup))
        throw new Error(`record ${sup} is already superseded by ${this.supersededBy.get(sup)}`);
      if (!rec.lifecycle.correctionReason)
        throw new Error(`record ${rec.id} supersedes ${sup} without a correctionReason`);
    }
    for (const c of rec.lifecycle.conflictsWith ?? [])
      if (!this.records.has(c)) throw new Error(`record ${rec.id} conflicts with unknown record ${c}`);
    for (const p of [...(rec.derivation?.premises ?? []), ...(rec.inference?.premises ?? [])])
      if (!this.records.has(p)) throw new Error(`record ${rec.id} cites unknown premise ${p}`);
    this.records.set(rec.id, rec);
    this.order.push(rec.id);
    if (sup !== undefined) this.supersededBy.set(sup, rec.id);
    return rec;
  }

  addLink(link: EvidenceLink): EvidenceLink {
    evidenceLinkSchema.parse(link);
    if (!verifyId(link as unknown as { id: string } & Record<string, unknown>))
      throw new Error(`link ${link.id}: id does not match content`);
    for (const end of [link.from.recordId, link.to.recordId])
      if (!this.records.has(end)) throw new Error(`link ${link.id} references unknown record ${end}`);
    if (!link.checks.every((c) => c.passed))
      throw new Error(`link ${link.id}: a link is only stored when every check passed`);
    this.links.set(link.id, link);
    return link;
  }

  get(id: string): EvidenceRecord | undefined {
    return this.records.get(id);
  }
  /** The newest record in a supersede chain. */
  current(id: string): EvidenceRecord | undefined {
    let cur = id;
    while (this.supersededBy.has(cur)) cur = this.supersededBy.get(cur)!;
    return this.records.get(cur);
  }
  isSuperseded(id: string): boolean {
    return this.supersededBy.has(id);
  }
  /** Records that conflict with this one, in either direction. */
  conflictsOf(id: string): string[] {
    const out = new Set(this.records.get(id)?.lifecycle.conflictsWith ?? []);
    for (const r of this.records.values()) if (r.lifecycle.conflictsWith?.includes(id)) out.add(r.id);
    return [...out];
  }
  allRecords(): EvidenceRecord[] {
    return this.order.map((id) => this.records.get(id)!);
  }
  allLinks(): EvidenceLink[] {
    return [...this.links.values()];
  }
}

/**
 * Architecture v2 §5.0.3: does a record satisfy a requirement for a minimum class?
 * Requires: current (not superseded), no open conflict, verified status, and class at or above the minimum.
 * A simulation never satisfies a historical requirement because it ranks lower.
 */
export function satisfies(
  store: EvidenceStore,
  id: string,
  minimumClass: EvidenceClass,
): { ok: boolean; reason: string } {
  const rec = store.get(id);
  if (!rec) return { ok: false, reason: "record not found" };
  if (store.isSuperseded(id)) return { ok: false, reason: "record is superseded" };
  if (store.conflictsOf(id).length > 0) return { ok: false, reason: "record has unresolved conflicts" };
  if (rec.verification.status !== "verified")
    return { ok: false, reason: `status is ${rec.verification.status}` };
  if (CLASS_RANK[rec.class] < CLASS_RANK[minimumClass])
    return { ok: false, reason: `class ${rec.class} is below required ${minimumClass}` };
  return { ok: true, reason: "satisfied" };
}
