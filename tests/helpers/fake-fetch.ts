/** A deterministic fetch for offline tests: exact-path routes; unknown routes answer 404. Every reply is test data. */
export type Reply = { status?: number; body?: unknown; text?: string; throw?: "timeout" | "network" };
export type Routes = Record<string, Reply | ((req: { url: string }) => Reply)>;

export function fakeFetch(routes: Routes) {
  const calls: Array<{ url: string; method: string }> = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    const route = routes[new URL(url).pathname];
    if (route === undefined) return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
    const r = typeof route === "function" ? route({ url }) : route;
    if (r.throw === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    if (r.throw === "network") throw new TypeError("fetch failed");
    return new Response(r.text ?? JSON.stringify(r.body ?? null), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { impl, calls };
}
