/**
 * Captures a read-only snapshot of the live testnet for the web UI (web/src/snapshot.json).
 * Uses the same commands and evidence layer as the CLI. No fixtures, nothing invented:
 * every value in the snapshot comes from a network response recorded as sealed evidence.
 */
import { writeFileSync } from "node:fs";
import { cmdInspect, cmdStatus, cmdTargets, type Ctx } from "../src/app/commands.js";
import { DEFAULT_HTTP } from "../src/core/http.js";
import { packageVersion } from "../src/core/version.js";
import { resolveNetwork } from "../src/domain/networks.js";
import { TransportEvidence } from "../src/evidence/transport.js";

const TX = process.argv[2] ?? "0xabdf72563709521d791b6448e96352d88e3074a3b632e7e377babc3f41eb756b";
const network = resolveNetwork("testnet", {});
const sink = new TransportEvidence({
  network: { label: network.label, cosmosChainId: network.cosmosChainId, evmChainId: network.evmChainId },
  clientVersion: packageVersion(),
  transport: "network",
});
const ctx: Ctx = { network, http: { ...DEFAULT_HTTP, sink } };

const status = await cmdStatus(ctx);
const { report: targetsReport, targets } = await cmdTargets(ctx, { verifyPins: true });
const tx = await cmdInspect(ctx, TX, { replay: false });

const strip = <T extends { evidence?: unknown }>(r: T): Omit<T, "evidence"> => {
  const copy: Partial<T> = { ...r };
  delete copy.evidence;
  return copy as Omit<T, "evidence">;
};
const records = sink.store.allRecords().map((r) => ({
  id: r.id,
  class: r.class,
  kind: r.source.kind,
  method: r.source.method,
  endpoint: r.source.endpoint,
  availability: r.availability,
  status: r.verification.status,
  checks: r.verification.checks,
  observedAt: r.observedAt,
  bytes: r.raw?.bytes ?? null,
  sha256: r.raw?.sha256 ?? null,
  height: r.source.serverHints?.cosmosBlockHeight ?? null,
  error: r.error ?? null,
}));

writeFileSync(
  "web/src/snapshot.json",
  JSON.stringify(
    {
      capturedAt: new Date().toISOString(),
      tool: packageVersion(),
      status: strip(status),
      targets: { ...strip(targetsReport), rows: targets },
      tx: strip(tx),
      records,
    },
    null,
    1,
  ) + "\n",
);
console.log(
  `snapshot: ${records.length} evidence records, readiness ${status.readiness}, tx ${tx.summary.exitReason}`,
);
