import { EvmRpcClient } from "../adapters/evm.js";
import { RestClient } from "../adapters/rest.js";
import { InputError } from "../core/errors.js";
import type { EvidenceLog } from "../core/evidence.js";
import type { HttpOptions } from "../core/http.js";
import { runDryRun } from "../domain/dryrun.js";
import type { NetworkConfig } from "../domain/networks.js";
import { collectSnapshot, evaluateReadiness } from "../domain/readiness.js";
import { CROSSVM_PRECOMPILE, parseAllowlistEntry, sameEvmAddress } from "../domain/targets.js";
import type { Scenario } from "./scenarios.js";

/**
 * Opt-in live scenarios. Strictly read-only: GET requests, read-only JSON-RPC, and `eth_call`
 * against a made-up, non-allowlisted target (the bridge refuses it before any contract executes).
 * Mainnet is refused: CrossVM is documented as unavailable there and the agent rules forbid mainnet CrossVM tests.
 */
export function liveScenarios(network: NetworkConfig, evidence: EvidenceLog, http: HttpOptions): Scenario[] {
  if (network.alias === "mainnet")
    throw new InputError(
      "Live CrossVM tests are not run against mainnet (documented as unavailable). Use --network testnet.",
    );
  const rest = new RestClient(network.rest, evidence, http);
  const evm = new EvmRpcClient(network.evmRpc, evidence, http);
  const note = `live read-only observation of ${network.rest} / ${network.evmRpc}`;
  const dummy = "qor1" + "q".repeat(58);
  const ids = () => evidence.all().map((e) => e.id);
  return [
    {
      id: "LIVE-001",
      title: "Endpoint identity matches the selected network",
      expected: `${network.cosmosChainId} / EVM ${network.evmChainId}`,
      evidenceNote: note,
      async run() {
        const [b, c] = await Promise.all([rest.latestBlock(), evm.chainId()]);
        const a = b.status === "ok" ? b.value.block.header.chain_id : b.status;
        const e = c.status === "ok" ? c.value : c.status;
        return {
          observed: `${a} / EVM ${e}`,
          ok: a === network.cosmosChainId && e === network.evmChainId,
          evidenceIds: ids(),
        };
      },
    },
    {
      id: "LIVE-002",
      title: "Readiness inputs are readable and the path evaluates without UNKNOWN",
      expected: "readiness != UNKNOWN",
      evidenceNote: note,
      async run() {
        const i = { targetVm: 1 };
        const snap = await collectSnapshot(network, i, evidence, http);
        const r = evaluateReadiness(snap, i);
        return { observed: r.readiness, ok: r.readiness !== "UNKNOWN", evidenceIds: ids() };
      },
    },
    {
      id: "LIVE-003",
      title: "Every pinned allowlisted CosmWasm target still matches its pin",
      expected: "0 mismatches",
      evidenceNote: note,
      async run() {
        const p = await rest.crossvmParams();
        if (p.status !== "ok")
          return { observed: `params unavailable (${p.status})`, ok: false, evidenceIds: ids() };
        const bad: string[] = [];
        let checked = 0;
        for (const t of p.value.bridge_allowed_targets) {
          const parsed = parseAllowlistEntry(t);
          if (parsed.vm !== "cosmwasm") continue;
          const pin = p.value.bridge_target_pins?.find((x) => x.target === t);
          if (!pin?.code_id) continue;
          const info = await rest.contractInfo(parsed.address);
          checked++;
          if (info.status !== "ok" || info.value.contract_info.code_id !== pin.code_id)
            bad.push(parsed.address);
        }
        return {
          observed: `${checked} pin(s) checked, ${bad.length} mismatch(es)${bad.length ? `: ${bad.join(",")}` : ""}`,
          ok: bad.length === 0,
          evidenceIds: ids(),
        };
      },
    },
    {
      id: "LIVE-004",
      title: "Dry-run to a non-allowlisted dummy target is refused by the bridge (no contract executes)",
      expected: "reverted: TARGET_NOT_ALLOWLISTED (or empty-return if the precompile is inactive)",
      evidenceNote: note + "; eth_call only, from a dummy address, to a made-up target",
      async run() {
        const params = await rest.evmParams();
        const active =
          params.status === "ok" &&
          params.value.params.active_static_precompiles.some((a) => sameEvmAddress(a, CROSSVM_PRECOMPILE));
        if (params.status !== "ok")
          return { observed: "precompile state unknown; skipped", ok: "skip" as const, evidenceIds: ids() };
        const r = await runDryRun(
          {
            from: "0x0000000000000000000000000000000000000001",
            contract: dummy,
            payload: '{"qoretrail_probe":{}}',
          },
          evm,
        );
        const o = r.outcome;
        const observed =
          o.kind === "reverted" ? `reverted ${o.classification} (${o.confidence}): ${o.reason}` : o.kind;
        const ok = active
          ? o.kind === "reverted" && o.classification === "TARGET_NOT_ALLOWLISTED"
          : o.kind === "empty-return-ambiguous";
        return { observed, ok, evidenceIds: ids() };
      },
    },
    {
      id: "LIVE-005",
      title: "Trace capability probe is recorded (informational)",
      expected: "availability recorded per method",
      evidenceNote: note,
      async run() {
        const out: string[] = [];
        for (const m of ["debug_traceTransaction", "trace_transaction", "debug_traceCall"]) {
          const r = await evm.call(m, m === "debug_traceCall" ? [{}, "latest"] : ["0x" + "00".repeat(32)]);
          out.push(`${m}=${r.status === "ok" ? "available" : "unavailable"}`);
        }
        return { observed: out.join(", "), ok: true, evidenceIds: ids() };
      },
    },
    {
      id: "LIVE-006",
      title: "Message-by-id route answers with its documented envelope",
      expected: "found:false envelope for an unused id (HTTP 200)",
      evidenceNote: note,
      async run() {
        const r = await rest.message("0");
        return {
          observed: r.status === "ok" ? `found=${r.value.found}` : r.status,
          ok: r.status === "ok",
          evidenceIds: ids(),
        };
      },
    },
  ];
}
