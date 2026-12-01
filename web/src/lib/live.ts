import { parseAuthenticators, parseSpendingRules } from "@qorechain/sdk";
import { analyzeAgent, type AgentAnalysis } from "../../../src/agent/analyze.ts";
import type { AgentSnapshot, PermissionSchemaView, WindowView } from "../../../src/agent/model.ts";

/** The public testnet REST API. It allows cross-origin reads, so the browser reads the chain directly. */
export const REST = "https://api-testnet.qore.host";
export const ADDRESS = /^qor1[02-9ac-hj-np-z]{38,58}$/;

export interface ReadRecord {
  label: string;
  url: string;
  status: number | null;
  bytes: number;
  sha256: string | null;
  at: string;
  error?: string;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function read(
  label: string,
  path: string,
  reads: ReadRecord[],
): Promise<{ status: number; json: unknown }> {
  const url = REST + path;
  const at = new Date().toISOString();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "error" });
    const buf = new Uint8Array(await res.arrayBuffer());
    reads.push({ label, url, status: res.status, bytes: buf.byteLength, sha256: await sha256Hex(buf), at });
    let json: unknown = null;
    try {
      json = JSON.parse(new TextDecoder().decode(buf));
    } catch {
      /* a non-JSON body is handled by the caller through the status */
    }
    return { status: res.status, json };
  } catch (e) {
    reads.push({
      label,
      url,
      status: null,
      bytes: 0,
      sha256: null,
      at,
      error: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
}

const big = (v: unknown): bigint => (typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : 0n);

function windowOf(j: unknown): WindowView {
  const w = (j ?? {}) as Record<string, unknown>;
  return {
    found: w["found"] === true,
    live: w["live"] === true,
    remainingBlocks: big(w["remaining_blocks"]),
    remainingTxs: big(w["remaining_txs"]),
    remainingValue: big(w["remaining_value"]),
    nativeOnly: w["native_only"] === true,
    allowedTargets: Array.isArray(w["allowed_targets"]) ? (w["allowed_targets"] as string[]) : [],
  };
}

function schemaOf(j: unknown): PermissionSchemaView | null {
  const s = j as { permissions?: unknown; msg_permissions?: unknown } | null;
  if (
    !s ||
    !Array.isArray(s.permissions) ||
    typeof s.msg_permissions !== "object" ||
    s.msg_permissions === null
  )
    return null;
  const messages: Record<string, string[]> = {};
  for (const [msg, perm] of Object.entries(s.msg_permissions as Record<string, string>))
    (messages[perm] ??= []).push(msg);
  return { permissions: s.permissions as string[], messages };
}

export interface LiveResult {
  analysis: AgentAnalysis;
  reads: ReadRecord[];
  notes: string[];
}

/**
 * Reads an account's agent permissions from the chain, in this browser, and analyses them.
 * Only an HTTP 404 on the rules and key routes means "nothing stored"; any other failure is an error, never "no limits".
 */
export async function analyzeLive(address: string): Promise<LiveResult> {
  if (!ADDRESS.test(address)) throw new Error("That is not a qor1… account address.");
  const reads: ReadRecord[] = [];
  const notes: string[] = [];
  const a = `/qorechain/abstractaccount/v1/accounts/${address}`;
  const [rules, auths, win, schema] = await Promise.all([
    read("Spending rules", `${a}/spending_rules`, reads),
    read("Linked keys", `${a}/authenticators`, reads),
    read("EVM window", `/qorechain/pqc/v1/evm_window/${address}`, reads),
    read("Permission list", "/qorechain/abstractaccount/v1/permission_schema", reads),
  ]);
  for (const [what, r] of [
    ["spending rules", rules],
    ["linked keys", auths],
  ] as const)
    if (r.status !== 200 && r.status !== 404)
      throw new Error(`Could not read the ${what} (HTTP ${r.status}).`);
  if (win.status !== 200) throw new Error(`Could not read the EVM window (HTTP ${win.status}).`);
  if (rules.status === 404 || auths.status === 404)
    notes.push(
      "The chain returned HTTP 404 for this account's agent state: no spending rules or linked keys are stored.",
    );
  const parsedRules =
    rules.status === 200 ? parseSpendingRules(rules.json) : { rules: [], authenticatorRules: [] };
  const snapshot: AgentSnapshot = {
    address,
    observedAt: new Date().toISOString(),
    accountRules: parsedRules.rules.map((x) => ({ ...x })),
    keyRules: parsedRules.authenticatorRules.map((k) => ({ pubkeyHex: k.pubkeyHex, rule: { ...k.rule } })),
    keys: auths.status === 200 ? parseAuthenticators(auths.json).map((k) => ({ ...k })) : [],
    window: windowOf(win.json),
    permissionSchema: schema.status === 200 ? schemaOf(schema.json) : null,
  };
  if (!snapshot.permissionSchema)
    notes.push(
      "The chain's permission list could not be read, so some permissions are reported as not analysed.",
    );
  return { analysis: analyzeAgent(snapshot, new Date()), reads, notes };
}

/** The latest block height, read live. */
export async function latestHeight(): Promise<string> {
  const res = await fetch(`${REST}/cosmos/base/tendermint/v1beta1/blocks/latest`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = (await res.json()) as { block?: { header?: { height?: string } } };
  const h = j.block?.header?.height;
  if (!h) throw new Error("no height in the response");
  return h;
}
