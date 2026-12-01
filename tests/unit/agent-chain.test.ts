import { describe, expect, it } from "vitest";
import { analyzeAgent } from "../../src/agent/analyze.js";
import { readAgentSnapshot } from "../../src/agent/chain.js";
import { sealAnalysis } from "../../src/agent/evidence.js";
import { runCli } from "../../src/cli/program.js";
import { QoretrailError } from "../../src/core/errors.js";
import { TransportEvidence } from "../../src/evidence/transport.js";
import { fakeFetch, type Routes } from "../../src/lab/fixture-network.js";

// Offline tests. Every response below is a hand-written fixture in the shape the testnet returns (checked against a
// live response on 2026-12-01). Nothing here is a network result, so all evidence is class test_fixture.
const ADDR = "qor1" + "q".repeat(58);
const NOW = new Date("2026-12-01T00:00:00Z");
const EXPIRY = String(Math.floor(new Date("2026-12-03T01:00:00Z").getTime() / 1000));
const A = `/qorechain/abstractaccount/v1/accounts/${ADDR}`;

const routes = (over: Routes = {}): Routes => ({
  [`${A}/spending_rules`]: {
    body: {
      rules: [
        {
          id: "agent",
          daily_limit: "3000000",
          per_tx_limit: "1000000",
          allowed_denoms: ["uqor"],
          enabled: true,
          allowed_evm_calls: [],
          denom_limits: [],
        },
      ],
      authenticator_rules: [],
    },
  },
  [`${A}/authenticators`]: {
    body: {
      authenticators: [
        {
          scheme: "ed25519",
          pubkey_hex: "aa".repeat(32),
          permissions: ["send"],
          expiry_unix: EXPIRY,
          label: "agent",
          created_at_unix: "1795000000",
          revoked: false,
          has_spend_rule: false,
        },
      ],
    },
  },
  [`/qorechain/pqc/v1/evm_window/${ADDR}`]: {
    body: {
      found: false,
      live: false,
      opened_height: "0",
      expiry_height: "0",
      max_txs: "0",
      used_txs: "0",
      max_value: "",
      used_value: "",
      remaining_blocks: "0",
      remaining_txs: "0",
      remaining_value: "",
      native_only: false,
      allowed_targets: [],
    },
  },
  "/qorechain/abstractaccount/v1/permission_schema": {
    body: {
      schema_version: "2",
      permissions: ["all", "send", "evm", "amm"],
      msg_permissions: { "/cosmos.bank.v1beta1.MsgSend": "send" },
    },
  },
  ...over,
});

const sink = () =>
  new TransportEvidence({
    network: { label: "fixture" },
    clientVersion: "t",
    transport: "fixture",
    now: () => NOW,
  });
const read = (r: Routes, s = sink()) =>
  readAgentSnapshot({
    rest: "https://x.invalid",
    address: ADDR,
    sink: s,
    now: () => NOW,
    fetchImpl: fakeFetch(r).impl,
  });

describe("readAgentSnapshot", () => {
  it("reads all four routes through the evidence layer and parses them", async () => {
    const s = sink();
    const r = await read(routes(), s);
    expect(r.recordIds).toHaveLength(4);
    expect(r.snapshot.keys[0]?.permissions).toEqual(["send"]);
    expect(r.snapshot.accountRules[0]?.dailyLimit).toBe(3_000_000n);
    expect(r.snapshot.permissionSchema?.permissions).toContain("amm");
    expect(r.recordIds.every((id) => s.store.get(id)?.class === "test_fixture")).toBe(true);
    const a = analyzeAgent(r.snapshot, NOW);
    expect(a.keys[0]?.denoms[0]?.untilExpiry).toEqual({ kind: "bounded", amount: 9_000_000n }); // 3 UTC days x 3 QOR
  });

  it("HTTP 404 on the rules and key routes means nothing is stored, and says so", async () => {
    const r = await read(
      routes({
        [`${A}/spending_rules`]: { status: 404, body: {} },
        [`${A}/authenticators`]: { status: 404, body: {} },
      }),
    );
    expect(r.snapshot.keys).toEqual([]);
    expect(r.snapshot.accountRules).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/404/);
  });

  it("any other failure aborts: an unavailable answer is never read as 'no limits'", async () => {
    await expect(read(routes({ [`${A}/spending_rules`]: { status: 500, body: {} } }))).rejects.toMatchObject({
      code: "NETWORK_UNAVAILABLE",
    });
    await expect(read(routes({ [`${A}/authenticators`]: { throw: "network" } }))).rejects.toBeInstanceOf(
      QoretrailError,
    );
    await expect(
      read(routes({ [`/qorechain/pqc/v1/evm_window/${ADDR}`]: { status: 500, body: {} } })),
    ).rejects.toMatchObject({ code: "NETWORK_UNAVAILABLE" });
  });

  it("a missing permission list degrades to 'not analysed' with a note", async () => {
    const r = await read(
      routes({ "/qorechain/abstractaccount/v1/permission_schema": { status: 500, body: {} } }),
    );
    expect(r.snapshot.permissionSchema).toBeNull();
    expect(r.notes.join(" ")).toMatch(/permission list/);
  });

  it("failed requests are still recorded as evidence", async () => {
    const s = sink();
    await read(
      routes({
        [`${A}/spending_rules`]: { status: 404, body: {} },
        [`${A}/authenticators`]: { status: 404, body: {} },
      }),
      s,
    );
    expect(s.store.allRecords().some((x) => x.availability === "not_found")).toBe(true);
  });

  it("refuses an invalid address and an injected fetch with a network sink", async () => {
    await expect(
      readAgentSnapshot({ rest: "https://x.invalid", address: "0xabc", sink: sink() }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const net = new TransportEvidence({ network: { label: "n" }, clientVersion: "t", transport: "network" });
    await expect(
      readAgentSnapshot({
        rest: "https://x.invalid",
        address: ADDR,
        sink: net,
        fetchImpl: fakeFetch(routes()).impl,
      }),
    ).rejects.toMatchObject({ code: "INTERNAL" });
  });
});

describe("sealAnalysis", () => {
  it("is verified only when every observation is, and takes the lowest class", async () => {
    const s = sink();
    const r = await read(routes(), s);
    const rec = sealAnalysis(s, analyzeAgent(r.snapshot, NOW), r.recordIds, NOW);
    expect(rec.derivation?.premises).toEqual(r.recordIds);
    expect(rec.class).toBe("test_fixture");
    expect(rec.verification.status).toBe("verified");
  });

  it("is inconclusive when an observation did not succeed (a 404 is a fact, not a verified read)", async () => {
    const s = sink();
    const r = await read(
      routes({
        [`${A}/spending_rules`]: { status: 404, body: {} },
        [`${A}/authenticators`]: { status: 404, body: {} },
      }),
      s,
    );
    const rec = sealAnalysis(s, analyzeAgent(r.snapshot, NOW), r.recordIds, NOW);
    expect(rec.verification.status).toBe("inconclusive");
  });
});

describe("agent inspect (CLI, offline)", () => {
  const run = async (args: string[], r = routes()) => {
    let out = "";
    const code = await runCli(["node", "qoretrail", ...args], {
      out: (x) => (out += x),
      err: () => {},
      fetchImpl: fakeFetch(r).impl,
      now: () => NOW,
    });
    return { code, out };
  };

  it("--json carries the worst case and the evidence ids", async () => {
    const r = await run(["--json", "agent", "inspect", ADDR]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.analysis.keys[0].denoms[0].untilExpiry).toEqual({ kind: "bounded", amount: "9000000" });
    expect(j.evidence.observations).toHaveLength(4);
    expect(j.evidence.class).toBe("test_fixture");
  });

  it("text output states the worst case in plain words", async () => {
    const r = await run(["agent", "inspect", ADDR]);
    expect(r.out).toMatch(/If this key is fully hijacked it can move at most/);
    expect(r.out).toMatch(/until expiry \(upper bound\) 9 QOR/);
  });

  it("an invalid address exits 2 and sends no request", async () => {
    const r = await run(["agent", "inspect", "not-an-address"]);
    expect(r.code).toBe(2);
  });
});
