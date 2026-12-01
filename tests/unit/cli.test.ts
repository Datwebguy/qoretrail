import { describe, expect, it } from "vitest";
import { renderHtml, renderText } from "../../src/app/render.js";
import { runCli } from "../../src/cli/program.js";
import { reportSchema } from "../../src/domain/report.js";
import {
  fakeFetch,
  fixture,
  mainnetRoutes,
  rpcErr,
  rpcOk,
  testnetRoutes,
  type Routes,
} from "../../src/lab/fixture-network.js";

const TARGET = "qor14hj2tavq8fpesdwxxcu44rty3hh90vhujrvcmstl4zr3txmfvw9s93uuqt";
const DUMMY = "qor1" + "q".repeat(58);
const FROM = "0x0000000000000000000000000000000000000001";

async function cli(args: string[], routes: Routes) {
  const f = fakeFetch(routes);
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
const json = (s: string) => JSON.parse(s) as ReturnType<typeof reportSchema.parse>;

describe("CLI end to end (offline, fixture network)", () => {
  it("status --json validates against the published report schema and exits 0", async () => {
    const r = await cli(["--json", "status"], testnetRoutes());
    expect(r.code).toBe(0);
    const rep = reportSchema.parse(json(r.out));
    expect(rep.readiness).toBe("READY");
    expect(rep.schemaVersion).toBe("1.0.0");
    expect(rep.evidence.length).toBeGreaterThan(3);
    expect(rep.evidence.every((e) => e.observedAt && e.endpoint)).toBe(true);
  });

  it("A-006/A-007: queue parameters are shown from the live response, never hardcoded", async () => {
    const cv = JSON.parse(JSON.stringify(fixture("testnet/crossvm-params.json"))) as Record<string, unknown>;
    cv["queue_timeout_blocks"] = "250";
    cv["record_retention_blocks"] = "777";
    cv["max_message_size"] = "4242";
    const r = await cli(
      ["--json", "status"],
      testnetRoutes({ "/qorechain/crossvm/v1/params": { body: cv } }),
    );
    const detail = json(r.out).findings.find((f) => f.code === "ALLOWLIST_COUNT")?.detail ?? "";
    expect(detail).toMatch(/queue_timeout_blocks 250/);
    expect(detail).toMatch(/record_retention_blocks 777/);
    expect(detail).toMatch(/max_message_size 4242/);
  });

  it("S-006: report evidence excerpts and response sizes are bounded", async () => {
    const big = { ...(fixture("testnet/crossvm-params.json") as object), padding: "x".repeat(50_000) };
    const r = await cli(
      ["--json", "status"],
      testnetRoutes({ "/qorechain/crossvm/v1/params": { body: big } }),
    );
    const rep = json(r.out);
    expect(rep.evidence.every((e) => (e.rawExcerpt?.length ?? 0) <= 2000)).toBe(true);
    expect(r.out.length).toBeLessThan(200_000);
  });

  it("--verbose prints evidence records to stderr", async () => {
    const r = await cli(["--verbose", "status"], testnetRoutes());
    expect(r.err).toMatch(/evidence E\d+ rest https:\/\/api-testnet\.qore\.host/);
  });

  it("regression: --contract is a single string (commander variadic bug)", async () => {
    const r = await cli(["--json", "check", "--contract", TARGET], testnetRoutes());
    expect(r.code).toBe(0);
    expect(json(r.out).findings.find((f) => f.code === "TARGET_ALLOWLISTED")?.status).toBe("pass");
  });

  it("mainnet status exits 1 (NOT_SUPPORTED)", async () => {
    const r = await cli(["--network", "mainnet", "--json", "status"], mainnetRoutes());
    expect(r.code).toBe(1);
    expect(json(r.out).readiness).toBe("NOT_SUPPORTED");
  });

  it("indeterminate network exits 3, never 1", async () => {
    const r = await cli(
      ["--json", "--retries", "0", "status"],
      testnetRoutes({
        "/cosmos/evm/vm/v1/params": { throw: "timeout" },
        "/qorechain/crossvm/v1/params": { throw: "network" },
        "/cosmos/circuit/v1/disable_list": { status: 503, body: {} },
      }),
    );
    expect(r.code).toBe(3);
    expect(json(r.out).readiness).toBe("UNKNOWN");
  });

  it("--strict turns warnings into exit 1", async () => {
    expect((await cli(["check", "--contract", TARGET], testnetRoutes())).code).toBe(0);
    expect((await cli(["--strict", "check", "--contract", TARGET], testnetRoutes())).code).toBe(1);
  });

  it("encode prints calldata-only and never touches the network", async () => {
    const r = await cli(["encode", "--contract", TARGET, "--payload", '{"x":1}'], {});
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/CALLDATA ONLY/);
    expect(r.out).toMatch(/data: 0x3c11078c/);
    expect(r.calls).toHaveLength(0);
  });

  it.each([
    [["encode", "--contract", "bogus", "--payload", "{}"]],
    [["encode", "--contract", TARGET, "--payload", "not json"]],
    [["encode", "--contract", TARGET, "--payload", "{}", "--target-vm", "2"]],
    [["encode", "--contract", TARGET]],
    [["--network", "nowhere", "status"]],
    [["--timeout", "5", "status"]],
    [["inspect", "0x123"]],
  ])("invalid input %j exits 2", async (args) => {
    const r = await cli(args as string[], testnetRoutes());
    expect(r.code).toBe(2);
  });

  it("dry-run: blocked preflight does not simulate; --skip-preflight simulates and classifies the refusal", async () => {
    const reason = `cross-VM bridge call refused: target cosmwasm:${DUMMY} is not allowlisted`;
    const routes = testnetRoutes({ "rpc:eth_call": rpcErr(3, `execution reverted: ${reason}`) });
    const blocked = await cli(
      ["--json", "dry-run", "--from", FROM, "--contract", DUMMY, "--payload", '{"p":1}'],
      routes,
    );
    expect(blocked.code).toBe(1);
    expect(
      blocked.calls.some((c) => (c.body as { method?: string } | undefined)?.method === "eth_call"),
    ).toBe(false);
    const forced = await cli(
      ["--json", "dry-run", "--from", FROM, "--contract", DUMMY, "--payload", '{"p":1}', "--skip-preflight"],
      routes,
    );
    const rep = json(forced.out);
    expect(rep.findings.find((f) => f.code === "DRYRUN_RESULT")?.errorCode).toBe("TARGET_NOT_ALLOWLISTED");
    const methods = forced.calls
      .map((c) => (c.body as { method?: string } | undefined)?.method)
      .filter(Boolean);
    expect(methods).toContain("eth_call");
    expect(methods.some((m) => /send|sign/i.test(String(m)))).toBe(false); // C-007
  });

  it("dry-run succeeds only as a labelled simulation", async () => {
    const out =
      "0x" + "20".padStart(64, "0") + "0b".padStart(64, "0") + "7b226f6b223a747275657d".padEnd(64, "0");
    const r = await cli(
      ["--json", "dry-run", "--from", FROM, "--contract", TARGET, "--payload", '{"p":1}'],
      testnetRoutes({ "rpc:eth_call": rpcOk(out) }),
    );
    const f = json(r.out).findings.find((x) => x.code === "DRYRUN_RESULT");
    expect(f?.status).toBe("pass");
    expect(f?.title).toMatch(/not persisted/);
  });

  it("dry-run refuses mainnet (exit 2)", async () => {
    expect(
      (
        await cli(
          ["--network", "mainnet", "dry-run", "--from", FROM, "--contract", TARGET, "--payload", "{}"],
          mainnetRoutes(),
        )
      ).code,
    ).toBe(2);
  });

  it("inspect --json on the recorded real tx", async () => {
    const hash = "0xabdf72563709521d791b6448e96352d88e3074a3b632e7e377babc3f41eb756b";
    const r = await cli(["--json", "inspect", hash], {
      "rpc:eth_getTransactionByHash": rpcOk(
        (fixture("testnet/evm-tx-crossvm.json") as { result: unknown }).result,
      ),
      "rpc:eth_getTransactionReceipt": rpcOk(
        (fixture("testnet/evm-receipt-crossvm.json") as { result: unknown }).result,
      ),
      "/cosmos/tx/v1beta1/txs": { body: fixture("testnet/cosmos-search-by-eth-hash.json") },
      "/qorechain/crossvm/v1/message/19d28beece81c4e35c61a1876cea205d": {
        body: { message: null, found: false },
      },
      "rpc:debug_traceTransaction": rpcErr(
        -32601,
        "the method debug_traceTransaction does not exist/is not available",
      ),
      "rpc:trace_transaction": rpcErr(-32601, "does not exist"),
      "rpc:debug_traceCall": rpcErr(-32601, "does not exist"),
    });
    expect(r.code).toBe(0);
    const rep = reportSchema.parse(json(r.out));
    expect(
      rep.correlations.some((c) => c.relation === "evm_tx_is_cosmos_tx" && c.confidence === "exact"),
    ).toBe(true);
    expect(rep.findings.some((f) => f.code === "TRACE_METHOD_UNAVAILABLE")).toBe(true);
    expect(rep.limitations.join(" ")).toMatch(/not an instruction-by-instruction EVM trace/);
  });

  it("test runs the offline Test Lab with no network calls and exit 0", async () => {
    const r = await cli(["--json", "test"], {});
    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(0);
    const rep = reportSchema.parse(json(r.out));
    expect(rep.mode).toBe("fixture");
    expect(rep.tests?.length).toBeGreaterThanOrEqual(14);
    expect(rep.tests?.every((t) => t["status"] === "pass")).toBe(true);
    expect(rep.limitations.join(" ")).toMatch(/Fixture mode/);
  });

  it("test --live-read-only refuses mainnet", async () => {
    expect((await cli(["--network", "mainnet", "test", "--live-read-only"], mainnetRoutes())).code).toBe(2);
  });

  it("report --format html produces a script-free static page", async () => {
    const r = await cli(["report", "--format", "html", "--contract", TARGET], testnetRoutes());
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/<!doctype html>/i);
    expect(r.out).not.toMatch(/<script/i);
    expect(r.out).toMatch(/Content-Security-Policy/);
  });

  it("report --with-tests includes the labelled Test Lab table", async () => {
    const r = await cli(["report", "--format", "html", "--with-tests"], testnetRoutes());
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/<h2>Test Lab<\/h2>/);
    expect(r.out).toMatch(/SYNTHETIC: hand-made failure case/);
    expect(r.out).toMatch(/REAL testnet tx 0xabdf/);
  });

  it("S-004: hostile chain-supplied text is escaped in HTML and control chars stripped in text output", () => {
    const hostile = `<script>alert(1)</script><img src=x onerror=alert(2)>\u001b[31m`;
    const rep = reportSchema.parse({
      schemaVersion: "1.0.0",
      generatedAt: "2026-12-01T00:00:00Z",
      tool: { name: "qoretrail", version: "0" },
      command: "inspect",
      mode: "live",
      network: {
        label: hostile,
        alias: "custom",
        cosmosChainId: hostile,
        evmChainId: 1,
        endpoints: { rest: hostile, consensusRpc: hostile, evmRpc: hostile },
      },
      summary: { pass: 0, fail: 0, warning: 1, unknown: 0, unsupported: 0, exitCode: 0, exitReason: "ok" },
      findings: [
        {
          code: "X",
          status: "warning",
          severity: "low",
          title: hostile,
          detail: hostile,
          required: false,
          evidenceIds: [],
        },
      ],
      transactions: [],
      messages: [],
      correlations: [],
      evidence: [
        {
          id: "E1",
          sourceType: "rest",
          endpoint: hostile,
          methodOrRoute: hostile,
          observedAt: hostile,
          outcome: hostile,
        },
      ],
      limitations: [hostile],
    });
    const html = renderHtml(rep);
    expect(html).not.toMatch(/<script>alert/i);
    expect(html).not.toMatch(/<img src=x/i);
    expect(html).toMatch(/&lt;script&gt;/);
    expect(renderText(rep)).not.toContain("\u001b");
  });

  it("global json error envelope on invalid input", async () => {
    const r = await cli(["--json", "encode", "--contract", "bad", "--payload", "{}"], {});
    expect(r.code).toBe(2);
    expect((JSON.parse(r.out) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
  });
});
