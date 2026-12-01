import { describe, expect, it } from "vitest";
import { verifyId } from "../../../src/evidence/seal.js";
import {
  TransportEvidence,
  type TransportObservation,
  type TransportOutcome,
} from "../../../src/evidence/transport.js";

// Offline tests of the transport sink: every outcome is hand-built test data, so classes follow the sink's transport.
const mk = (transport: "network" | "fixture" = "fixture", keepRaw?: boolean) =>
  new TransportEvidence({
    network: { label: "t" },
    clientVersion: "t",
    transport,
    ...(keepRaw === undefined ? {} : { keepRaw }),
  });
const obs = (outcome: TransportOutcome, over: Partial<TransportObservation> = {}): TransportObservation => ({
  sourceKind: "rest",
  baseUrl: "https://user:pw@x.invalid/?api_key=s3cret",
  route: "/r",
  httpMethod: "GET",
  operation: "/r",
  callKind: "head",
  attempt: 1,
  willRetry: false,
  observedAt: "2026-01-01T00:00:00Z",
  outcome,
  ...over,
});
const ok = (body: string, status = 200, headers: Record<string, string> = {}): TransportOutcome => ({
  kind: "response",
  status,
  body: Buffer.from(body),
  headers,
});

describe("transport sink", () => {
  it("a complete JSON 200 is verified, keeps the raw bytes, and its id recomputes", () => {
    const s = mk();
    const r = s.observe(obs(ok('{"a":1}', 200, { "content-type": "application/json", "set-cookie": "x=y" })));
    expect(r.verification.status).toBe("verified");
    expect(Buffer.from(s.rawBytes(r.raw!.sha256)!).toString()).toBe('{"a":1}');
    expect(verifyId(r as never)).toBe(true);
  });
  it("credentials and secret query parameters never reach the record", () => {
    const r = mk().observe(obs(ok("{}")));
    expect(JSON.stringify(r)).not.toMatch(/pw@|s3cret/);
    expect(r.source.endpoint).not.toMatch(/[^:]\/\/r$/);
  });
  it("class follows the call kind and the transport; a fixture sink is always test data", () => {
    expect(mk("network").observe(obs(ok("{}"))).class).toBe("live_observation");
    expect(mk("network").observe(obs(ok("{}"), { callKind: "committed" })).class).toBe(
      "historical_observation",
    );
    expect(mk("fixture").observe(obs(ok("{}"), { callKind: "committed" })).class).toBe("test_fixture");
  });
  it("malformed JSON, empty bodies and HTTP errors are never verified", () => {
    const s = mk();
    expect(s.observe(obs(ok("<html>"))).error?.code).toBe("malformed_json");
    expect(s.observe(obs(ok(""))).error?.code).toBe("empty_body");
    const nf = s.observe(obs(ok('{"code":5}', 404)));
    expect(nf.availability).toBe("not_found");
    expect(nf.verification.status).toBe("failed");
  });
  it("an oversized body stores nothing and records why", () => {
    const r = mk().observe(obs({ kind: "too_large", status: 200, limitBytes: 10 }));
    expect(r.raw).toBeUndefined();
    expect(r.error?.code).toBe("too_large");
    expect(r.verification.status).toBe("failed");
  });
  it("timeouts and network errors are unverified, never a negative result", () => {
    const s = mk();
    for (const kind of ["timeout", "network_error"] as const) {
      const r = s.observe(obs({ kind, message: "boom" }));
      expect(r.verification.status).toBe("unverified");
      expect(r.error?.code).toBe(kind);
    }
  });
  it("privacy mode keeps only the hash and size", () => {
    const s = mk("fixture", false);
    const r = s.observe(obs(ok('{"a":1}')));
    expect(r.raw?.blobRef).toBe("not-kept");
    expect(s.rawBytes(r.raw!.sha256)).toBeUndefined();
  });
  it("only allow-listed response headers are kept", () => {
    const s = mk();
    const r = s.observe(obs(ok("{}", 200, { server: "cloudflare", "set-cookie": "a=b", "x-secret": "z" })));
    expect(r.source.serverHints).toEqual({ server: "cloudflare" });
  });
});
