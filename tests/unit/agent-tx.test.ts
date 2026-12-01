import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sealPayment } from "../../src/agent/payments.js";
import { assertTestnet, loadKeys, toUqor, type PaymentResult } from "../../src/agent/tx.js";
import { decodeMsgResponses } from "../../src/core/protobuf.js";
import { sealRecord } from "../../src/evidence/seal.js";
import { TransportEvidence } from "../../src/evidence/transport.js";

// `data` fields recorded from two real Diana testnet transactions on 2026-12-01 (test data here):
// a payment the chain accepted, and one it refused for exceeding the per-payment limit.
const PAID =
  "123C0A362F716F7265636861696E2E61627374726163746163636F756E742E76312E4D736745786563757465436F736D6F73526573706F6E736512020801";
const REFUSED =
  "12380A362F716F7265636861696E2E61627374726163746163636F756E742E76312E4D736745786563757465436F736D6F73526573706F6E7365";
const URL_COSMOS = "/qorechain.abstractaccount.v1.MsgExecuteCosmosResponse";

describe("decodeMsgResponses", () => {
  it("reads the type and value of an accepted payment", () => {
    const [r] = decodeMsgResponses(PAID);
    expect(r?.typeUrl).toBe(URL_COSMOS);
    expect([...r!.value]).toEqual([0x08, 0x01]); // success = true
  });
  it("an empty value is the all-defaults message (success = false)", () => {
    const [r] = decodeMsgResponses(REFUSED);
    expect(r?.typeUrl).toBe(URL_COSMOS);
    expect(r?.value.length).toBe(0);
  });
  it("empty data is no responses; malformed data throws", () => {
    expect(decodeMsgResponses(undefined)).toEqual([]);
    expect(decodeMsgResponses("")).toEqual([]);
    expect(() => decodeMsgResponses("zz")).toThrow();
    expect(() => decodeMsgResponses(PAID.slice(0, 40))).toThrow();
  });
});

describe("toUqor and the testnet guard", () => {
  it("converts QOR exactly and refuses bad input", () => {
    expect(toUqor("0.5")).toBe(500_000n);
    expect(toUqor("3")).toBe(3_000_000n);
    expect(toUqor("0.000001")).toBe(1n);
    expect(() => toUqor("1.0000001")).toThrow();
    expect(() => toUqor("-1")).toThrow();
  });
  it("refuses to sign for any chain except the testnet", () => {
    expect(() => assertTestnet({ rest: "r", rpc: "p", chainId: "qorechain-vladi" })).toThrow(/testnet-only/);
    expect(() => assertTestnet({ rest: "r", rpc: "p", chainId: "qorechain-diana" })).not.toThrow();
  });
});

describe("loadKeys", () => {
  let dir = "";
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
  const write = (mode: number, body: string) => {
    dir = mkdtempSync(join(tmpdir(), "qt-keys-"));
    const f = join(dir, "keys.env");
    writeFileSync(f, body);
    chmodSync(f, mode);
    return f;
  };
  const body = [
    'OWNER_MNEMONIC="a b c"',
    'GAS_MNEMONIC="d e f"',
    `AGENT_ED25519_KEY=${"ab".repeat(32)}`,
    "",
  ].join("\n");
  it("refuses a file other users can read", () => {
    expect(() => loadKeys(write(0o644, body))).toThrow(/readable only by you/);
  });
  it("reads a private file and never puts a secret in an error", () => {
    expect(loadKeys(write(0o600, body)).ownerMnemonic).toBe("a b c");
    try {
      loadKeys(write(0o600, 'OWNER_MNEMONIC="secret words here"\n'));
    } catch (e) {
      expect(String((e as Error).message)).not.toMatch(/secret words here/);
    }
  });
  it("rejects a malformed agent key", () => {
    expect(() => loadKeys(write(0o600, body.replace("ab".repeat(32), "xyz")))).toThrow(/32 bytes/);
  });
});

describe("sealPayment", () => {
  const NOW = new Date("2026-12-01T00:00:00Z");
  const sink = () =>
    new TransportEvidence({
      network: { label: "fixture" },
      clientVersion: "t",
      transport: "fixture",
      now: () => NOW,
    });
  const base: PaymentResult = {
    to: "qor1x",
    uqor: "500000",
    outcome: "refused_in_block",
    reason: "daily limit exceeded",
    txHash: "AB12",
    height: "10",
  };

  it("an in-block decision is derived from the verified read of its transaction", () => {
    const s = sink();
    const premise = s.add(
      sealRecord({
        draft: {
          subject: "transport:rest:/tx",
          createdAt: NOW.toISOString(),
          network: { label: "fixture" },
          source: { kind: "fixture", endpoint: "x", method: "GET", clientVersion: "t" },
          observedAt: NOW.toISOString(),
          availability: "ok",
          valueSchema: "t",
          freshness: { policy: "none" },
          redaction: { applied: false, rules: [] },
        },
        class: "test_fixture",
        profile: { name: "p", checks: ["a"] },
        method: "m",
        checks: [{ name: "a", passed: true, detail: "" }],
        verifiedAt: NOW.toISOString(),
      }),
    );
    const rec = sealPayment(s, base, [premise.id], NOW);
    expect(rec.derivation?.premises).toEqual([premise.id]);
    expect(rec.verification.status).toBe("verified");
    expect(JSON.stringify(rec.value)).not.toMatch(/events|msgResponses/);
  });
  it("a refusal before inclusion has no on-chain record and is never verified", () => {
    const rec = sealPayment(
      sink(),
      { ...base, outcome: "refused_before_inclusion", reason: "key revoked" },
      [],
      NOW,
    );
    expect(rec.verification.status).toBe("unverified");
    expect(rec.derivation).toBeUndefined();
  });
  it("an in-block decision whose read-back is missing is not verified", () => {
    expect(sealPayment(sink(), base, [], NOW).verification.status).toBe("unverified");
  });
});
