import { describe, expect, it } from "vitest";
import { EvmRpcClient } from "../../src/adapters/evm.js";
import { RestClient } from "../../src/adapters/rest.js";
import { EvidenceLog } from "../../src/core/evidence.js";
import { inspectTransaction, normalizeHash, parseCrossVmEvents } from "../../src/domain/inspect.js";
import { fakeFetch, fixture, rpcErr, rpcOk, type Routes } from "../../src/lab/fixture-network.js";

const EVM_HASH = "0xabdf72563709521d791b6448e96352d88e3074a3b632e7e377babc3f41eb756b";
const COSMOS_HASH = "AD4A611208D7FABD1516917457628C71564C9D8F95C3BD7C34739DC5673D8CD3";
const MSG_ID = "19d28beece81c4e35c61a1876cea205d";
const traceOff = (m: string) => rpcErr(-32601, `the method ${m} does not exist/is not available`);
const paramHash = (b: unknown) => String(((b as { params?: unknown[] })?.params ?? [])[0] ?? "");
const result = (f: string) => (fixture(f) as { result: unknown }).result;

function routes(over: Routes = {}): Routes {
  return {
    // hash-aware, like the real node: only the reference hash exists on the EVM lane
    "rpc:eth_getTransactionByHash": ({ body }) =>
      paramHash(body) === EVM_HASH ? rpcOk(result("testnet/evm-tx-crossvm.json")) : rpcOk(null),
    "rpc:eth_getTransactionReceipt": ({ body }) =>
      paramHash(body) === EVM_HASH ? rpcOk(result("testnet/evm-receipt-crossvm.json")) : rpcOk(null),
    "/cosmos/tx/v1beta1/txs": { body: fixture("testnet/cosmos-search-by-eth-hash.json") },
    [`/cosmos/tx/v1beta1/txs/${COSMOS_HASH}`]: { body: fixture("testnet/cosmos-tx-evm-crossvm.json") },
    [`/qorechain/crossvm/v1/message/${MSG_ID}`]: { body: { message: null, found: false } },
    "rpc:debug_traceTransaction": traceOff("debug_traceTransaction"),
    "rpc:trace_transaction": traceOff("trace_transaction"),
    "rpc:debug_traceCall": traceOff("debug_traceCall"),
    ...over,
  };
}
function deps(r: Routes) {
  const f = fakeFetch(r);
  const ev = new EvidenceLog();
  const http = { timeoutMs: 500, maxRetries: 0, maxResponseBytes: 5e6, fetchImpl: f.impl, retryDelayMs: 0 };
  return {
    f,
    ev,
    rest: new RestClient("https://rest.example", ev, http),
    evm: new EvmRpcClient("https://evm.example", ev, http),
    evidence: ev,
    http,
  };
}

describe("transaction inspection on the recorded real testnet transaction", () => {
  it("success receipt parsed; logs preserved raw (no ABI known)", async () => {
    const d = deps(routes());
    const r = await inspectTransaction(EVM_HASH, d);
    expect(r.status).toBe("success");
    expect(r.evm?.blockNumber).toBe("0xa8d274");
    expect(r.evm?.gasUsed).toBe("0xf4240");
    expect(r.evm?.logs).toHaveLength(2);
    expect(r.evm?.logs[0]?.decodedName).toBeUndefined();
    expect(r.evm?.logs[0]?.topics[0]).toMatch(/^0xddf252ad/);
  });

  it("exact correlations: EVM tx <-> Cosmos tx (ethereumTxHash), tx contains crossvm events, request/response share id", async () => {
    const r = await inspectTransaction(EVM_HASH, deps(routes()));
    const rel = (x: string) => r.correlations.filter((c) => c.relation === x);
    expect(rel("evm_tx_is_cosmos_tx")).toHaveLength(1);
    expect(rel("evm_tx_is_cosmos_tx")[0]?.confidence).toBe("exact");
    expect(rel("transaction_contains_event").length).toBe(2);
    expect(
      rel("transaction_contains_event").every((c) => c.toId === MSG_ID && c.confidence === "exact"),
    ).toBe(true);
    expect(rel("message_result")).toHaveLength(1);
    expect(r.crossvmEvents.map((e) => e.type)).toEqual(["crossvm_request", "crossvm_response"]);
    expect(r.crossvmEvents[1]?.attributes["status"]).toBe("executed");
  });

  it("sync vs async: events in-tx + no durable record => in-transaction (sync); no fabricated message link", async () => {
    const r = await inspectTransaction(EVM_HASH, deps(routes()));
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]?.state).toBe("not_found_or_pruned");
    expect(r.messages[0]?.explanation).toMatch(/NOT treated as failed/);
    expect(r.executionModel.value).toBe("in-transaction (sync)");
    expect(r.correlations.some((c) => c.relation === "event_identifies_message")).toBe(false);
  });

  it("inspecting by Cosmos hash finds the EVM view through the ethereum_tx event", async () => {
    const r = await inspectTransaction(COSMOS_HASH, deps(routes()));
    expect(r.cosmos?.hash).toBe(COSMOS_HASH);
    expect(r.evm?.hash).toBe(EVM_HASH);
    expect(r.correlations.some((c) => c.relation === "evm_tx_is_cosmos_tx")).toBe(true);
  });

  it("trace probes recorded as unavailable; limitation text present", async () => {
    const r = await inspectTransaction(EVM_HASH, deps(routes()));
    expect(r.traces.filter((t) => !t.method.startsWith("eth_")).map((t) => [t.method, t.available])).toEqual([
      ["debug_traceTransaction", false],
      ["trace_transaction", false],
      ["debug_traceCall", false],
    ]);
    expect(r.gaps.join(" ")).toMatch(/TRACE_METHOD_UNAVAILABLE/);
    expect(r.limitations.join(" ")).toMatch(/not an instruction-by-instruction EVM trace/);
  });

  it("never probes eth_subscribe (WebSocket capability checks are deferred)", async () => {
    const r = await inspectTransaction(EVM_HASH, deps(routes()));
    expect(r.traces.map((t) => t.method)).toEqual([
      "debug_traceTransaction",
      "trace_transaction",
      "debug_traceCall",
    ]);
    expect(r.gaps.join(" ")).toMatch(/TRACE_METHOD_UNAVAILABLE/);
  });

  it("the read-only client refuses eth_subscribe", async () => {
    const { EvmRpcClient } = await import("../../src/adapters/evm.js");
    const { EvidenceLog } = await import("../../src/core/evidence.js");
    const c = new EvmRpcClient("https://x.invalid", new EvidenceLog(), {
      timeoutMs: 1,
      maxRetries: 0,
      maxResponseBytes: 1,
    });
    await expect(c.call("eth_subscribe", ["newHeads"])).rejects.toThrow(/not on the read-only allowlist/);
  });

  it("a supported trace method is detected as available", async () => {
    const r = await inspectTransaction(
      EVM_HASH,
      deps(routes({ "rpc:debug_traceTransaction": rpcOk({ structLogs: [] }) })),
    );
    expect(r.traces.find((t) => t.method === "debug_traceTransaction")?.available).toBe(true);
  });

  it("only exact-evidence correlations exist; nothing is inferred from time or sender proximity", async () => {
    const r = await inspectTransaction(EVM_HASH, deps(routes()));
    expect(r.correlations.length).toBeGreaterThan(0);
    expect(r.correlations.every((c) => c.confidence === "exact")).toBe(true);
    expect(r.correlations.every((c) => c.evidenceIds.length > 0 || c.relation === "message_result")).toBe(
      true,
    );
  });

  it("bad hash input is rejected as input error", () => {
    expect(() => normalizeHash("0x123")).toThrow();
    expect(normalizeHash(EVM_HASH).cosmos).toBe(EVM_HASH.slice(2).toUpperCase());
  });
});

describe("failure states", () => {
  const none = (): Routes =>
    routes({
      "rpc:eth_getTransactionByHash": rpcOk(null),
      "rpc:eth_getTransactionReceipt": rpcOk(null),
      "/cosmos/tx/v1beta1/txs": { body: { tx_responses: [], total: "0" } },
      [`/cosmos/tx/v1beta1/txs/${EVM_HASH.slice(2).toUpperCase()}`]: {
        status: 404,
        body: { code: 5, message: "tx not found" },
      },
    });
  it("unknown transaction => not_found (TRANSACTION_NOT_FOUND state), no events invented", async () => {
    const r = await inspectTransaction(EVM_HASH, deps(none()));
    expect(r.status).toBe("not_found");
    expect(r.crossvmEvents).toEqual([]);
    expect(r.messages).toEqual([]);
  });

  it("reverted receipt parsed; opt-in replay at block-1 is labelled INFERRED", async () => {
    const rc = { ...(result("testnet/evm-receipt-crossvm.json") as object), status: "0x0" };
    const reason =
      "0x08c379a0" +
      "0000000000000000000000000000000000000000000000000000000000000020" +
      "0000000000000000000000000000000000000000000000000000000000000004" +
      "6e6f706500000000000000000000000000000000000000000000000000000000";
    const d = deps(
      routes({
        "rpc:eth_getTransactionReceipt": rpcOk(rc),
        "rpc:eth_call": rpcErr(3, "execution reverted: nope", reason),
      }),
    );
    const r = await inspectTransaction(EVM_HASH, d, { replayRevert: true });
    expect(r.status).toBe("reverted");
    expect(r.replay?.outcome).toMatchObject({ kind: "reverted", reason: "nope" });
    expect(r.replay?.request.blockTag).toBe("0xa8d273");
    expect(r.replay?.notes.join(" ")).toMatch(/INFERRED/);
  });

  it("EVM RPC unavailable is a gap, not 'not found'", async () => {
    const r = await inspectTransaction(
      EVM_HASH,
      deps(
        routes({
          "rpc:eth_getTransactionByHash": { throw: "timeout" },
          "rpc:eth_getTransactionReceipt": { throw: "timeout" },
          "/cosmos/tx/v1beta1/txs": { throw: "timeout" },
          [`/cosmos/tx/v1beta1/txs/${EVM_HASH.slice(2).toUpperCase()}`]: { throw: "timeout" },
        }),
      ),
    );
    expect(r.status).toBe("unknown");
    expect(r.gaps.join(" ")).toMatch(/unavailable/);
  });
});

describe("async lifecycle with SYNTHETIC fixtures — documented fields only, not chain observations", () => {
  const rec = (status: string, extra: Record<string, unknown> = {}) => ({
    body: {
      found: true,
      message: {
        id: MSG_ID,
        source_vm: "evm",
        target_vm: "cosmwasm",
        status,
        created_height: "100",
        ...extra,
      },
    },
  });
  const asyncEvents = {
    tx_response: {
      height: "100",
      txhash: COSMOS_HASH,
      code: 0,
      events: [
        {
          type: "crossvm_request",
          attributes: [
            { key: "message_id", value: MSG_ID },
            { key: "msg_index", value: "0" },
          ],
        },
      ],
    },
  };
  const run = (message: Routes[string]) =>
    inspectTransaction(
      COSMOS_HASH,
      deps(
        routes({
          "rpc:eth_getTransactionByHash": rpcOk(null),
          "rpc:eth_getTransactionReceipt": rpcOk(null),
          [`/cosmos/tx/v1beta1/txs/${COSMOS_HASH}`]: { body: asyncEvents },
          [`/qorechain/crossvm/v1/message/${MSG_ID}`]: message,
        }),
      ),
    );

  it.each(["pending", "executed", "failed", "timed_out"])(
    "status %s is taken from the record, not guessed",
    async (s) => {
      const r = await run(rec(s, s === "failed" ? { error: "contract rejected" } : {}));
      expect(r.messages[0]?.record?.status).toBe(s);
      expect(r.executionModel.value).toBe("queued (async)");
      expect(
        r.correlations.some((c) => c.relation === "event_identifies_message" && c.confidence === "exact"),
      ).toBe(true);
    },
  );

  it("response linked only by exact message id; request without response and without record stays unknown", async () => {
    const r = await run({ body: { message: null, found: false } });
    expect(r.executionModel.value).toBe("unknown");
    expect(r.correlations.some((c) => c.relation === "message_result")).toBe(false);
  });

  it("pruned/absent message is 'not_found_or_pruned', never 'failed'", async () => {
    const r = await run({ body: { message: null, found: false } });
    expect(r.messages[0]?.state).toBe("not_found_or_pruned");
    expect(r.messages[0]?.record).toBeUndefined();
  });

  it("unknown status value maps to unknown, not a guessed state", async () => {
    const r = await run(rec("weird"));
    expect(r.messages[0]?.record?.status).toBe("unknown");
  });

  it("events keep raw attributes; nothing is merged by time proximity", () => {
    const ev = parseCrossVmEvents([
      {
        type: "crossvm_response",
        attributes: [
          { key: "message_id", value: "x" },
          { key: "weird", value: "<script>alert(1)</script>" },
        ],
      },
    ]);
    expect(ev[0]?.raw).toContainEqual({ key: "weird", value: "<script>alert(1)</script>" });
  });
});
