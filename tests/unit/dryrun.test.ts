import { encodeAbiParameters } from "viem";
import { describe, expect, it } from "vitest";
import { EvmRpcClient } from "../../src/adapters/evm.js";
import { EvidenceLog } from "../../src/core/evidence.js";
import { QoretrailError } from "../../src/core/errors.js";
import { classifyRevert, runDryRun } from "../../src/domain/dryrun.js";
import { fakeFetch, rpcErr, rpcOk } from "../../src/lab/fixture-network.js";

const T = "qor1" + "q".repeat(58);
const FROM = "0x0000000000000000000000000000000000000001";
const errString = (s: string) => "0x08c379a0" + encodeAbiParameters([{ type: "string" }], [s]).slice(2);
const client = (routes: Parameters<typeof fakeFetch>[0]) => {
  const f = fakeFetch(routes);
  return {
    f,
    evm: new EvmRpcClient("https://x.example", new EvidenceLog(), {
      timeoutMs: 500,
      maxRetries: 0,
      maxResponseBytes: 1e6,
      fetchImpl: f.impl,
      retryDelayMs: 0,
    }),
  };
};
const req = { from: FROM, contract: T, payload: '{"a":1}' };

describe("dry-run", () => {
  it("only read methods are sent (block lookup, then eth_call); a write method is blocked structurally", async () => {
    const { f, evm } = client({ "rpc:eth_call": rpcOk("0x") });
    await runDryRun(req, evm);
    expect(f.calls.map((c) => (c.body as { method: string }).method)).toEqual([
      "eth_getBlockByNumber",
      "eth_call",
    ]);
    await expect(evm.call("eth_sendRawTransaction", ["0x00"])).rejects.toMatchObject({
      code: "WRITE_METHOD_BLOCKED",
    });
    await expect(evm.call("eth_sendTransaction", [{}])).rejects.toBeInstanceOf(QoretrailError);
    expect(f.calls.length).toBe(2); // blocked methods never reached the network
  });

  it("pins a named block tag to the exact block number it simulated against", async () => {
    const { f, evm } = client({
      "rpc:eth_getBlockByNumber": rpcOk({ number: "0x10" }),
      "rpc:eth_call": rpcOk("0x"),
    });
    const r = await runDryRun(req, evm);
    expect(r.simulatedAt).toEqual({ requestedTag: "latest", blockNumber: "16", pinned: true });
    expect((f.calls[1]!.body as { params: unknown[] }).params[1]).toBe("0x10");
  });

  it("records an unpinned simulation when the block cannot be read", async () => {
    const { evm } = client({ "rpc:eth_call": rpcOk("0x") });
    const r = await runDryRun(req, evm);
    expect(r.simulatedAt.pinned).toBe(false);
    expect(r.notes.join(" ")).toMatch(/could not be read/);
  });

  it("empty return is ambiguous, never success", async () => {
    const { evm } = client({ "rpc:eth_call": rpcOk("0x") });
    const r = await runDryRun(req, evm);
    expect(r.outcome.kind).toBe("empty-return-ambiguous");
    expect(r.notes.join(" ")).toMatch(/simulation/);
  });

  it("allowlist refusal (string recorded from live testnet) is decoded and classified", async () => {
    const reason = `cross-VM bridge call refused: target cosmwasm:${T} is not allowlisted`;
    const { evm } = client({ "rpc:eth_call": rpcErr(3, `execution reverted: ${reason}`, errString(reason)) });
    const r = await runDryRun(req, evm);
    expect(r.outcome).toMatchObject({
      kind: "reverted",
      classification: "TARGET_NOT_ALLOWLISTED",
      confidence: "verified-string",
      reason,
    });
  });

  it("a target parse error is distinguished from an inactive precompile (empty return)", async () => {
    const reason =
      "Error parsing into type cw20_base::msg::ExecuteMsg: unknown variant `x`, expected one of `transfer`";
    const { evm } = client({ "rpc:eth_call": rpcErr(3, `execution reverted: ${reason}`, errString(reason)) });
    const r = await runDryRun(req, evm);
    expect(r.outcome).toMatchObject({
      kind: "reverted",
      classification: "TARGET_EXECUTION_ERROR",
      confidence: "heuristic",
    });
    expect(r.outcome.kind).not.toBe("empty-return-ambiguous");
  });

  it("unsupported target VM string (verified live) maps to INVALID_TARGET_VM", () => {
    expect(
      classifyRevert(
        "cross-VM bridge call refused: unsupported target VM type 0, only 1 (CosmWasm) is reachable",
      ).classification,
    ).toBe("INVALID_TARGET_VM");
  });

  it("unknown revert text is reported verbatim as SIMULATION_REVERTED, never guessed", () => {
    expect(classifyRevert("some brand new failure")).toEqual({
      classification: "SIMULATION_REVERTED",
      confidence: "none",
    });
  });

  it("a well-formed ABI-encoded success is decoded as bytes", async () => {
    const out = encodeAbiParameters([{ type: "bytes" }], ["0x7b226f6b223a747275657d"]);
    const { evm } = client({ "rpc:eth_call": rpcOk(out) });
    const r = await runDryRun(req, evm);
    expect(r.outcome).toMatchObject({ kind: "success", resultUtf8: '{"ok":true}' });
  });

  it("transport failure is `unavailable`, not a negative verdict", async () => {
    const { evm } = client({ "rpc:eth_call": { throw: "timeout" } });
    expect((await runDryRun(req, evm)).outcome.kind).toBe("unavailable");
  });

  it("rejects malformed from address before any network call", async () => {
    const { f, evm } = client({ "rpc:eth_call": rpcOk("0x") });
    await expect(runDryRun({ ...req, from: "0x123" }, evm)).rejects.toThrow();
    expect(f.calls.length).toBe(0);
  });
});
