import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EvidenceStore,
  ProfileRegistry,
  RunWriter,
  canonicalize,
  contentId,
  deleteRun,
  derivedClass,
  determineStatus,
  listRuns,
  satisfies,
  sealLink,
  sealRecord,
  verifyId,
  verifyRun,
  type RecordDraft,
} from "../../../src/evidence/index.js";

// Test-only drafts. Class test_fixture or explicit per test; nothing here is a network result.
const draft = (over: Partial<RecordDraft> = {}): RecordDraft => ({
  subject: "test.subject",
  createdAt: "2026-01-01T00:00:00Z",
  network: { label: "fixture" },
  source: { kind: "fixture", endpoint: "fixture://x", method: "GET", clientVersion: "test" },
  observedAt: "2026-01-01T00:00:00Z",
  availability: "ok",
  valueSchema: "test/v1",
  value: { n: 1 },
  freshness: { policy: "none" },
  redaction: { applied: false, rules: [] },
  ...over,
});
const P = { name: "p", checks: ["a"] };
const pass = [{ name: "a", passed: true, detail: "ok" }];

describe("canonicalize (RFC 8785)", () => {
  it("sorts keys, no whitespace, ES number form", () => {
    expect(canonicalize({ b: 1, a: [true, null, "x"], c: 1e21, d: 0.1 })).toBe(
      '{"a":[true,null,"x"],"b":1,"c":1e+21,"d":0.1}',
    );
  });
  it("RFC 8785 §3.2.3 key ordering by UTF-16 units", () => {
    expect(canonicalize({ "€": 1, "\r": 2, "😀": 3, "1": 4 })).toBe('{"\\r":2,"1":4,"€":1,"😀":3}');
  });
  it("rejects undefined, bigint, NaN, class instances", () => {
    expect(() => canonicalize({ a: undefined })).toThrow();
    expect(() => canonicalize(1n)).toThrow();
    expect(() => canonicalize(NaN)).toThrow();
    expect(() => canonicalize(new Date())).toThrow();
  });
  it("contentId ignores id and is order-independent", () => {
    expect(contentId("ev_", { a: 1, b: 2, id: "x" })).toBe(contentId("ev_", { b: 2, a: 1 }));
  });
});

describe("class precedence", () => {
  it("lowest premise wins; test_fixture absorbs", () => {
    expect(derivedClass(["historical_observation", "live_observation"])).toBe("live_observation");
    expect(derivedClass(["historical_observation", "simulation"])).toBe("simulation");
    expect(derivedClass(["historical_observation", "test_fixture", "unknown"])).toBe("test_fixture");
    expect(() => derivedClass([])).toThrow();
  });
});

describe("status determination", () => {
  it("verified only with ≥1 applicable check, all passed", () => {
    expect(determineStatus({ profile: P, checks: pass, availability: "ok" })).toBe("verified");
  });
  it("empty check list or no profile → unverified", () => {
    expect(determineStatus({ profile: P, checks: [], availability: "ok" })).toBe("unverified");
    expect(determineStatus({ profile: undefined, checks: pass, availability: "ok" })).toBe("unverified");
  });
  it("zero-check profile is rejected at registration", () => {
    expect(() => new ProfileRegistry().register("s", { name: "z", checks: [] })).toThrow(/at least one/);
  });
  it("not executed → unverified; failed → failed; conflict / bad premise → inconclusive", () => {
    expect(
      determineStatus({ profile: P, checks: [{ name: "a", passed: null, detail: "" }], availability: "ok" }),
    ).toBe("unverified");
    expect(
      determineStatus({ profile: P, checks: [{ name: "a", passed: false, detail: "" }], availability: "ok" }),
    ).toBe("failed");
    expect(determineStatus({ profile: P, checks: pass, availability: "ok", conflicting: true })).toBe(
      "inconclusive",
    );
    expect(determineStatus({ profile: P, checks: pass, availability: "ok", premisesVerified: false })).toBe(
      "inconclusive",
    );
    expect(determineStatus({ profile: P, checks: pass, availability: "unavailable" })).toBe("unverified");
  });
  it("extra non-applicable passed checks do not make a profile verified", () => {
    expect(
      determineStatus({ profile: { name: "q", checks: ["a", "b"] }, checks: pass, availability: "ok" }),
    ).toBe("unverified");
  });
});

describe("sealing", () => {
  it("is immutable and id recomputes", () => {
    const r = sealRecord({ draft: draft(), class: "test_fixture", profile: P, method: "m", checks: pass });
    expect(r.id).toMatch(/^ev_[0-9a-f]{64}$/);
    expect(Object.isFrozen(r) && Object.isFrozen(r.value as object)).toBe(true);
    expect(verifyId(r as never)).toBe(true);
    expect(verifyId({ ...(r as object), subject: "tampered" } as never)).toBe(false);
  });
  it("primary records need an explicit class; derived records take premise precedence", () => {
    expect(() => sealRecord({ draft: draft(), profile: P, method: "m", checks: pass })).toThrow();
    const d = sealRecord({
      draft: draft({ derivation: { rule: "r", premises: ["ev_x"], ruleSources: [] } }),
      premiseClasses: ["historical_observation", "simulation"],
      profile: P,
      method: "m",
      checks: pass,
    });
    expect(d.class).toBe("simulation");
  });
  it("inference records are class inference (unless fixture/unknown premise)", () => {
    const i = sealRecord({
      draft: draft({ inference: { rule: "RB-1", premises: ["ev_x"], statement: "s" } }),
      premiseClasses: ["historical_observation"],
      profile: P,
      method: "m",
      checks: pass,
    });
    expect(i.class).toBe("inference");
  });
  it("unknown fields are rejected", () => {
    expect(() =>
      sealRecord({
        draft: { ...draft(), bogus: 1 } as never,
        class: "test_fixture",
        profile: P,
        method: "m",
        checks: pass,
      }),
    ).toThrow();
  });
});

describe("store", () => {
  const mk = (
    n: number,
    over: Partial<RecordDraft> = {},
    cls: "historical_observation" | "simulation" = "historical_observation",
  ) =>
    sealRecord({
      draft: draft({ value: { n }, ...over }),
      class: cls,
      profile: P,
      method: "m",
      checks: pass,
    });

  it("supersede needs a reason, a known target, and only once", () => {
    const s = new EvidenceStore();
    const a = s.addRecord(mk(1));
    expect(() => s.addRecord(mk(2, { lifecycle: { supersedes: a.id } }))).toThrow(/correctionReason/);
    const b = s.addRecord(mk(2, { lifecycle: { supersedes: a.id, correctionReason: "fix" } }));
    expect(s.current(a.id)?.id).toBe(b.id);
    expect(() => s.addRecord(mk(3, { lifecycle: { supersedes: a.id, correctionReason: "again" } }))).toThrow(
      /already superseded/,
    );
    expect(satisfies(s, a.id, "historical_observation").ok).toBe(false);
    expect(satisfies(s, b.id, "historical_observation").ok).toBe(true);
  });
  it("conflicts block satisfaction in both directions", () => {
    const s = new EvidenceStore();
    const a = s.addRecord(mk(1));
    const b = s.addRecord(mk(2, { lifecycle: { conflictsWith: [a.id] } }));
    expect(satisfies(s, a.id, "historical_observation").reason).toMatch(/conflict/);
    expect(satisfies(s, b.id, "historical_observation").reason).toMatch(/conflict/);
  });
  it("simulation cannot satisfy a historical requirement", () => {
    const s = new EvidenceStore();
    const sim = s.addRecord(mk(1, {}, "simulation"));
    expect(satisfies(s, sim.id, "historical_observation")).toEqual({
      ok: false,
      reason: "class simulation is below required historical_observation",
    });
    expect(satisfies(s, sim.id, "simulation").ok).toBe(true);
  });
  it("rejects unknown premises, tampered records, and links with failed checks", () => {
    const s = new EvidenceStore();
    const d = sealRecord({
      draft: draft({ derivation: { rule: "r", premises: ["ev_missing"], ruleSources: [] } }),
      premiseClasses: ["historical_observation"],
      profile: P,
      method: "m",
      checks: pass,
    });
    expect(() => s.addRecord(d)).toThrow(/unknown premise/);
    const a = s.addRecord(mk(1));
    const b = s.addRecord(mk(2));
    expect(() => s.addRecord({ ...a, subject: "x" })).toThrow(/id does not match/);
    const bad = sealLink({
      relation: "evm_tx_is_cosmos_tx",
      from: { recordId: a.id, ref: "" },
      to: { recordId: b.id, ref: "" },
      basis: "exact_identifier_match",
      checks: [{ name: "c", passed: false, detail: "" }],
    });
    expect(() => s.addLink(bad)).toThrow();
    const good = sealLink({
      relation: "evm_tx_is_cosmos_tx",
      from: { recordId: a.id, ref: "" },
      to: { recordId: b.id, ref: "" },
      basis: "exact_identifier_match",
      checks: [{ name: "c", passed: true, detail: "" }],
    });
    expect(s.addLink(good).id).toMatch(/^ln_/);
  });
  it("unverified record does not satisfy", () => {
    const s = new EvidenceStore();
    const r = s.addRecord(
      sealRecord({ draft: draft(), class: "historical_observation", profile: P, method: "m", checks: [] }),
    );
    expect(satisfies(s, r.id, "simulation").reason).toBe("status is unverified");
  });
});

describe("run directory", () => {
  const roots: string[] = [];
  const root = () => {
    const r = mkdtempSync(join(tmpdir(), "qt-ev-"));
    roots.push(r);
    return r;
  };
  afterEach(() => {
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  });

  const withBlob = (w: RunWriter, body: string) => {
    const raw = w.putBlob(Buffer.from(body), { "content-type": "application/json" });
    return sealRecord({
      draft: draft({ raw: { ...raw, truncated: false } }),
      class: "test_fixture",
      profile: P,
      method: "m",
      checks: pass,
    });
  };

  it("complete run verifies; tampering is detected", () => {
    const r = root();
    const w = new RunWriter(r, "run1", { tool: "test" });
    const rec = withBlob(w, '{"x":1}');
    w.appendRecord(rec);
    w.close({ records: 1 });
    expect(verifyRun(r, "run1")).toEqual({ ok: true, problems: [] });
    expect(listRuns(r)).toEqual([{ runId: "run1", complete: true }]);
    writeFileSync(join(r, "runs/run1", rec.raw!.blobRef), "tampered");
    const v = verifyRun(r, "run1");
    expect(v.ok).toBe(false);
    expect(v.problems.join()).toMatch(/blob|hash mismatch/);
  });
  it("blob must be written before the record that cites it", () => {
    const r = root();
    const w1 = new RunWriter(r, "a", {});
    const rec = withBlob(w1, "body");
    const w2 = new RunWriter(r, "b", {});
    expect(() => w2.appendRecord(rec)).toThrow(/not written first/);
  });
  it("run without run-end.json is flagged incomplete", () => {
    const r = root();
    new RunWriter(r, "open", {});
    expect(listRuns(r)[0]?.complete).toBe(false);
    expect(verifyRun(r, "open").problems).toContain("incomplete: run-end.json missing");
  });
  it("size bound is enforced", () => {
    const r = root();
    const w = new RunWriter(r, "small", {}, 200);
    expect(() => w.putBlob(Buffer.alloc(500))).toThrow(/size bound/);
  });
  it("rejects unsafe run ids and closed writes", () => {
    const r = root();
    expect(() => new RunWriter(r, "../x", {})).toThrow(/invalid run id/);
    const w = new RunWriter(r, "c", {});
    w.close({});
    expect(() => w.putBlob(Buffer.from("x"))).toThrow(/closed/);
  });
  it("delete removes the run and logs it", () => {
    const r = root();
    new RunWriter(r, "gone", {}).close({});
    deleteRun(r, "gone", "test", "2026-01-01T00:00:00Z");
    expect(existsSync(join(r, "runs/gone"))).toBe(false);
    const log = JSON.parse(readFileSync(join(r, "deletions.jsonl"), "utf8"));
    expect(log).toMatchObject({ runId: "gone", reason: "test" });
    expect(log.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
