import { createHash } from "node:crypto";

export type EvidenceSource = "rest" | "evm-rpc" | "consensus-rpc" | "sdk" | "fixture";

/** One observation of a remote fact. Never put credentials in requestSummary. */
export interface Evidence {
  id: string;
  sourceType: EvidenceSource;
  endpoint: string;
  methodOrRoute: string;
  observedAt: string;
  blockHeight?: string;
  requestSummary?: Record<string, unknown>;
  /** "ok" | "http-<status>" | "timeout" | "network-error" | "bad-json" | "too-large" | "rpc-error" */
  outcome: string;
  responseDigest?: string;
  /** Raw body kept for debug artifacts, bounded. */
  rawExcerpt?: string;
}

export function digest(text: string): string {
  return "sha256:" + createHash("sha256").update(text).digest("hex");
}

/** Collects evidence for one run; ids are stable and sequential (E1, E2, ...). */
export class EvidenceLog {
  private readonly items: Evidence[] = [];
  add(e: Omit<Evidence, "id">): Evidence {
    const ev: Evidence = { id: `E${this.items.length + 1}`, ...e };
    this.items.push(ev);
    return ev;
  }
  all(): Evidence[] {
    return [...this.items];
  }
}
