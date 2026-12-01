import { describe, expect, it } from "vitest";
import { EvidenceLog } from "../../../src/core/evidence.js";
import { requestJson, type HttpOptions } from "../../../src/core/http.js";
import { callKindFor } from "../../../src/adapters/evm.js";
import { TransportEvidence } from "../../../src/evidence/transport.js";
import { verifyId } from "../../../src/evidence/seal.js";

// Offline tests: an injected fetch, so every record must be class test_fixture.
const sink = () =>
  new TransportEvidence({ network: { label: "fixture" }, clientVersion: "test", transport: "fixture" });
const opts = (f: typeof fetch, s = sink()): HttpOptions => ({
  timeoutMs: 1000,
  maxRetries: 1,
  maxResponseBytes: 128,
  retryDelayMs: 0,
  fetchImpl: f,
  sink: s,
});
const respond = (status: number, body: string, headers: Record<string, string> = {}) =>
  (async () => new Response(body, { status, headers })) as unknown as typeof fetch;
const req = {
  sourceType: "rest" as const,
  baseUrl: "https://user:pw@x.invalid/?api_key=s3cret",
  route: "/r",
};

describe("transport evidence", () => {
  it("ok response: full raw bytes kept, verified at transport level, fixture class", async () => {
    const s = sink();
    const r = await requestJson(
      new EvidenceLog(),
      opts(respond(200, '{"a":1}', { "content-type": "application/json", "set-cookie": "x=y" }), s),
      req,
    );
    const rec = s.store.get(r.recordId!)!;
    expect(rec.class).toBe("test_fixture");
    expect(rec.verification.status).toBe("verified");
    expect(Buffer.from(s.rawBytes(rec.raw!.sha256)!).toString()).toBe('{"a":1}');
    expect(rec.source.endpoint).not.toMatch(/pw|s3cret/);
    expect(rec.source.endpoint).not.toMatch(/[^:]\/\/r$/);
    expect(verifyId(rec as never)).toBe(true);
  });
  it("malformed JSON → unavailable, failed check, status failed", async () => {
    const s = sink();
    const r = await requestJson(new EvidenceLog(), opts(respond(200, "<html>"), s), req);
    const rec = s.store.get(r.recordId!)!;
    expect(rec.availability).toBe("unavailable");
    expect(rec.error?.code).toBe("malformed_json");
    expect(rec.verification.status).toBe("failed");
  });
  it("too large → nothing stored, body_complete failed", async () => {
    const s = sink();
    const r = await requestJson(new EvidenceLog(), opts(respond(200, "x".repeat(200)), s), req);
    const rec = s.store.get(r.recordId!)!;
    expect(rec.raw).toBeUndefined();
    expect(rec.error?.code).toBe("too_large");
    expect(rec.verification.status).toBe("failed");
  });
  it("network failure: every attempt recorded, unverified, never verified", async () => {
    const s = sink();
    const f = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const r = await requestJson(new EvidenceLog(), opts(f, s), req);
    expect(r.kind).toBe("unavailable");
    const all = s.store.allRecords();
    expect(all).toHaveLength(2);
    expect(
      all.every((x) => x.verification.status === "unverified" && x.error?.code === "network_error"),
    ).toBe(true);
  });
  it("retried 503 is captured as its own record", async () => {
    const s = sink();
    let n = 0;
    const f = (async () =>
      new Response(n++ === 0 ? '{"e":1}' : '{"ok":1}', {
        status: n === 1 ? 503 : 200,
      })) as unknown as typeof fetch;
    await requestJson(new EvidenceLog(), opts(f, s), req);
    expect(s.store.allRecords().map((x) => x.availability)).toEqual(["unavailable", "ok"]);
  });
  it("404 → not_found; RPC -32601 → unsupported", async () => {
    const s = sink();
    const a = await requestJson(new EvidenceLog(), opts(respond(404, '{"code":5}'), s), req);
    expect(s.store.get(a.recordId!)!.availability).toBe("not_found");
    const b = await requestJson(
      new EvidenceLog(),
      opts(respond(200, '{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"nope"}}'), s),
      {
        sourceType: "evm-rpc",
        baseUrl: "https://x.invalid",
        route: "",
        method: "POST",
        jsonBody: { method: "debug_traceTransaction" },
      },
    );
    const rb = s.store.get(b.recordId!)!;
    expect(rb.availability).toBe("unsupported");
    expect(rb.error?.rpcCode).toBe(-32601);
    expect(rb.verification.status).toBe("failed");
  });
  it("RPC error with HTTP 200 is never verified", async () => {
    const s = sink();
    const r = await requestJson(
      new EvidenceLog(),
      opts(respond(200, '{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"x"}}'), s),
      {
        sourceType: "evm-rpc",
        baseUrl: "https://x.invalid",
        route: "",
        method: "POST",
        jsonBody: { method: "eth_call" },
      },
    );
    const rec = s.store.get(r.recordId!)!;
    expect(rec.class).toBe("test_fixture");
    expect(rec.verification.status).toBe("failed");
  });
  it("injected fetch cannot produce network-class evidence", async () => {
    const net = new TransportEvidence({ network: { label: "n" }, clientVersion: "t", transport: "network" });
    await expect(requestJson(new EvidenceLog(), opts(respond(200, "{}"), net), req)).rejects.toThrow(
      /fixture/,
    );
  });
  it("call kinds: re-execution is simulation, receipts are committed", () => {
    expect(callKindFor("eth_call")).toBe("simulation");
    expect(callKindFor("debug_traceTransaction")).toBe("simulation");
    expect(callKindFor("eth_getTransactionReceipt")).toBe("committed");
    expect(callKindFor("eth_blockNumber")).toBe("head");
  });
  it("legacy EvidenceLog output unchanged when a sink is attached", async () => {
    const a = new EvidenceLog(),
      b = new EvidenceLog();
    const now = () => new Date("2026-01-01T00:00:00Z");
    await requestJson(a, (({ sink: _s, ...o }) => ({ ...o, now }))(opts(respond(200, '{"a":1}'))), req);
    await requestJson(b, { ...opts(respond(200, '{"a":1}')), now }, req);
    expect(a.all()).toEqual(b.all());
  });
});
