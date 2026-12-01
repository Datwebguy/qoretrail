import { describe, expect, it } from "vitest";
import { InputError, QoretrailError, exitCodeForError } from "../../src/core/errors.js";
import { redact, redactUrl } from "../../src/core/redact.js";
import { assertHttpUrl, assertPublicHttpUrl } from "../../src/core/url.js";
import { resolveNetwork } from "../../src/domain/networks.js";

describe("redaction", () => {
  it("redacts authorization headers, labelled secrets and URL credentials", () => {
    expect(redact("Authorization: Bearer abcdef123456789")).not.toMatch(/abcdef123456789/);
    expect(redact("api_key=SUPERSECRET99")).toMatch(/\[REDACTED\]/);
    const u = redactUrl("https://user:pw@example.com/path?token=abc123&x=1");
    expect(u).not.toMatch(/user:pw|abc123/);
    expect(u).toMatch(/x=1/);
  });
  it("flags a 12-word phrase", () => {
    expect(redact("alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima")).toMatch(
      /POSSIBLE-MNEMONIC/,
    );
  });
});

describe("endpoint validation", () => {
  it("rejects non-http(s) schemes", () => {
    expect(() => assertHttpUrl("file:///etc/passwd", "--rest")).toThrow(InputError);
    expect(() => assertHttpUrl("ftp://example.com", "--rest")).toThrow(InputError);
    expect(assertHttpUrl("https://api.qore.host/", "--rest")).toBe("https://api.qore.host");
  });
  it("hosted mode refuses loopback, private, link-local and metadata destinations", () => {
    for (const bad of [
      "http://localhost:1317",
      "http://127.0.0.1",
      "http://10.0.0.5",
      "http://192.168.1.1",
      "http://169.254.169.254",
      "http://[::1]",
    ])
      expect(() => assertPublicHttpUrl(bad, "--rest")).toThrow(InputError);
    expect(assertPublicHttpUrl("https://api.qore.host", "--rest")).toBe("https://api.qore.host");
  });
});

describe("resolveNetwork", () => {
  it("resolves the presets and labels custom endpoints", () => {
    expect(resolveNetwork("testnet").cosmosChainId).toBe("qorechain-diana");
    expect(resolveNetwork("mainnet").cosmosChainId).toBe("qorechain-vladi");
    const c = resolveNetwork("testnet", { rest: "https://custom.example" });
    expect(c.alias).toBe("custom");
    expect(c.label).toMatch(/custom endpoints/);
  });
  it("rejects an unknown alias and, in hosted mode, a private endpoint", () => {
    expect(() => resolveNetwork("devnet")).toThrow(InputError);
    expect(() => resolveNetwork("testnet", { rest: "http://127.0.0.1", hosted: true })).toThrow(InputError);
  });
});

describe("exit codes", () => {
  it("input errors exit 2; everything else exits 4", () => {
    expect(exitCodeForError(new InputError("x")).code).toBe(2);
    expect(exitCodeForError(new QoretrailError("NETWORK_UNAVAILABLE", "x")).code).toBe(4);
    expect(exitCodeForError(new Error("boom")).code).toBe(4);
  });
});
