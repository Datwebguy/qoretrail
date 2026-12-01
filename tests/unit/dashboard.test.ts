import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderDashboard } from "../../src/app/dashboard.js";
import { appendHistory, MAX_HISTORY_ENTRIES, readHistory } from "../../src/app/history.js";
import { runCli } from "../../src/cli/program.js";
import {
  fakeFetch,
  fixture,
  rpcErr,
  rpcOk,
  testnetRoutes,
  type Routes,
} from "../../src/lab/fixture-network.js";
import { reportSchema } from "../../src/domain/report.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "qt-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const HASH = "0xabdf72563709521d791b6448e96352d88e3074a3b632e7e377babc3f41eb756b";
const result = (f: string) => (fixture(f) as { result: unknown }).result;
const routes = (over: Routes = {}): Routes =>
  testnetRoutes({
    "rpc:eth_getTransactionByHash": ({ body }) =>
      String(((body as { params: unknown[] }).params ?? [])[0]) === HASH
        ? rpcOk(result("testnet/evm-tx-crossvm.json"))
        : rpcOk(null),
    "rpc:eth_getTransactionReceipt": ({ body }) =>
      String(((body as { params: unknown[] }).params ?? [])[0]) === HASH
        ? rpcOk(result("testnet/evm-receipt-crossvm.json"))
        : rpcOk(null),
    "/cosmos/tx/v1beta1/txs": { body: fixture("testnet/cosmos-search-by-eth-hash.json") },
    "/qorechain/crossvm/v1/message/19d28beece81c4e35c61a1876cea205d": {
      body: { message: null, found: false },
    },
    "rpc:debug_traceTransaction": rpcErr(-32601, "does not exist"),
    "rpc:trace_transaction": rpcErr(-32601, "does not exist"),
    "rpc:debug_traceCall": rpcErr(-32601, "does not exist"),
    ...over,
  });

async function cli(args: string[], r: Routes) {
  const f = fakeFetch(r);
  let out = "",
    err = "";
  const code = await runCli(["node", "qoretrail", ...args], {
    out: (s) => (out += s),
    err: (s) => (err += s),
    fetchImpl: f.impl,
    now: () => new Date("2026-12-01T00:00:00Z"),
  });
  return { code, out, err, calls: f.calls };
}

describe("dashboard command", () => {
  it("writes one script-free HTML file with all five views and only read-only network calls", async () => {
    const out = join(tmp(), "d.html");
    const r = await cli(["dashboard", "--out", out, "--tx", HASH, "--with-tests"], routes());
    expect(r.code).toBe(0);
    const html = readFileSync(out, "utf8");
    for (const id of ["overview", "targets", "tests", "tx", "evidence"])
      expect(html).toContain(`id="p-${id}"`);
    expect(html).not.toMatch(/<script/i);
    expect(html).toMatch(/default-src 'none'/);
    expect(html).toMatch(/in-transaction \(sync\)/);
    expect(html).toMatch(/crossvm_request/);
    expect(html).toMatch(/evm_tx_is_cosmos_tx/);
    expect(html).toMatch(/unavailable/); // trace capability
    expect(html).toMatch(/SYNTHETIC: hand-made failure case/);
    expect(html).not.toMatch(/wallet connect|eth_sendRawTransaction/i);
    const methods = r.calls.map((c) => (c.body as { method?: string } | undefined)?.method).filter(Boolean);
    expect(methods.some((m) => /send|sign/i.test(String(m)))).toBe(false);
  });

  it("escapes hostile chain text everywhere it can appear", () => {
    const evil = `<script>alert(1)</script><img src=x onerror=alert(2)>`;
    const base = reportSchema.parse({
      schemaVersion: "1.0.0",
      generatedAt: evil,
      tool: { name: "qoretrail", version: "0" },
      command: "status",
      mode: "live",
      network: {
        label: evil,
        alias: "custom",
        cosmosChainId: evil,
        evmChainId: 1,
        endpoints: { rest: evil, consensusRpc: evil, evmRpc: evil },
      },
      readiness: "READY",
      summary: { pass: 0, fail: 0, warning: 0, unknown: 0, unsupported: 0, exitCode: 0, exitReason: "ok" },
      findings: [
        {
          code: evil,
          status: "pass",
          severity: "info",
          title: evil,
          detail: evil,
          remediation: evil,
          required: true,
          evidenceIds: [evil],
        },
      ],
      transactions: [
        {
          status: evil,
          evm: { hash: evil },
          crossvmEvents: [{ type: evil, attributes: { [evil]: evil } }],
          executionModel: { value: evil, basis: evil },
          traces: [{ method: evil, available: false, detail: evil }],
        },
      ],
      messages: [],
      correlations: [{ relation: evil, confidence: evil, explanation: evil }],
      evidence: [
        {
          id: evil,
          sourceType: "rest",
          endpoint: evil,
          methodOrRoute: evil,
          observedAt: evil,
          outcome: evil,
        },
      ],
      limitations: [evil, evil],
    });
    const html = renderDashboard({
      status: base,
      transaction: base,
      targets: {
        report: base,
        targets: [
          {
            entry: evil,
            vm: evil,
            address: evil,
            pin: { code_id: evil, history_len: evil },
            pinMatches: false,
            liveCodeId: evil,
          },
        ],
      },
      tests: {
        ...base,
        tests: [{ id: evil, status: evil, title: evil, expected: evil, observed: evil, evidenceNote: evil }],
      },
      history: [
        {
          at: evil,
          command: evil,
          mode: "live",
          network: evil,
          readiness: evil,
          pass: 0,
          fail: 0,
          warning: 0,
          unknown: 0,
          exitCode: 0,
          schemaVersion: "1.0.0",
        },
      ],
    });
    expect(html).not.toMatch(/<script>alert/i);
    expect(html).not.toMatch(/<img src=x/i);
    expect(html.match(/&lt;script&gt;/g)?.length).toBeGreaterThan(10);
  });

  it("rejects a non-.html output path (exit 2)", async () => {
    expect((await cli(["dashboard", "--out", join(tmp(), "x.txt")], routes())).code).toBe(2);
  });
});

describe("optional local history", () => {
  it("--history appends one bounded summary line per run, with no raw responses", async () => {
    const file = join(tmp(), "h", "runs.jsonl");
    await cli(["--history", file, "status"], routes());
    await cli(["--history", file, "status"], routes());
    const lines = readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    const e = JSON.parse(lines[0] as string) as Record<string, unknown>;
    expect(Object.keys(e).sort()).toEqual([
      "at",
      "command",
      "exitCode",
      "fail",
      "mode",
      "network",
      "pass",
      "readiness",
      "schemaVersion",
      "unknown",
      "warning",
    ]);
    expect(lines.join("")).not.toMatch(/rawExcerpt|http/);
  });

  it("skips corrupt lines, never throws, and caps the number of entries", () => {
    const file = join(tmp(), "c.jsonl");
    const good = JSON.stringify({
      at: "t",
      command: "status",
      mode: "live",
      network: "n",
      pass: 1,
      fail: 0,
      warning: 0,
      unknown: 0,
      exitCode: 0,
      schemaVersion: "1.0.0",
    });
    writeFileSync(file, [good, "{broken", '{"x":1}', good].join("\n") + "\n");
    expect(readHistory(file)).toHaveLength(2);
    writeFileSync(
      file,
      Array(MAX_HISTORY_ENTRIES + 50)
        .fill(good)
        .join("\n") + "\n",
    );
    expect(readHistory(file)).toHaveLength(MAX_HISTORY_ENTRIES);
    expect(existsSync(file)).toBe(true);
  });

  it("refuses a history path that is not .jsonl (exit 2)", async () => {
    expect((await cli(["--history", join(tmp(), "h.txt"), "status"], routes())).code).toBe(2);
    expect(() => appendHistory("x.txt", {} as never)).toThrow();
  });
});
