import { encodeAbiParameters } from "viem";
import { EvmRpcClient } from "../adapters/evm.js";
import { RestClient } from "../adapters/rest.js";
import { EvidenceLog } from "../core/evidence.js";
import { encodeCrossVmCall } from "../domain/calldata.js";
import { runDryRun } from "../domain/dryrun.js";
import { inspectTransaction } from "../domain/inspect.js";
import { resolveNetwork } from "../domain/networks.js";
import { collectSnapshot, evaluateReadiness, type ReadinessInput } from "../domain/readiness.js";
import {
  fakeFetch,
  fixture,
  mainnetRoutes,
  rpcErr,
  rpcOk,
  testnetRoutes,
  type Routes,
} from "./fixture-network.js";

export interface LabResult {
  id: string;
  title: string;
  source: "fixture" | "live-read-only";
  expected: string;
  observed: string;
  status: "pass" | "fail" | "skipped";
  evidenceIds: string[];
  evidenceNote: string;
}

export interface Scenario {
  id: string;
  title: string;
  expected: string;
  evidenceNote: string;
  run(): Promise<{ observed: string; ok: boolean | "skip"; evidenceIds?: string[] }>;
}

const TARGET = "qor14hj2tavq8fpesdwxxcu44rty3hh90vhujrvcmstl4zr3txmfvw9s93uuqt";
const DUMMY = "qor1" + "q".repeat(58);
const FROM = "0x0000000000000000000000000000000000000001";
const EVM_HASH = "0xabdf72563709521d791b6448e96352d88e3074a3b632e7e377babc3f41eb756b";
const COSMOS_HASH = "AD4A611208D7FABD1516917457628C71564C9D8F95C3BD7C34739DC5673D8CD3";
const MSG_ID = "19d28beece81c4e35c61a1876cea205d";
const clone = <T>(x: unknown) => JSON.parse(JSON.stringify(x)) as T;
const errString = (s: string) => "0x08c379a0" + encodeAbiParameters([{ type: "string" }], [s]).slice(2);
const FIX = { timeoutMs: 500, maxRetries: 0, maxResponseBytes: 5_000_000, retryDelayMs: 0 };

async function readiness(net: "testnet" | "mainnet", routes: Routes, input: Partial<ReadinessInput> = {}) {
  const f = fakeFetch(routes);
  const ev = new EvidenceLog();
  const i: ReadinessInput = { targetVm: 1, ...input };
  const snap = await collectSnapshot(
    resolveNetwork(net),
    i,
    ev,
    { ...FIX, fetchImpl: f.impl },
    () => new Date("2026-12-01T00:00:00Z"),
  );
  const r = evaluateReadiness(snap, i);
  return { ...r, ids: ev.all().map((e) => e.id), find: (c: string) => r.findings.find((x) => x.code === c) };
}

const traceOff = (m: string) => rpcErr(-32601, `the method ${m} does not exist/is not available`);
const result = (f: string) => (fixture(f) as { result: unknown }).result;
const paramHash = (b: unknown) => String(((b as { params?: unknown[] })?.params ?? [])[0] ?? "");

function inspectRoutes(over: Routes = {}): Routes {
  return {
    "rpc:eth_getTransactionByHash": ({ body }) =>
      paramHash(body) === EVM_HASH ? rpcOk(result("testnet/evm-tx-crossvm.json")) : rpcOk(null),
    "rpc:eth_getTransactionReceipt": ({ body }) =>
      paramHash(body) === EVM_HASH ? rpcOk(result("testnet/evm-receipt-crossvm.json")) : rpcOk(null),
    "/cosmos/tx/v1beta1/txs": { body: fixture("testnet/cosmos-search-by-eth-hash.json") },
    [`/cosmos/tx/v1beta1/txs/${COSMOS_HASH}`]: { body: fixture("testnet/cosmos-tx-evm-crossvm.json") },
    [`/qorechain/crossvm/v1/message/${MSG_ID}`]: { body: { message: null, found: false } },
    "rpc:debug_traceTransaction": traceOff("debug_traceTransaction"),
    "rpc:trace_transaction": traceOff("trace_transaction"),
    "rpc:debug_traceCall": traceOff("debug_traceCall"),
    ...over,
  };
}
async function inspect(routes: Routes, hash = EVM_HASH) {
  const f = fakeFetch(routes);
  const ev = new EvidenceLog();
  const http = { ...FIX, fetchImpl: f.impl };
  const r = await inspectTransaction(hash, {
    rest: new RestClient("https://fixture.invalid", ev, http),
    evm: new EvmRpcClient("https://fixture.invalid", ev, http),
    evidence: ev,
    http,
  });
  return r;
}

const REC = "recorded from the live testnet on 2026-12-01 (fixtures/testnet)";
const RECM = "recorded from the live mainnet on 2026-12-01 (fixtures/mainnet)";
const SYN = "SYNTHETIC: hand-made failure case, not a chain observation";

export const FIXTURE_SCENARIOS: Scenario[] = [
  {
    id: "LAB-001",
    title:
      "Active testnet path with an allowlisted, pinned target is never reported READY without window/schema evidence",
    expected: "WARNING; precompile/module/breaker/allowlist/pin = pass",
    evidenceNote: REC,
    async run() {
      const r = await readiness("testnet", testnetRoutes(), { target: TARGET });
      const ok =
        r.readiness === "WARNING" &&
        [
          "PRECOMPILE_ACTIVE",
          "MODULE_ENABLED",
          "CROSSVM_MESSAGE_ENABLED",
          "TARGET_ALLOWLISTED",
          "TARGET_PIN_MATCH",
        ].every((c) => r.find(c)?.status === "pass");
      return { observed: `${r.readiness}`, ok, evidenceIds: r.ids };
    },
  },
  {
    id: "LAB-002",
    title: "Mainnet path is detected as unsupported",
    expected: "NOT_SUPPORTED; PRECOMPILE_INACTIVE and CROSSVM_MESSAGE_DISABLED",
    evidenceNote: RECM,
    async run() {
      const r = await readiness("mainnet", mainnetRoutes(), { target: TARGET });
      return {
        observed: `${r.readiness} (${r.find("PRECOMPILE_ACTIVE")?.errorCode}, ${r.find("CROSSVM_MESSAGE_ENABLED")?.errorCode})`,
        ok:
          r.readiness === "NOT_SUPPORTED" &&
          r.find("CROSSVM_MESSAGE_ENABLED")?.errorCode === "CROSSVM_MESSAGE_DISABLED",
        evidenceIds: r.ids,
      };
    },
  },
  {
    id: "LAB-003",
    title: "Precompile absent from active list",
    expected: "NOT_SUPPORTED",
    evidenceNote: SYN,
    async run() {
      const evm = clone<{ params: { active_static_precompiles: string[] } }>(
        fixture("testnet/evm-params.json"),
      );
      evm.params.active_static_precompiles = ["0x0000000000000000000000000000000000000a01"];
      const r = await readiness("testnet", testnetRoutes({ "/cosmos/evm/vm/v1/params": { body: evm } }));
      return { observed: r.readiness, ok: r.readiness === "NOT_SUPPORTED", evidenceIds: r.ids };
    },
  },
  {
    id: "LAB-004",
    title: "Module disabled flag",
    expected: "BLOCKED with CROSSVM_MODULE_DISABLED",
    evidenceNote: SYN,
    async run() {
      const cv = clone<{ enabled: boolean }>(fixture("testnet/crossvm-params.json"));
      cv.enabled = false;
      const r = await readiness("testnet", testnetRoutes({ "/qorechain/crossvm/v1/params": { body: cv } }));
      return {
        observed: `${r.readiness} ${r.find("MODULE_ENABLED")?.errorCode}`,
        ok: r.readiness === "BLOCKED" && r.find("MODULE_ENABLED")?.errorCode === "CROSSVM_MODULE_DISABLED",
        evidenceIds: r.ids,
      };
    },
  },
  {
    id: "LAB-005",
    title: "Circuit breaker lists MsgCrossVMCall on testnet",
    expected: "BLOCKED with CROSSVM_MESSAGE_DISABLED",
    evidenceNote: SYN,
    async run() {
      const r = await readiness(
        "testnet",
        testnetRoutes({
          "/cosmos/circuit/v1/disable_list": {
            body: { disabled_list: ["/qorechain.crossvm.v1.MsgCrossVMCall"] },
          },
        }),
      );
      return {
        observed: `${r.readiness} ${r.find("CROSSVM_MESSAGE_ENABLED")?.errorCode}`,
        ok: r.readiness === "BLOCKED",
        evidenceIds: r.ids,
      };
    },
  },
  {
    id: "LAB-006",
    title: "Target missing from the live allowlist",
    expected: "BLOCKED with TARGET_NOT_ALLOWLISTED",
    evidenceNote: REC,
    async run() {
      const r = await readiness("testnet", testnetRoutes(), { target: DUMMY });
      return {
        observed: `${r.readiness} ${r.find("TARGET_ALLOWLISTED")?.errorCode}`,
        ok: r.find("TARGET_ALLOWLISTED")?.errorCode === "TARGET_NOT_ALLOWLISTED",
        evidenceIds: r.ids,
      };
    },
  },
  {
    id: "LAB-007",
    title: "Target code differs from its governance pin",
    expected: "BLOCKED with TARGET_PIN_MISMATCH",
    evidenceNote: SYN,
    async run() {
      const info = clone<{ contract_info: { code_id: string } }>(fixture("testnet/wasm-contract-info.json"));
      info.contract_info.code_id = "999";
      const r = await readiness(
        "testnet",
        testnetRoutes({ [`/cosmwasm/wasm/v1/contract/${TARGET}`]: { body: info } }),
        { target: TARGET },
      );
      return {
        observed: `${r.readiness} ${r.find("TARGET_PIN_MATCH")?.errorCode}`,
        ok: r.find("TARGET_PIN_MATCH")?.errorCode === "TARGET_PIN_MISMATCH",
        evidenceIds: r.ids,
      };
    },
  },
  {
    id: "LAB-008",
    title: "Unavailable endpoints are UNKNOWN, never BLOCKED",
    expected: "UNKNOWN",
    evidenceNote: SYN,
    async run() {
      const r = await readiness(
        "testnet",
        testnetRoutes({
          "/cosmos/evm/vm/v1/params": { throw: "timeout" },
          "/qorechain/crossvm/v1/params": { status: 503, body: {} },
        }),
      );
      return { observed: r.readiness, ok: r.readiness === "UNKNOWN", evidenceIds: r.ids };
    },
  },
  {
    id: "LAB-009",
    title: "Malformed payload and invalid target VM are rejected before encoding",
    expected: "INVALID_PAYLOAD and INVALID_TARGET_VM",
    evidenceNote: "offline encoder test (no network)",
    async run() {
      const codes: string[] = [];
      for (const a of [
        { targetVm: 1, contract: DUMMY, payload: "nope" },
        { targetVm: 9, contract: DUMMY, payload: "{}" },
      ]) {
        try {
          encodeCrossVmCall(a);
        } catch (e) {
          codes.push((e as { code: string }).code);
        }
      }
      return { observed: codes.join(","), ok: codes.join(",") === "INVALID_PAYLOAD,INVALID_TARGET_VM" };
    },
  },
  {
    id: "LAB-010",
    title: "Target-level parse error is distinguished from a configuration failure",
    expected: "TARGET_EXECUTION_ERROR (heuristic)",
    evidenceNote: SYN,
    async run() {
      const reason = "Error parsing into type cw20_base::msg::ExecuteMsg: unknown variant `x`";
      const f = fakeFetch({ "rpc:eth_call": rpcErr(3, `execution reverted: ${reason}`, errString(reason)) });
      const ev = new EvidenceLog();
      const r = await runDryRun(
        { from: FROM, contract: DUMMY, payload: '{"x":1}' },
        new EvmRpcClient("https://fixture.invalid", ev, { ...FIX, fetchImpl: f.impl }),
      );
      const o = r.outcome;
      return {
        observed: o.kind === "reverted" ? `${o.classification}/${o.confidence}` : o.kind,
        ok: o.kind === "reverted" && o.classification === "TARGET_EXECUTION_ERROR",
        evidenceIds: r.evidenceIds,
      };
    },
  },
  {
    id: "LAB-011",
    title: "Empty eth_call return stays ambiguous (inactive precompile returns empty data)",
    expected: "empty-return-ambiguous",
    evidenceNote: SYN,
    async run() {
      const f = fakeFetch({ "rpc:eth_call": rpcOk("0x") });
      const r = await runDryRun(
        { from: FROM, contract: DUMMY, payload: '{"x":1}' },
        new EvmRpcClient("https://fixture.invalid", new EvidenceLog(), { ...FIX, fetchImpl: f.impl }),
      );
      return {
        observed: r.outcome.kind,
        ok: r.outcome.kind === "empty-return-ambiguous",
        evidenceIds: r.evidenceIds,
      };
    },
  },
  {
    id: "LAB-012",
    title: "Real EVM→Native transaction: exact correlation, sync model, no fabricated message record",
    expected: "success; in-transaction (sync); message not durable; exact evm↔cosmos edge",
    evidenceNote: "REAL testnet tx " + EVM_HASH + " (recorded 2026-12-01)",
    async run() {
      const r = await inspect(inspectRoutes());
      const ok =
        r.status === "success" &&
        r.executionModel.value === "in-transaction (sync)" &&
        r.messages[0]?.state === "not_found_or_pruned" &&
        r.correlations.some((c) => c.relation === "evm_tx_is_cosmos_tx" && c.confidence === "exact");
      return {
        observed: `${r.status}; ${r.executionModel.value}; message ${r.messages[0]?.state}`,
        ok,
        evidenceIds: r.evidenceIds,
      };
    },
  },
  {
    id: "LAB-013",
    title: "Async lifecycle statuses are read from the record (pending/executed/failed/timed_out)",
    expected: "each status echoed; model queued (async)",
    evidenceNote: SYN,
    async run() {
      const seen: string[] = [];
      for (const s of ["pending", "executed", "failed", "timed_out"]) {
        const r = await inspect(
          inspectRoutes({
            "rpc:eth_getTransactionByHash": rpcOk(null),
            "rpc:eth_getTransactionReceipt": rpcOk(null),
            [`/cosmos/tx/v1beta1/txs/${COSMOS_HASH}`]: {
              body: {
                tx_response: {
                  height: "1",
                  txhash: COSMOS_HASH,
                  code: 0,
                  events: [{ type: "crossvm_request", attributes: [{ key: "message_id", value: MSG_ID }] }],
                },
              },
            },
            [`/qorechain/crossvm/v1/message/${MSG_ID}`]: {
              body: { found: true, message: { id: MSG_ID, status: s } },
            },
          }),
          COSMOS_HASH,
        );
        seen.push(`${r.messages[0]?.record?.status}/${r.executionModel.value}`);
      }
      return {
        observed: seen.join(", "),
        ok: seen.every((x, i) => x === `${["pending", "executed", "failed", "timed_out"][i]}/queued (async)`),
      };
    },
  },
  {
    id: "LAB-014",
    title: "Unknown transaction is not_found; trace methods reported unavailable, no call tree invented",
    expected: "not_found; 3 trace methods unavailable",
    evidenceNote: "fixture responses mirroring live behaviour",
    async run() {
      const r = await inspect(
        inspectRoutes({
          "/cosmos/tx/v1beta1/txs": { body: { tx_responses: [], total: "0" } },
          [`/cosmos/tx/v1beta1/txs/${"AB".repeat(32)}`]: {
            status: 404,
            body: { code: 5, message: "tx not found" },
          },
        }),
        "0x" + "ab".repeat(32),
      );
      return {
        observed: `${r.status}; traces available: ${r.traces.filter((t) => t.available).length}`,
        ok: r.status === "not_found" && r.traces.every((t) => !t.available),
        evidenceIds: r.evidenceIds,
      };
    },
  },
];

export async function runLab(scenarios: Scenario[], source: LabResult["source"]): Promise<LabResult[]> {
  const out: LabResult[] = [];
  for (const s of scenarios) {
    try {
      const r = await s.run();
      out.push({
        id: s.id,
        title: s.title,
        source,
        expected: s.expected,
        observed: r.observed,
        status: r.ok === "skip" ? "skipped" : r.ok ? "pass" : "fail",
        evidenceIds: r.evidenceIds ?? [],
        evidenceNote: s.evidenceNote,
      });
    } catch (e) {
      out.push({
        id: s.id,
        title: s.title,
        source,
        expected: s.expected,
        observed: `scenario threw: ${e instanceof Error ? e.message : String(e)}`,
        status: "fail",
        evidenceIds: [],
        evidenceNote: s.evidenceNote,
      });
    }
  }
  return out;
}
