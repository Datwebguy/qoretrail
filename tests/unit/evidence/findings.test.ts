import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EvidenceLog } from "../../../src/core/evidence.js";
import { requestJson, type HttpOptions } from "../../../src/core/http.js";
import { sealFinding } from "../../../src/evidence/findings.js";
import { TransportEvidence } from "../../../src/evidence/transport.js";
import { listRuns, verifyRun } from "../../../src/evidence/run-dir.js";
import { runCli } from "../../../src/cli/program.js";

const sink = () =>
  new TransportEvidence({ network: { label: "fixture" }, clientVersion: "t", transport: "fixture" });
const respond = (status: number, body: string) =>
  (async () => new Response(body, { status })) as unknown as typeof fetch;
const http = (f: typeof fetch, s: TransportEvidence): HttpOptions => ({
  timeoutMs: 1000,
  maxRetries: 0,
  maxResponseBytes: 10_000,
  retryDelayMs: 0,
  fetchImpl: f,
  sink: s,
});
const req = { sourceType: "rest" as const, baseUrl: "https://x.invalid", route: "/r" };
const finding = (status: "pass" | "fail" | "unknown", ids: string[]) => ({
  code: "X",
  status,
  severity: "info" as const,
  required: true,
  title: "t",
  detail: "d",
  evidenceIds: ids,
});

describe("finding records", () => {
  it("pass backed by a verified observation → verified, premises linked", async () => {
    const s = sink(),
      log = new EvidenceLog();
    const r = await requestJson(log, http(respond(200, "{}"), s), req);
    const rec = sealFinding(s, finding("pass", [r.evidenceId]), "2026-01-01T00:00:00Z");
    expect(rec.verification.status).toBe("verified");
    expect(rec.derivation?.premises).toEqual([r.recordId]);
    expect(rec.class).toBe("test_fixture");
  });
  it("a fail backed by verified observations is a verified negative", async () => {
    const s = sink(),
      log = new EvidenceLog();
    const r = await requestJson(log, http(respond(200, "{}"), s), req);
    expect(sealFinding(s, finding("fail", [r.evidenceId]), "t").verification.status).toBe("verified");
  });
  it("finding over a failed observation → inconclusive, never verified", async () => {
    const s = sink(),
      log = new EvidenceLog();
    const r = await requestJson(log, http(respond(503, "{}"), s), req);
    const rec = sealFinding(s, finding("unknown", [r.evidenceId]), "t");
    expect(rec.verification.status).toBe("inconclusive");
  });
  it("finding with no observation → class unknown/fixture, unverified", () => {
    const s = sink();
    const rec = sealFinding(s, finding("pass", []), "t");
    expect(rec.verification.status).toBe("unverified");
    expect(rec.derivation).toBeUndefined();
  });
  it("two logs with the same E-ids resolve separately", async () => {
    const s = sink(),
      a = new EvidenceLog(),
      b = new EvidenceLog();
    const ra = await requestJson(a, http(respond(200, "{}"), s), req);
    const rb = await requestJson(b, http(respond(200, '{"b":1}'), s), req);
    expect(ra.evidenceId).toBe(rb.evidenceId);
    expect(s.recordFor("E1", a)).toBe(ra.recordId);
    expect(s.recordFor("E1", b)).toBe(rb.recordId);
  });
});

describe("--evidence-dir", () => {
  it("writes a complete, verifiable run", async () => {
    const root = mkdtempSync(join(tmpdir(), "qt-run-"));
    try {
      const f = (async (url: string, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (body?.method === "eth_chainId") return new Response('{"jsonrpc":"2.0","id":1,"result":"0x2648"}');
        if (body?.method === "eth_blockNumber")
          return new Response('{"jsonrpc":"2.0","id":1,"result":"0x10"}');
        if (String(url).endsWith("/blocks/latest"))
          return new Response('{"block":{"header":{"chain_id":"qorechain-diana","height":"16"}}}');
        return new Response('{"code":5}', { status: 404 });
      }) as unknown as typeof fetch;
      let err = "";
      await runCli(["node", "qoretrail", "--evidence-dir", root, "status"], {
        out: () => {},
        err: (s) => (err += s),
        fetchImpl: f,
        now: () => new Date("2026-12-01T00:00:00Z"),
      });
      const runs = listRuns(root);
      expect(runs).toHaveLength(1);
      expect(runs[0]!.complete).toBe(true);
      expect(verifyRun(root, runs[0]!.runId)).toEqual({ ok: true, problems: [] });
      const recs = readFileSync(join(root, "runs", runs[0]!.runId, "records.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      expect(recs.every((r) => r.class === "test_fixture")).toBe(true);
      expect(recs.some((r) => r.subject === "finding:NETWORK_IDENTITY")).toBe(true);
      expect(err).toMatch(/evidence run written/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
