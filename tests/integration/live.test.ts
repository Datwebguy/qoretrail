import { describe, expect, it } from "vitest";
import { EvidenceLog } from "../../src/core/evidence.js";
import { DEFAULT_HTTP } from "../../src/core/http.js";
import { cmdStatus, cmdTest } from "../../src/app/commands.js";
import { resolveNetwork } from "../../src/domain/networks.js";

/** Opt-in live READ-ONLY checks (npm run test:integration). No keys, no signing, no broadcast. Skipped unless QORETRAIL_ALLOW_LIVE_READS=true. */
const live = process.env["QORETRAIL_ALLOW_LIVE_READS"] === "true";
const ctx = { network: resolveNetwork("testnet"), http: { ...DEFAULT_HTTP, timeoutMs: 20000 } };

describe.skipIf(!live)("live testnet (read-only)", () => {
  it("status reports a verified identity and a readiness verdict", async () => {
    const r = await cmdStatus(ctx);
    expect(r.network.observedCosmosChainId).toBe("qorechain-diana");
    expect(r.network.observedEvmChainId).toBe(9800);
    expect(["READY", "WARNING", "BLOCKED", "NOT_SUPPORTED", "UNKNOWN"]).toContain(r.readiness);
    expect(new EvidenceLog().all()).toEqual([]);
  });
  it("live read-only Test Lab passes", async () => {
    const r = await cmdTest(ctx, { liveReadOnly: true });
    expect(
      r.tests?.map((t) => `${String(t["id"])}:${String(t["status"])}`).filter((x) => x.endsWith("fail")),
    ).toEqual([]);
  });
});
