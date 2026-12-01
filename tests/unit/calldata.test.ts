import { readFileSync } from "node:fs";
import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import {
  CROSSVM_ABI,
  CROSSVM_ADDRESS,
  CROSSVM_SELECTOR,
  encodeCrossVmCall,
} from "../../src/domain/calldata.js";
import { QoretrailError } from "../../src/core/errors.js";

// Inputs copied from the official core test (x/vm/precompiles/crossvm_abi_test.go).
const TARGET = "qor1" + "q".repeat(58);
const PAYLOAD = `{"transfer":{"recipient":"qor1x","amount":"1"}}`;

const word = (n: number | bigint) => BigInt(n).toString(16).padStart(64, "0");
const padRight = (hex: string) => hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
const hexOf = (s: string) => Buffer.from(s, "utf8").toString("hex");

/** Independent oracle: hand-rolled ABI encoding of (uint8,string,bytes), no viem involved. */
function manualEncode(vm: number, target: string, payload: string): string {
  const t = hexOf(target),
    p = hexOf(payload);
  const tTail = word(t.length / 2) + padRight(t);
  const pTail = word(p.length / 2) + padRight(p);
  const headSize = 32 * 3;
  return "0x3c11078c" + word(vm) + word(headSize) + word(headSize + tTail.length / 2) + tTail + pTail;
}

describe("CrossVM calldata (C-001..C-006)", () => {
  it("C-001: matches an independent hand-rolled encoding for the official test inputs", () => {
    const e = encodeCrossVmCall({ targetVm: 1, contract: TARGET, payload: PAYLOAD });
    expect(e.data).toBe(manualEncode(1, TARGET, PAYLOAD));
    expect(e.to).toBe("0x0000000000000000000000000000000000000901");
    expect(e.kind).toBe("calldata-only");
  });

  it("C-002: selector equals keccak(signature) and the official ABI JSON", () => {
    expect(keccak256(toBytes("executeCrossVMCall(uint8,string,bytes)")).slice(0, 10)).toBe(CROSSVM_SELECTOR);
    const official = JSON.parse(readFileSync("fixtures/official/IQoreCrossVM.json", "utf8"));
    expect(CROSSVM_ABI).toEqual(official);
    // The two-argument form is a different selector (official test asserts this too).
    expect(keccak256(toBytes("executeCrossVMCall(string,bytes)")).slice(0, 10)).not.toBe(CROSSVM_SELECTOR);
  });

  it("the precompile address from the official SDK package is 0x…0901", () => {
    expect(CROSSVM_ADDRESS).toBe("0x0000000000000000000000000000000000000901");
  });

  it("C-003: targetVM 1 encodes as first argument word", () => {
    const e = encodeCrossVmCall({ targetVm: 1, contract: TARGET, payload: PAYLOAD });
    expect(e.data.slice(10, 74)).toBe(word(1));
  });

  it.each([0, 2, 3, 256, -1, 1.5])("C-004: invalid/unsupported targetVM %s rejected", (vm) => {
    expect(() => encodeCrossVmCall({ targetVm: vm, contract: TARGET, payload: PAYLOAD })).toThrowError(
      QoretrailError,
    );
    try {
      encodeCrossVmCall({ targetVm: vm, contract: TARGET, payload: PAYLOAD });
    } catch (e) {
      expect((e as QoretrailError).code).toBe("INVALID_TARGET_VM");
    }
  });

  it.each(["", "0x123", "qor1UPPERCASE", "cosmos1abc", "qor1bad!chars"])(
    "C-005: malformed address %j rejected",
    (addr) => {
      expect(() => encodeCrossVmCall({ targetVm: 1, contract: addr, payload: PAYLOAD })).toThrow();
    },
  );

  it("C-006: payload size is checked against the live maximum when known", () => {
    expect(() =>
      encodeCrossVmCall({ targetVm: 1, contract: TARGET, payload: PAYLOAD, maxMessageSize: 10 }),
    ).toThrowError(/max_message_size/);
    expect(
      encodeCrossVmCall({ targetVm: 1, contract: TARGET, payload: PAYLOAD, maxMessageSize: 65536 })
        .payloadBytes,
    ).toBe(PAYLOAD.length);
  });

  it("rejects non-JSON and non-object payloads; warns on `{}`", () => {
    expect(() => encodeCrossVmCall({ targetVm: 1, contract: TARGET, payload: "not json" })).toThrowError(
      /valid JSON/,
    );
    expect(() => encodeCrossVmCall({ targetVm: 1, contract: TARGET, payload: "[1]" })).toThrowError(
      /JSON object/,
    );
    const e = encodeCrossVmCall({ targetVm: 1, contract: TARGET, payload: "{}" });
    expect(e.warnings.join(" ")).toMatch(/Empty `\{\}`/);
  });

  it("multi-byte UTF-8 payload byte length is measured in bytes", () => {
    const p = `{"memo":"é€"}`;
    expect(encodeCrossVmCall({ targetVm: 1, contract: TARGET, payload: p }).payloadBytes).toBe(
      Buffer.byteLength(p),
    );
  });
});
