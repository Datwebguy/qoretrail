import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
export const fixture = (rel: string): unknown =>
  JSON.parse(readFileSync(join(here, "..", "..", "fixtures", rel), "utf8"));

export type Reply = { status?: number; body?: unknown; text?: string; throw?: "timeout" | "network" };
export type Routes = Record<string, Reply | ((req: { url: string; body?: unknown }) => Reply)>;

/** Fixture-backed network for the Test Lab and offline tests. Every response is a labelled fixture, never live data.
 *  A deterministic fetch: exact-path routes, JSON-RPC by `rpc:<method>`. Unknown routes -> 404. Records every call. */
export function fakeFetch(routes: Routes) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    const u = new URL(url);
    const key = method === "POST" && body?.method ? `rpc:${String(body.method)}` : u.pathname;
    const route = routes[key];
    if (route === undefined) return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
    const r = typeof route === "function" ? route({ url, body }) : route;
    if (r.throw === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    if (r.throw === "network") throw new TypeError("fetch failed");
    return new Response(r.text ?? JSON.stringify(r.body ?? null), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { impl, calls };
}

export const rpcOk = (result: unknown): Reply => ({ body: { jsonrpc: "2.0", id: 1, result } });
export const rpcErr = (code: number, message: string, data?: unknown): Reply => ({
  body: { jsonrpc: "2.0", id: 1, error: { code, message, ...(data !== undefined ? { data } : {}) } },
});

/** Routes serving the recorded live testnet snapshot (VERIFIED at 2026-12-01). */
export function testnetRoutes(over: Routes = {}): Routes {
  return {
    "/cosmos/base/tendermint/v1beta1/blocks/latest": { body: fixture("testnet/block-latest.json") },
    "/cosmos/evm/vm/v1/params": { body: fixture("testnet/evm-params.json") },
    "/qorechain/crossvm/v1/params": { body: fixture("testnet/crossvm-params.json") },
    "/cosmos/circuit/v1/disable_list": { body: fixture("testnet/circuit-disable-list.json") },
    "/qorechain/crossvm/v1/pending": { body: fixture("testnet/pending.json") },
    "/qorechain/crossvm/v1/message/1": { body: fixture("testnet/message-not-found.json") },
    "/cosmwasm/wasm/v1/contract/qor14hj2tavq8fpesdwxxcu44rty3hh90vhujrvcmstl4zr3txmfvw9s93uuqt": {
      body: fixture("testnet/wasm-contract-info.json"),
    },
    "/cosmwasm/wasm/v1/contract/qor14hj2tavq8fpesdwxxcu44rty3hh90vhujrvcmstl4zr3txmfvw9s93uuqt/history": {
      body: fixture("testnet/wasm-contract-history.json"),
    },
    "rpc:eth_chainId": rpcOk("0x2648"),
    "rpc:eth_blockNumber": rpcOk("0xa8e1b0"),
    ...over,
  };
}

export function mainnetRoutes(over: Routes = {}): Routes {
  return {
    "/cosmos/base/tendermint/v1beta1/blocks/latest": { body: fixture("mainnet/block-latest.json") },
    "/cosmos/evm/vm/v1/params": { body: fixture("mainnet/evm-params.json") },
    "/qorechain/crossvm/v1/params": { body: fixture("mainnet/crossvm-params.json") },
    "/cosmos/circuit/v1/disable_list": { body: fixture("mainnet/circuit-disable-list.json") },
    "rpc:eth_chainId": rpcOk("0x2649"),
    "rpc:eth_blockNumber": rpcOk("0x1000"),
    ...over,
  };
}
