import { encodeFunctionData, toHex, type Abi, type Hex } from "viem";
import { PRECOMPILE_ADDRESSES } from "@qorechain/evm";
import { InputError, QoretrailError } from "../core/errors.js";
import { normalizeCosmwasmTarget } from "./targets.js";

/**
 * Canonical ABI of the CrossVM bridge, identical to qorechain-core `contracts/abi/IQoreCrossVM.json`
 * (a test asserts equality with the verbatim copy in tests/fixtures/official).
 */
export const CROSSVM_ABI = [
  {
    inputs: [
      { internalType: "uint8", name: "targetVM", type: "uint8" },
      { internalType: "string", name: "targetContract", type: "string" },
      { internalType: "bytes", name: "payload", type: "bytes" },
    ],
    name: "executeCrossVMCall",
    outputs: [{ internalType: "bytes", name: "result", type: "bytes" }],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const satisfies Abi;

/** Documented selector (core docs) — re-derived from the signature in tests. */
export const CROSSVM_SELECTOR = "0x3c11078c" as const;
/** From the official SDK package (@qorechain/evm PRECOMPILE_ADDRESSES.crossVmBridge). */
export const CROSSVM_ADDRESS = PRECOMPILE_ADDRESSES.crossVmBridge;

export interface EncodeInput {
  targetVm: number;
  /** qor1... CosmWasm contract address */
  contract: string;
  /** UTF-8 JSON execute message as text */
  payload: string;
  /** live params.max_message_size, when known */
  maxMessageSize?: number | undefined;
}

export interface EncodedCall {
  kind: "calldata-only";
  to: typeof CROSSVM_ADDRESS;
  data: Hex;
  selector: typeof CROSSVM_SELECTOR;
  targetVm: 1;
  contract: string;
  payloadBytes: number;
  /** DOCUMENTED precompile gas floor: 50,000 + 4 per input byte (callee gas extra). */
  documentedMinPrecompileGas: number;
  warnings: string[];
  note: string;
}

export function encodeCrossVmCall(input: EncodeInput): EncodedCall {
  if (!Number.isInteger(input.targetVm) || input.targetVm < 0 || input.targetVm > 255) {
    throw new QoretrailError(
      "INVALID_TARGET_VM",
      `targetVM must be an integer 0-255 (uint8); got ${String(input.targetVm)}.`,
    );
  }
  if (input.targetVm !== 1) {
    throw new QoretrailError(
      "INVALID_TARGET_VM",
      `targetVM ${input.targetVm} is not supported by QoreTrail. Only 1 (QoreChain Native / CosmWasm) is implemented; 0 (EVM) is reserved and 2 (SVM) is unverified.`,
    );
  }
  const contract = normalizeCosmwasmTarget(input.contract);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.payload);
  } catch (e) {
    throw new QoretrailError(
      "INVALID_PAYLOAD",
      `payload is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new QoretrailError("INVALID_PAYLOAD", "a CosmWasm execute message must be a JSON object.");
  }
  const bytes = new TextEncoder().encode(input.payload);
  if (input.maxMessageSize !== undefined && bytes.length > input.maxMessageSize) {
    throw new QoretrailError(
      "INVALID_PAYLOAD",
      `payload is ${bytes.length} bytes; the live max_message_size is ${input.maxMessageSize}.`,
    );
  }
  const warnings: string[] = [];
  if (Object.keys(parsed as object).length === 0) {
    warnings.push(
      "Empty `{}` payload: not a generic harmless message. A published example shows a CW20 target rejecting it with a parse error.",
    );
  }
  warnings.push(
    "QoreTrail cannot validate the target contract's own execute schema; inspect it before running.",
  );
  const data = encodeFunctionData({
    abi: CROSSVM_ABI,
    functionName: "executeCrossVMCall",
    args: [1, contract, toHex(bytes)],
  });
  if (!data.startsWith(CROSSVM_SELECTOR)) {
    throw new QoretrailError(
      "INTERNAL",
      `encoded selector ${data.slice(0, 10)} != documented ${CROSSVM_SELECTOR}`,
    );
  }
  return {
    kind: "calldata-only",
    to: CROSSVM_ADDRESS,
    data,
    selector: CROSSVM_SELECTOR,
    targetVm: 1,
    contract,
    payloadBytes: bytes.length,
    documentedMinPrecompileGas: 50_000 + 4 * ((data.length - 2) / 2),
    warnings,
    note: "Calldata only. Nothing was signed or sent. This is not a transaction.",
  };
}

export function assertHexData(data: string): Hex {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(data))
    throw new InputError("--data must be 0x-prefixed hex with an even number of digits.");
  return data as Hex;
}
