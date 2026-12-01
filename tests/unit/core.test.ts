import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EvidenceLog } from "../../src/core/evidence.js";
import { assertHttpUrl, assertPublicHttpUrl, requestJson } from "../../src/core/http.js";
import { redact, redactUrl } from "../../src/core/redact.js";
import { resolveNetwork } from "../../src/domain/networks.js";
import { exitCodeFor, exitCodeForError, reportJsonSchema } from "../../src/domain/report.js";
import { QoretrailError, InputError } from "../../src/core/errors.js";
import type { Finding } from "../../src/domain/findings.js";

const opts = (fetchImpl: typeof fetch, over = {}) => ({
  timeoutMs: 200,
  maxRetries: 2,
  maxResponseBytes: 1000,
  fetchImpl,
  retryDelayMs: 0,
  ...over,
});
const req = { sourceType: "rest" as const, baseUrl: "https://x.example", route: "/r" };
const f = (status: "pass" | "fail" | "warning" | "unknown" | "unsupported", required = true): Finding => ({
  code: "C",
  status,
  severity: "low",
  title: "t",
  detail: "d",
  required,
  evidenceIds: [],
});

describe("HTTP layer bounds (S-006/S-007)", () => {
  it("retries 429/503 a bounded number of times, then returns the http error", async () => {
    let n = 0;
    const impl = (async () => {
      n++;
      return new Response("{}", { status: 429 });
    }) as typeof fetch;
    const r = await requestJson(new EvidenceLog(), opts(impl), req);
    expect(r.kind).toBe("http-error");
    expect(n).toBe(3); // 1 + maxRetries(2), never unbounded
  });

  it("recovers when a retry succeeds", async () => {
    let n = 0;
    const impl = (async () =>
      ++n < 2
        ? new Response("{}", { status: 503 })
        : new Response('{"ok":1}', { status: 200 })) as typeof fetch;
    const r = await requestJson(new EvidenceLog(), opts(impl), req);
    expect(r.kind).toBe("ok");
  });

  it("does not retry 404 or 501 (REST 404/501 handled separately)", async () => {
    for (const status of [404, 501]) {
      let n = 0;
      const impl = (async () => {
        n++;
        return new Response("{}", { status });
      }) as typeof fetch;
      const r = await requestJson(new EvidenceLog(), opts(impl), req);
      expect(r).toMatchObject({ kind: "http-error", status });
      expect(n).toBe(1);
    }
  });

  it("oversized responses are cut off (bounded size)", async () => {
    const impl = (async () => new Response("x".repeat(5000))) as typeof fetch;
    const ev = new EvidenceLog();
    const r = await requestJson(ev, opts(impl), req);
    expect(r).toMatchObject({ kind: "unavailable", reason: "too-large" });
    expect(ev.all()[0]?.outcome).toBe("too-large");
  });

  it("timeouts and network errors are 'unavailable', recorded as evidence, not negatives", async () => {
    const impl = (async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    }) as typeof fetch;
    const ev = new EvidenceLog();
    const r = await requestJson(ev, opts(impl, { maxRetries: 1 }), req);
    expect(r).toMatchObject({ kind: "unavailable", reason: "timeout" });
    expect(ev.all()).toHaveLength(1);
  });

  it("malformed JSON is classified, with a digest and a bounded excerpt", async () => {
    const impl = (async () => new Response("<html>nope</html>", { status: 200 })) as typeof fetch;
    const ev = new EvidenceLog();
    const r = await requestJson(ev, opts(impl), req);
    expect(r).toMatchObject({ kind: "unavailable", reason: "bad-json" });
    expect(ev.all()[0]?.responseDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("redirects are not followed (no redirect to private destinations)", async () => {
    let seen: string | undefined;
    const impl = (async (_u: string | URL | Request, init?: RequestInit) => {
      seen = init?.redirect;
      return new Response("{}");
    }) as typeof fetch;
    await requestJson(new EvidenceLog(), opts(impl), req);
    expect(seen).toBe("error");
  });
});

describe("redaction (S-001..S-003)", () => {
  it("redacts labelled secrets, key=value pairs and URL credentials", () => {
    expect(redact('private_key: "0xabc123"')).toContain("[REDACTED]");
    expect(redact("MNEMONIC=word word")).toContain("[REDACTED]");
    expect(redact("Authorization: Bearer abc.def")).not.toContain("abc.def");
    expect(redact("https://user:pw@host.example/x")).not.toContain("pw@");
    expect(redactUrl("https://host.example/p?apikey=SECRET&x=1")).not.toContain("SECRET");
  });

  it("redacts a 12-word phrase", () => {
    const phrase = "legal winner thank year wave sausage worth useful legal winner thank yellow";
    expect(redact(`here it is: ${phrase}`)).not.toContain("sausage");
  });

  it("the CLI/config surface accepts no key, mnemonic or secret options", () => {
    const src = readFileSync("src/cli/program.ts", "utf8");
    expect(src).not.toMatch(/--(private-?key|mnemonic|seed|secret|password|signer)/i);
    expect(readFileSync(".env.example", "utf8")).not.toMatch(
      /^[A-Z_]*(PRIVATE_KEY|MNEMONIC|SEED|SECRET)[A-Z_]*=/m,
    );
  });

  it("redacts evidence URLs before storing them", async () => {
    const ev = new EvidenceLog();
    const impl = (async () => new Response("{}")) as typeof fetch;
    await requestJson(ev, opts(impl), { ...req, baseUrl: "https://u:p@x.example?token=ABC" });
    expect(JSON.stringify(ev.all())).not.toMatch(/ABC|u:p@/);
  });
});

describe("endpoint validation (S-005)", () => {
  it("rejects non-http(s) schemes", () => {
    expect(() => assertHttpUrl("file:///etc/passwd", "u")).toThrow();
    expect(() => assertHttpUrl("javascript:alert(1)", "u")).toThrow();
    expect(() => assertHttpUrl("not a url", "u")).toThrow();
  });
  it.each([
    "http://localhost:1317",
    "http://127.0.0.1",
    "http://10.1.2.3",
    "http://192.168.0.5",
    "http://172.20.0.1",
    "http://169.254.169.254/latest",
    "http://[::1]/",
    "http://metadata.google.internal",
    "http://foo.internal",
  ])("hosted mode blocks %s", (u) => {
    expect(() => assertPublicHttpUrl(u, "u")).toThrow(/hosted mode/);
  });
  it("hosted mode allows public https endpoints", () => {
    expect(assertPublicHttpUrl("https://api-testnet.qore.host", "u")).toBe("https://api-testnet.qore.host");
  });
  it("resolveNetwork: presets, second node, custom overrides labelled custom, bad alias rejected", () => {
    expect(resolveNetwork("testnet").evmChainId).toBe(9800);
    expect(resolveNetwork("mainnet").cosmosChainId).toBe("qorechain-vladi");
    expect(resolveNetwork("testnet", { useSecondNode: true }).evmRpc).toBe("https://evm-testnet-2.qore.host");
    expect(() => resolveNetwork("mainnet", { useSecondNode: true })).toThrow(InputError);
    expect(resolveNetwork("testnet", { rest: "https://example.org" }).alias).toBe("custom");
    expect(() => resolveNetwork("devnet")).toThrow(InputError);
    expect(() => resolveNetwork("testnet", { hosted: true, rest: "http://127.0.0.1:1317" })).toThrow(
      /hosted mode/,
    );
  });
});

describe("exit codes and precedence (docs/CLI_SPEC.md)", () => {
  it("0 pass, 0 warnings (non-strict), 1 strict warnings, 1 failure, 3 unknown", () => {
    expect(exitCodeFor("READY", [f("pass")]).code).toBe(0);
    expect(exitCodeFor("WARNING", [f("pass"), f("warning", false)]).code).toBe(0);
    expect(exitCodeFor("WARNING", [f("warning", false)], { strict: true })).toEqual({
      code: 1,
      reason: "strict-warnings",
    });
    expect(exitCodeFor("BLOCKED", [f("fail")]).code).toBe(1);
    expect(exitCodeFor("NOT_SUPPORTED", [f("unsupported")]).code).toBe(1);
    expect(exitCodeFor("UNKNOWN", [f("unknown")]).code).toBe(3);
  });
  it("a definitive failure outranks an indeterminate result", () => {
    expect(exitCodeFor("BLOCKED", [f("fail"), f("unknown")]).code).toBe(1);
  });
  it("optional (non-required) unknowns never fail CI", () => {
    expect(exitCodeFor("WARNING", [f("pass"), f("unknown", false)]).code).toBe(0);
  });
  it("errors map to 2 (input) or 4 (internal)", () => {
    expect(exitCodeForError(new InputError("x")).code).toBe(2);
    expect(exitCodeForError(new QoretrailError("INVALID_PAYLOAD", "x")).code).toBe(2);
    expect(exitCodeForError(new Error("boom")).code).toBe(4);
    expect(exitCodeForError(new QoretrailError("INTERNAL", "x")).code).toBe(4);
  });
});

describe("packaging", () => {
  it("ships what the offline Test Lab needs at runtime (fixtures) plus the published schema", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
      files: string[];
      bin: Record<string, string>;
    };
    expect(pkg.files).toEqual(expect.arrayContaining(["dist", "fixtures", "docs", "LICENSE"]));
    expect(pkg.bin["qoretrail"]).toBe("./dist/cli/main.js");
  });
});

describe("published JSON schema", () => {
  it("docs/report.schema.v1.json is up to date with the zod schema (run `npm run schema`)", () => {
    const onDisk = JSON.parse(readFileSync("docs/report.schema.v1.json", "utf8"));
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(reportJsonSchema())));
  });
});
