import { fetchAuthenticators, fetchEvmWindow, fetchSpendingRules } from "@qorechain/sdk";
import { z } from "zod";
import { InputError, QoretrailError } from "../core/errors.js";
import type { TransportEvidence } from "../evidence/transport.js";
import type { AgentSnapshot, PermissionSchemaView } from "./model.js";

const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 10_000;
const ADDRESS = /^qor1[02-9ac-hj-np-z]{38,58}$/;

const unavailable = (message: string) => new QoretrailError("NETWORK_UNAVAILABLE", message);

export interface SnapshotRead {
  snapshot: AgentSnapshot;
  /** Sealed transport record ids, one per request made (including failed ones). */
  recordIds: string[];
  /** Plain-language notes about reads that returned "not found" and were treated as "nothing stored". */
  notes: string[];
}

/** Reads at most MAX_BYTES; returns null when the body is larger. */
async function readBounded(res: Response): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(await res.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * A fetch that records every attempt (success or failure) as sealed evidence before returning the response.
 * The SDK's own readers run unchanged on top of it, so every value in an analysis traces to a raw response.
 */
export function recordingFetch(
  sink: TransportEvidence,
  baseUrl: string,
  ids: string[],
  now: () => Date = () => new Date(),
  underlying: typeof fetch = fetch,
  /** Receives the HTTP status of every completed request, by route. The SDK wraps HTTP errors, so this is the reliable signal. */
  statuses: Map<string, number> = new Map(),
  /** "committed" for reads of included transactions (on-chain record), "head" for current state (live read). */
  callKind: "head" | "committed" = "head",
): (input: string, init?: RequestInit) => Promise<Response> {
  const base = baseUrl.replace(/\/+$/, "");
  return async (input, init) => {
    const route = input.startsWith(base) ? input.slice(base.length) : input;
    const observedAt = now().toISOString();
    const common = {
      sourceKind: "rest" as const,
      baseUrl: base,
      route,
      httpMethod: "GET" as const,
      operation: route,
      callKind,
      attempt: 1,
      willRetry: false,
      observedAt,
    };
    let res: Response;
    try {
      res = await underlying(input, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      ids.push(
        sink.observe({
          ...common,
          outcome: { kind: timeout ? "timeout" : "network_error", message: err instanceof Error ? err.message : String(err) },
        }).id,
      );
      throw err;
    }
    const body = await readBounded(res);
    if (body === null) {
      ids.push(sink.observe({ ...common, outcome: { kind: "too_large", status: res.status, limitBytes: MAX_BYTES } }).id);
      throw unavailable(`response from ${route} exceeded ${MAX_BYTES} bytes`);
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k] = v));
    ids.push(sink.observe({ ...common, outcome: { kind: "response", status: res.status, body, headers } }).id);
    statuses.set(route, res.status);
    return new Response(body.byteLength ? Buffer.from(body) : null, { status: res.status, headers: res.headers });
  };
}

const schemaBody = z
  .object({
    permissions: z.array(z.string()),
    msg_permissions: z.record(z.string(), z.string()),
  })
  .loose();

export function parsePermissionSchema(body: unknown): PermissionSchemaView {
  const b = schemaBody.parse(body);
  const messages: Record<string, string[]> = {};
  for (const [msg, perm] of Object.entries(b.msg_permissions)) (messages[perm] ??= []).push(msg);
  for (const k of Object.keys(messages)) messages[k]!.sort();
  return { permissions: b.permissions, messages };
}

/**
 * Reads an account's agent permissions live: spending rules, linked keys, EVM window and the chain's permission list.
 * Only an HTTP 404 on the rules or key routes is read as "nothing stored"; any other failure aborts, because an
 * unavailable answer must never be turned into "no limits" or "no keys".
 */
export async function readAgentSnapshot(opts: {
  rest: string;
  address: string;
  sink: TransportEvidence;
  now?: () => Date;
  /** Test hook. Only valid with a fixture sink: an injected fetch can never produce network-class evidence. */
  fetchImpl?: typeof fetch;
}): Promise<SnapshotRead> {
  if (opts.fetchImpl && opts.sink.opts.transport === "network")
    throw new QoretrailError("INTERNAL", "an injected fetch cannot produce network-class evidence");
  if (!ADDRESS.test(opts.address)) throw new InputError(`"${opts.address}" is not a qor1… account address.`);
  const now = opts.now ?? (() => new Date());
  const ids: string[] = [];
  const notes: string[] = [];
  const rest = opts.rest.replace(/\/+$/, "");
  const statuses = new Map<string, number>();
  const f = recordingFetch(opts.sink, rest, ids, now, opts.fetchImpl, statuses);
  const accountPath = `/qorechain/abstractaccount/v1/accounts/${encodeURIComponent(opts.address)}`;
  const notFound = (route: string) => statuses.get(route) === 404;
  const observedAt = now().toISOString();

  const [rules, auths, win, schema] = await Promise.allSettled([
    fetchSpendingRules({ rest, address: opts.address, fetch: f }),
    fetchAuthenticators({ rest, address: opts.address, fetch: f }),
    fetchEvmWindow({ rest, address: opts.address, fetch: f }),
    f(`${rest}/qorechain/abstractaccount/v1/permission_schema`).then(async (r) => {
      if (!r.ok) throw unavailable(`permission schema answered HTTP ${r.status}`);
      return parsePermissionSchema(await r.json());
    }),
  ]);

  const fail = (what: string, e: unknown): never => {
    throw unavailable(`Could not read ${what}: ${e instanceof Error ? e.message : String(e)}`);
  };
  if (rules.status === "rejected" && !notFound(`${accountPath}/spending_rules`)) fail("the spending rules", rules.reason);
  if (auths.status === "rejected" && !notFound(`${accountPath}/authenticators`)) fail("the linked keys", auths.reason);
  if (win.status === "rejected") fail("the EVM window", win.reason);

  if (rules.status === "rejected" || auths.status === "rejected")
    notes.push("The chain returned HTTP 404 for this account's agent state: no spending rules or linked keys are stored.");
  const r = rules.status === "fulfilled" ? rules.value : { rules: [], authenticatorRules: [] };
  const w = win.status === "fulfilled" ? win.value : null;

  const snapshot: AgentSnapshot = {
    address: opts.address,
    observedAt,
    accountRules: r.rules.map((x) => ({ ...x })),
    keyRules: r.authenticatorRules.map((k) => ({ pubkeyHex: k.pubkeyHex, rule: { ...k.rule } })),
    keys: auths.status === "fulfilled" ? auths.value.map((k) => ({ ...k })) : [],
    window: w
      ? {
          found: w.found,
          live: w.live,
          remainingBlocks: w.remainingBlocks,
          remainingTxs: w.remainingTxs,
          remainingValue: w.remainingValue,
          nativeOnly: w.nativeOnly,
          allowedTargets: w.allowedTargets,
        }
      : null,
    permissionSchema: schema.status === "fulfilled" ? schema.value : null,
  };
  if (schema.status === "rejected")
    notes.push("The chain's permission list could not be read, so permissions outside the value permissions are reported as not analysed.");
  return { snapshot, recordIds: ids, notes };
}
