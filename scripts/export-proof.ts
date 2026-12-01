/**
 * Exports the recorded payment decisions from an evidence directory to JSON for the website.
 * Every run is verified first; the export fails if any run does not verify, so the site can only show checked evidence.
 *
 *   npx tsx scripts/export-proof.ts evidence/diana-2026-12-01 web/src/proof.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listRuns, verifyRun } from "../src/evidence/run-dir.js";
import type { EvidenceRecord } from "../src/evidence/types.js";

const [dir, out] = process.argv.slice(2);
if (!dir || !out) throw new Error("usage: export-proof <evidence dir> <output.json>");

const runs = listRuns(dir);
for (const r of runs) {
  const v = verifyRun(dir, r.runId);
  if (!v.ok) throw new Error(`run ${r.runId} does not verify: ${v.problems.join("; ")}`);
}

const payments: unknown[] = [];
interface WindowFact {
  observedAt: string;
  recordId: string;
  run: string;
  remainingBlocks: string;
  remainingTxs: string;
  remainingValueUqor: string;
  nativeOnly: boolean;
}
let window: WindowFact | null = null;
let network = "";
for (const r of runs) {
  const records = readFileSync(join(dir, "runs", r.runId, "records.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as EvidenceRecord);
  for (const rec of records) {
    network = rec.network.label;
    if (rec.subject.startsWith("agent-analysis:")) {
      const w = (rec.value as { window?: Record<string, unknown> | null }).window;
      if (
        w &&
        w["live"] === true &&
        rec.verification.status === "verified" &&
        (!window || rec.observedAt > window.observedAt)
      )
        window = {
          observedAt: rec.observedAt,
          recordId: rec.id,
          run: r.runId,
          remainingBlocks: String(w["remainingBlocks"]),
          remainingTxs: String(w["remainingTxs"]),
          remainingValueUqor: String(w["remainingValueUqor"]),
          nativeOnly: w["nativeOnly"] === true,
        };
    }
    if (!rec.subject.startsWith("agent-payment:")) continue;
    const v = rec.value as {
      to: string;
      uqor: string;
      outcome: string;
      reason: string;
      txHash?: string;
      height?: string;
    };
    const premise = rec.derivation?.premises[0];
    const read = records.find((x) => x.id === premise);
    payments.push({
      observedAt: rec.observedAt,
      to: v.to,
      uqor: v.uqor,
      outcome: v.outcome,
      reason: v.reason,
      txHash: v.txHash ?? null,
      height: v.height ?? null,
      recordId: rec.id,
      recordClass: rec.class,
      recordStatus: rec.verification.status,
      readSha256: read?.raw?.sha256 ?? null,
      run: r.runId,
    });
  }
}
payments.sort((a, b) =>
  String((a as { observedAt: string }).observedAt).localeCompare(
    String((b as { observedAt: string }).observedAt),
  ),
);
writeFileSync(
  out,
  JSON.stringify({ network, evidenceDir: dir, runsVerified: runs.length, window, payments }, null, 2) + "\n",
);
console.log(`exported ${payments.length} payment decision(s) from ${runs.length} verified run(s) to ${out}`);
