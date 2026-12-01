import { describe, expect, it } from "vitest";
import { EvidenceLog } from "../../src/core/evidence.js";
import { collectSnapshot, evaluateReadiness, type ReadinessInput } from "../../src/domain/readiness.js";
import { resolveNetwork } from "../../src/domain/networks.js";
import {
  fakeFetch,
  fixture,
  mainnetRoutes,
  rpcOk,
  testnetRoutes,
  type Routes,
} from "../../src/lab/fixture-network.js";

const TARGET = "qor14hj2tavq8fpesdwxxcu44rty3hh90vhujrvcmstl4zr3txmfvw9s93uuqt";
const http = (impl: typeof fetch) => ({
  timeoutMs: 500,
  maxRetries: 0,
  maxResponseBytes: 2_000_000,
  fetchImpl: impl,
  retryDelayMs: 0,
});

async function run(net: "testnet" | "mainnet", routes: Routes, input: Partial<ReadinessInput> = {}) {
  const { impl } = fakeFetch(routes);
  const i: ReadinessInput = { targetVm: 1, ...input };
  const snap = await collectSnapshot(
    resolveNetwork(net),
    i,
    new EvidenceLog(),
    http(impl),
    () => new Date("2026-12-01T00:00:00Z"),
  );
  return evaluateReadiness(snap, i);
}
const get = (r: Awaited<ReturnType<typeof run>>, code: string) => r.findings.find((f) => f.code === code);
const clone = <T>(x: unknown) => JSON.parse(JSON.stringify(x)) as T;

describe("network readiness (N-001..N-012)", () => {
  it("N-001/N-004/N-008: recorded live testnet with allowlisted target is not blocked, and nothing is invented", async () => {
    const r = await run("testnet", testnetRoutes(), { target: TARGET });
    expect(get(r, "NETWORK_IDENTITY")?.status).toBe("pass");
    expect(get(r, "PRECOMPILE_ACTIVE")?.status).toBe("pass");
    expect(get(r, "MODULE_ENABLED")?.status).toBe("pass");
    expect(get(r, "CROSSVM_MESSAGE_ENABLED")?.status).toBe("pass");
    expect(get(r, "TARGET_ALLOWLISTED")?.status).toBe("pass");
    expect(get(r, "TARGET_PIN_MATCH")?.status).toBe("pass");
    // window not checked and schema not validated => WARNING, never READY
    expect(r.readiness).toBe("WARNING");
    expect(get(r, "CALLER_WINDOW")?.title).toBe("WINDOW_STATUS_NOT_CHECKED");
  });

  it("N-002: mainnet is NOT_SUPPORTED (inactive precompile), module flag alone is not enough", async () => {
    const r = await run("mainnet", mainnetRoutes(), { target: TARGET });
    expect(get(r, "PRECOMPILE_ACTIVE")?.errorCode).toBe("PRECOMPILE_INACTIVE");
    expect(get(r, "CROSSVM_MESSAGE_ENABLED")?.errorCode).toBe("CROSSVM_MESSAGE_DISABLED");
    expect(get(r, "MODULE_ENABLED")?.status).toBe("pass"); // separate check, still enabled on mainnet
    expect(r.readiness).toBe("NOT_SUPPORTED");
  });

  it("N-003: REST/EVM chain mismatch fails closed", async () => {
    const r = await run("testnet", testnetRoutes({ "rpc:eth_chainId": rpcOk("0x2649") }));
    expect(get(r, "NETWORK_IDENTITY")?.errorCode).toBe("NETWORK_IDENTITY_MISMATCH");
    expect(r.readiness).toBe("BLOCKED");
  });

  it("N-005: precompile absent from list", async () => {
    const evm = clone<{ params: { active_static_precompiles: string[] } }>(
      fixture("testnet/evm-params.json"),
    );
    evm.params.active_static_precompiles = ["0x0000000000000000000000000000000000000a01"];
    const r = await run("testnet", testnetRoutes({ "/cosmos/evm/vm/v1/params": { body: evm } }));
    expect(get(r, "PRECOMPILE_ACTIVE")?.status).toBe("fail");
    expect(r.readiness).toBe("NOT_SUPPORTED");
  });

  it("N-004b: address comparison is case-insensitive (live list mixes case)", async () => {
    const evm = clone<{ params: { active_static_precompiles: string[] } }>(
      fixture("testnet/evm-params.json"),
    );
    evm.params.active_static_precompiles = [
      "0x0000000000000000000000000000000000000901".toUpperCase().replace("0X", "0x"),
    ];
    const r = await run("testnet", testnetRoutes({ "/cosmos/evm/vm/v1/params": { body: evm } }));
    expect(get(r, "PRECOMPILE_ACTIVE")?.status).toBe("pass");
  });

  it("N-006: module enabled=false", async () => {
    const cv = clone<{ enabled: boolean }>(fixture("testnet/crossvm-params.json"));
    cv.enabled = false;
    const r = await run("testnet", testnetRoutes({ "/qorechain/crossvm/v1/params": { body: cv } }));
    expect(get(r, "MODULE_ENABLED")?.errorCode).toBe("CROSSVM_MODULE_DISABLED");
    expect(r.readiness).toBe("BLOCKED");
  });

  it("N-007: breaker lists MsgCrossVMCall on testnet", async () => {
    const r = await run(
      "testnet",
      testnetRoutes({
        "/cosmos/circuit/v1/disable_list": {
          body: { disabled_list: ["/qorechain.crossvm.v1.MsgCrossVMCall"] },
        },
      }),
    );
    expect(get(r, "CROSSVM_MESSAGE_ENABLED")?.errorCode).toBe("CROSSVM_MESSAGE_DISABLED");
    expect(r.readiness).toBe("BLOCKED");
  });

  it("N-009: target not allowlisted", async () => {
    const r = await run("testnet", testnetRoutes(), { target: "qor1" + "q".repeat(58) });
    expect(get(r, "TARGET_ALLOWLISTED")?.errorCode).toBe("TARGET_NOT_ALLOWLISTED");
    expect(r.readiness).toBe("BLOCKED");
  });

  it("N-010: target pin mismatch (live code_id differs from pin)", async () => {
    const info = clone<{ contract_info: { code_id: string } }>(fixture("testnet/wasm-contract-info.json"));
    info.contract_info.code_id = "999";
    const route = `/cosmwasm/wasm/v1/contract/${TARGET}`;
    const r = await run("testnet", testnetRoutes({ [route]: { body: info } }), { target: TARGET });
    expect(get(r, "TARGET_PIN_MATCH")?.errorCode).toBe("TARGET_PIN_MISMATCH");
    expect(r.readiness).toBe("BLOCKED");
  });

  it("N-011: unavailable endpoint yields UNKNOWN, never BLOCKED", async () => {
    const r = await run(
      "testnet",
      testnetRoutes({
        "/cosmos/evm/vm/v1/params": { throw: "timeout" },
        "/qorechain/crossvm/v1/params": { status: 503, body: {} },
      }),
    );
    expect(get(r, "PRECOMPILE_ACTIVE")?.status).toBe("unknown");
    expect(get(r, "MODULE_ENABLED")?.status).toBe("unknown");
    expect(r.readiness).toBe("UNKNOWN");
  });

  it("N-012: missing field yields UNKNOWN, not a defaulted empty array", async () => {
    const r = await run("testnet", testnetRoutes({ "/cosmos/circuit/v1/disable_list": { body: {} } }));
    const f = get(r, "CROSSVM_MESSAGE_ENABLED");
    expect(f?.status).toBe("unknown");
    expect(f?.detail).toMatch(/schema not recognised/);
    expect(r.readiness).toBe("UNKNOWN");
  });

  it("malformed JSON is unknown", async () => {
    const r = await run("testnet", testnetRoutes({ "/qorechain/crossvm/v1/params": { text: "{not json" } }));
    expect(get(r, "MODULE_ENABLED")?.status).toBe("unknown");
  });

  const WIN = "/qorechain/pqc/v1/evm_window/qor1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqp67rf0d";
  const CALLER = "0x0000000000000000000000000000000000000001";
  const liveWindow = (extra: Record<string, unknown> = {}) => ({
    body: {
      found: true,
      live: true,
      opened_height: "1",
      expiry_height: "9999999999",
      max_txs: "10",
      used_txs: "0",
      max_value: "0",
      used_value: "0",
      remaining_blocks: "100",
      remaining_txs: "10",
      remaining_value: "0",
      native_only: false,
      allowed_targets: [],
      ...extra,
    },
  });

  it("window: recorded live 'no window' response => CALLER_WINDOW_REQUIRED (fail), caller conversion 0x->qor1", async () => {
    const r = await run(
      "testnet",
      testnetRoutes({ [WIN]: { body: fixture("testnet/evm-window-none.json") } }),
      { target: TARGET, caller: CALLER },
    );
    expect(get(r, "CALLER_WINDOW")?.errorCode).toBe("CALLER_WINDOW_REQUIRED");
    expect(r.readiness).toBe("BLOCKED");
  });

  it("window: live window with allowed_targets admitting 0x901 passes; READY needs no warnings", async () => {
    const r = await run(
      "testnet",
      testnetRoutes({
        [WIN]: liveWindow({ allowed_targets: ["0x0000000000000000000000000000000000000901"] }),
      }),
      { target: TARGET, caller: CALLER },
    );
    expect(get(r, "CALLER_WINDOW")?.status).toBe("pass");
    // TARGET_SCHEMA is always a warning: READY is never claimed while the execute schema is unvalidated.
    expect(r.readiness).toBe("WARNING");
  });

  it("window: scoped window that omits the precompile fails", async () => {
    const r = await run(
      "testnet",
      testnetRoutes({
        [WIN]: liveWindow({ allowed_targets: ["0x00000000000000000000000000000000000000aa"] }),
      }),
      { caller: CALLER },
    );
    expect(get(r, "CALLER_WINDOW")?.status).toBe("fail");
  });

  it("window: via-contract must itself be admitted", async () => {
    const helper = "0x00000000000000000000000000000000000000bb";
    const ok = await run("testnet", testnetRoutes({ [WIN]: liveWindow({ allowed_targets: [helper] }) }), {
      caller: CALLER,
      viaContract: helper,
    });
    expect(get(ok, "CALLER_WINDOW")?.status).toBe("pass");
  });

  it("window: nativeOnly and expired windows fail; garbage body is unrecognised, not 'no window'", async () => {
    const n = await run("testnet", testnetRoutes({ [WIN]: liveWindow({ native_only: true }) }), {
      caller: CALLER,
    });
    expect(get(n, "CALLER_WINDOW")?.status).toBe("fail");
    const e = await run("testnet", testnetRoutes({ [WIN]: liveWindow({ live: false }) }), { caller: CALLER });
    expect(get(e, "CALLER_WINDOW")?.status).toBe("fail");
    const g = await run("testnet", testnetRoutes({ [WIN]: { body: { unexpected: true } } }), {
      caller: CALLER,
    });
    expect(get(g, "CALLER_WINDOW")?.status).toBe("unknown");
  });

  it("targetVM 2 is not marked supported", async () => {
    const r = await run("testnet", testnetRoutes(), { targetVm: 2 });
    expect(get(r, "PATH_SUPPORTED")?.status).toBe("unsupported");
    expect(r.readiness).toBe("NOT_SUPPORTED");
  });
});
