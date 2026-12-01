import { InputError } from "../core/errors.js";
import type { BridgePin, CrossvmParams } from "../schemas/rest.js";

export const CROSSVM_PRECOMPILE = "0x0000000000000000000000000000000000000901";

/** bech32 charset (lowercase, no 1, b, i, o) */
const QOR_ADDR = /^qor1[023456789acdefghjklmnpqrstuvwxyz]{38,90}$/;

export interface ParsedTarget {
  vm: "cosmwasm" | "svm" | "unknown";
  address: string;
}

/** Allowlist entries are `<vm>:<address>` (verified live: `cosmwasm:qor1...`, `svm:111...`). */
export function parseAllowlistEntry(entry: string): ParsedTarget {
  const i = entry.indexOf(":");
  if (i < 0) return { vm: "unknown", address: entry };
  const vm = entry.slice(0, i);
  return { vm: vm === "cosmwasm" || vm === "svm" ? vm : "unknown", address: entry.slice(i + 1) };
}

export function isQorAddress(s: string): boolean {
  return QOR_ADDR.test(s);
}

/** Validate a CosmWasm target (format only; existence is checked against live state elsewhere). */
export function normalizeCosmwasmTarget(input: string): string {
  const t = input.trim();
  if (!isQorAddress(t))
    throw new InputError(`"${input}" is not a valid qor1... bech32 contract address (format check only).`);
  return t;
}

export function allowlistKey(vm: "cosmwasm", address: string): string {
  return `${vm}:${address}`;
}

export function isAllowlisted(
  params: Pick<CrossvmParams, "bridge_allowed_targets">,
  address: string,
): boolean {
  const key = allowlistKey("cosmwasm", address);
  return params.bridge_allowed_targets.includes(key);
}

export function findPin(
  params: Pick<CrossvmParams, "bridge_target_pins">,
  address: string,
): BridgePin | undefined {
  const key = allowlistKey("cosmwasm", address);
  return params.bridge_target_pins?.find((p) => p.target === key);
}

export function normalizeEvmAddress(a: string): string {
  const s = a.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(s)) throw new InputError(`"${a}" is not a 20-byte 0x address.`);
  return s;
}

/** Case-insensitive 20-byte comparison; the raw value is preserved by the caller in evidence. */
export function sameEvmAddress(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
