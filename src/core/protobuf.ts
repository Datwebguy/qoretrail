/**
 * Minimal protobuf wire reader, enough to read a Cosmos TxMsgData (cosmos-sdk v0.53, proto/cosmos/base/abci/v1beta1):
 *   message TxMsgData { repeated MsgData data = 1 [deprecated]; repeated google.protobuf.Any msg_responses = 2; }
 *   message Any { string type_url = 1; bytes value = 2; }
 * Anything malformed throws; nothing is guessed.
 */
export interface Field {
  no: number;
  wire: number;
  value: bigint | Uint8Array;
}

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

export interface MsgResponse {
  typeUrl: string;
  value: Uint8Array;
}

/** Decodes `tx_response.data` (hex) into its msg_responses. An empty value is valid: it is the all-defaults message. */
export function decodeMsgResponses(dataHex: string | undefined): MsgResponse[] {
  if (!dataHex) return [];
  if (!/^([0-9a-fA-F]{2})*$/.test(dataHex)) throw new Error("tx_response.data is not hex");
  const bytes = Uint8Array.from(Buffer.from(dataHex, "hex"));
  const dec = new TextDecoder("utf-8", { fatal: true });
  return readFields(bytes)
    .filter((f) => f.no === 2 && f.wire === 2)
    .map((a) => {
      const inner = readFields(a.value as Uint8Array);
      const t = inner.find((f) => f.no === 1 && f.wire === 2)?.value;
      const v = inner.find((f) => f.no === 2 && f.wire === 2)?.value;
      return {
        typeUrl: t instanceof Uint8Array ? dec.decode(t) : "",
        value: v instanceof Uint8Array ? v : new Uint8Array(),
      };
    });
}
