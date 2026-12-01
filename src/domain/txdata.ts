import { decodeAbiParameters, type Hex } from "viem";

/**
 * Decoder for the stored execution outcome of an EVM transaction on QoreChain.
 *
 * Source of truth (verified 2026-12-01):
 * - cosmos-sdk v0.53.8 proto/cosmos/base/abci/v1beta1/abci.proto
 *     message TxMsgData { repeated MsgData data = 1 [deprecated]; repeated google.protobuf.Any msg_responses = 2; }
 * - cosmos/evm v0.6.3 proto/cosmos/evm/vm/v1/tx.proto (qorechain-core go.mod replaces cosmos/evm with v0.6.3)
 *     message MsgEthereumTxResponse { string hash = 1; repeated Log logs = 2; bytes ret = 3; string vm_error = 4;
 *       uint64 gas_used = 5; uint64 max_used_gas = 6; bytes block_hash = 7; uint64 block_timestamp = 8; }
 * - google/protobuf/any.proto: message Any { string type_url = 1; bytes value = 2; }
 *
 * The Cosmos `tx_response.data` field carries TxMsgData as hex.
 */
export const MSG_ETHEREUM_TX_RESPONSE = "/cosmos.evm.vm.v1.MsgEthereumTxResponse";

type Field = { no: number; wire: number; value: bigint | Uint8Array };

function readVarint(b: Uint8Array, pos: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  for (let i = 0; i < 10; i++) {
    if (pos >= b.length) throw new Error("truncated varint");
    const byte = b[pos++]!;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result, pos];
    shift += 7n;
  }
  throw new Error("varint too long");
}

/** Minimal protobuf wire reader: varint (0), 64-bit (1), length-delimited (2), 32-bit (5). Anything else is an error. */
export function readFields(b: Uint8Array): Field[] {
  const out: Field[] = [];
  let pos = 0;
  while (pos < b.length) {
    const [tag, p1] = readVarint(b, pos);
    pos = p1;
    const no = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (no === 0) throw new Error("field number 0");
    if (wire === 0) {
      const [v, p2] = readVarint(b, pos);
      out.push({ no, wire, value: v });
      pos = p2;
    } else if (wire === 2) {
      const [len, p2] = readVarint(b, pos);
      const end = p2 + Number(len);
      if (end > b.length) throw new Error("truncated length-delimited field");
      out.push({ no, wire, value: b.subarray(p2, end) });
      pos = end;
    } else if (wire === 1 || wire === 5) {
      const n = wire === 1 ? 8 : 4;
      if (pos + n > b.length) throw new Error("truncated fixed field");
      out.push({ no, wire, value: b.subarray(pos, pos + n) });
      pos += n;
    } else throw new Error(`unsupported wire type ${wire}`);
  }
  return out;
}

const utf8 = (u: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(u);
const hex = (u: Uint8Array) => ("0x" + Buffer.from(u).toString("hex")) as Hex;
const bytesOf = (f: Field | undefined) => (f && f.value instanceof Uint8Array ? f.value : undefined);
const uintOf = (f: Field | undefined) => (f && typeof f.value === "bigint" ? f.value : undefined);

export interface EthTxResponse {
  hash?: string;
  logCount: number;
  ret: Hex;
  vmError?: string;
  gasUsed?: string;
  maxUsedGas?: string;
  blockHash?: Hex;
  blockTimestamp?: string;
}

export type StoredOutcome =
  | { status: "decoded"; msgResponses: { typeUrl: string }[]; eth?: EthTxResponse; index?: number }
  | { status: "absent"; reason: string }
  | { status: "undecodable"; reason: string };

/** Decodes `tx_response.data` (hex). Never guesses: any parse failure is reported as undecodable. */
export function decodeTxMsgData(dataHex: string | undefined): StoredOutcome {
  if (dataHex === undefined || dataHex === "")
    return { status: "absent", reason: "tx_response.data is empty" };
  if (!/^(0x)?([0-9a-fA-F]{2})*$/.test(dataHex))
    return { status: "undecodable", reason: "tx_response.data is not hex" };
  try {
    const bytes = Uint8Array.from(Buffer.from(dataHex.replace(/^0x/, ""), "hex"));
    const anys = readFields(bytes).filter((f) => f.no === 2 && f.wire === 2);
    if (anys.length === 0) return { status: "absent", reason: "TxMsgData has no msg_responses" };
    const msgResponses: { typeUrl: string; value?: Uint8Array }[] = anys.map((a) => {
      const inner = readFields(a.value as Uint8Array);
      const t = bytesOf(inner.find((f) => f.no === 1 && f.wire === 2));
      const v = bytesOf(inner.find((f) => f.no === 2 && f.wire === 2));
      return { typeUrl: t ? utf8(t) : "", ...(v ? { value: v } : {}) };
    });
    const index = msgResponses.findIndex((m) => m.typeUrl === MSG_ETHEREUM_TX_RESPONSE);
    const base = {
      status: "decoded" as const,
      msgResponses: msgResponses.map((m) => ({ typeUrl: m.typeUrl })),
    };
    if (index < 0) return base;
    const f = readFields(msgResponses[index]!.value ?? new Uint8Array());
    const one = (no: number, wire: number) => f.find((x) => x.no === no && x.wire === wire);
    const h = bytesOf(one(1, 2));
    const vm = bytesOf(one(4, 2));
    const gas = uintOf(one(5, 0));
    const maxGas = uintOf(one(6, 0));
    const bh = bytesOf(one(7, 2));
    const ts = uintOf(one(8, 0));
    const eth: EthTxResponse = {
      ...(h ? { hash: utf8(h) } : {}),
      logCount: f.filter((x) => x.no === 2 && x.wire === 2).length,
      ret: hex(bytesOf(one(3, 2)) ?? new Uint8Array()),
      ...(vm && vm.length > 0 ? { vmError: utf8(vm) } : {}),
      ...(gas !== undefined ? { gasUsed: gas.toString() } : {}),
      ...(maxGas !== undefined ? { maxUsedGas: maxGas.toString() } : {}),
      ...(bh && bh.length > 0 ? { blockHash: hex(bh) } : {}),
      ...(ts !== undefined ? { blockTimestamp: ts.toString() } : {}),
    };
    return { ...base, eth, index };
  } catch (e) {
    return { status: "undecodable", reason: e instanceof Error ? e.message : String(e) };
  }
}

/** Solidity panic codes, from the Solidity documentation (Panic via assert and checked operations). */
const PANIC: Record<string, string> = {
  "0x00": "generic compiler panic",
  "0x01": "assert failed",
  "0x11": "arithmetic overflow or underflow",
  "0x12": "division or modulo by zero",
  "0x21": "invalid enum value",
  "0x22": "invalid storage byte array encoding",
  "0x31": "pop on empty array",
  "0x32": "array index out of bounds",
  "0x41": "out of memory",
  "0x51": "call to uninitialised function",
};

export type RevertReason =
  | { kind: "none"; detail: string }
  | { kind: "error_string"; selector: "0x08c379a0"; message: string }
  | { kind: "panic"; selector: "0x4e487b71"; code: string; meaning?: string }
  | { kind: "custom_error"; selector: Hex; detail: string; argsHex: Hex }
  | { kind: "undecodable"; detail: string };

/**
 * Decodes revert data. Error(string) and Panic(uint256) are standard and always decodable.
 * A custom error is reported by selector only: naming it needs the contract ABI, which QoreTrail does not have.
 */
export function decodeRevertData(ret: Hex): RevertReason {
  if (ret === "0x") return { kind: "none", detail: "no revert data returned" };
  if (ret.length < 10) return { kind: "undecodable", detail: `revert data shorter than a selector (${ret})` };
  const selector = ret.slice(0, 10).toLowerCase() as Hex;
  const args = ("0x" + ret.slice(10)) as Hex;
  try {
    if (selector === "0x08c379a0") {
      const [message] = decodeAbiParameters([{ type: "string" }], args);
      return { kind: "error_string", selector, message };
    }
    if (selector === "0x4e487b71") {
      const [code] = decodeAbiParameters([{ type: "uint256" }], args);
      const c = "0x" + code.toString(16).padStart(2, "0");
      return { kind: "panic", selector, code: c, ...(PANIC[c] ? { meaning: PANIC[c] } : {}) };
    }
  } catch (e) {
    return {
      kind: "undecodable",
      detail: `selector ${selector}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
    };
  }
  return {
    kind: "custom_error",
    selector,
    argsHex: args,
    detail: `custom error ${selector}; its name and arguments need the contract ABI, which is not available`,
  };
}
