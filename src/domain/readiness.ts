import { parseEvmWindow, toQorAddress, type EvmWindow } from "@qorechain/evm";
import { RestClient, type Observed } from "../adapters/rest.js";
import { EvmRpcClient } from "../adapters/evm.js";
import { requestJson, type HttpOptions } from "../core/http.js";
import { EvidenceLog } from "../core/evidence.js";
import { InputError } from "../core/errors.js";
import type { NetworkConfig } from "./networks.js";
import {
  isAllowlisted,
  findPin,
  CROSSVM_PRECOMPILE,
  normalizeCosmwasmTarget,
  normalizeEvmAddress,
  sameEvmAddress,
  isQorAddress,
} from "./targets.js";
import { summarize, type Finding, type Readiness } from "./findings.js";
import type { CrossvmParams, EvmParams } from "../schemas/rest.js";

export const MSG_CROSSVM_CALL = "/qorechain.crossvm.v1.MsgCrossVMCall";

export interface ReadinessInput {
  /** 1 = CosmWasm (the only lane QoreTrail supports in the MVP). */
  targetVm: number;
  target?: string | undefined;
  /** EOA/caller: 0x or qor1 address, used to read the EVM authorisation window. Optional. */
  caller?: string | undefined;
  /** Helper contract that makes the call, if any (must be admitted by a scoped window). */
  viaContract?: string | undefined;
  allowIdentityOverride?: boolean | undefined;
  /** `status`: evaluate the network only; no target/caller warnings. */
  networkOnly?: boolean | undefined;
}

export interface Snapshot {
  network: NetworkConfig;
  observedAt: string;
  cosmosChainId?: string;
  evmChainId?: number;
  restHeight?: string;
  evmBlock?: string;
  identity: {
    rest: Observed<{ chainId: string; height: string }>;
    evm: Awaited<ReturnType<EvmRpcClient["chainId"]>>;
  };
  evmParams: Observed<EvmParams>;
  crossvm: Observed<CrossvmParams>;
  circuit: Observed<{ disabled_list: string[] }>;
  pinCheck?: { codeId: Observed<string>; historyLen: Observed<number> };
  window?: { address: string; result: Observed<EvmWindow> };
}

async function fetchWindow(
  rest: string,
  qorAddress: string,
  ev: EvidenceLog,
  http: HttpOptions,
): Promise<Observed<EvmWindow>> {
  const r = await requestJson(ev, http, {
    sourceType: "rest",
    baseUrl: rest,
    route: `/qorechain/pqc/v1/evm_window/${encodeURIComponent(qorAddress)}`,
  });
  if (r.kind === "unavailable") return { status: "unavailable", reason: r.message, evidenceId: r.evidenceId };
  if (r.kind === "http-error")
    return { status: "http-error", httpStatus: r.status, evidenceId: r.evidenceId };
  // parseEvmWindow() maps any garbage to found:false; require a real window envelope first (fail closed).
  const b = r.body as Record<string, unknown> | null;
  if (!b || typeof b !== "object" || typeof b["found"] !== "boolean") {
    return {
      status: "unrecognized",
      reason: "response has no boolean `found` field",
      evidenceId: r.evidenceId,
    };
  }
  try {
    return { status: "ok", value: parseEvmWindow(r.body), evidenceId: r.evidenceId };
  } catch (e) {
    return {
      status: "unrecognized",
      reason: e instanceof Error ? e.message : String(e),
      evidenceId: r.evidenceId,
    };
  }
}

/** Gather live facts. Read-only GETs and read-only JSON-RPC only. */
export async function collectSnapshot(
  network: NetworkConfig,
  input: ReadinessInput,
  evidence: EvidenceLog,
  http: HttpOptions,
  now: () => Date = () => new Date(),
): Promise<Snapshot> {
  const rest = new RestClient(network.rest, evidence, http);
  const evm = new EvmRpcClient(network.evmRpc, evidence, http);
  const [restBlock, evmChain, evmBlock, evmParams, crossvm, circuit] = await Promise.all([
    rest.latestBlock(),
    evm.chainId(),
    evm.blockNumber(),
    rest.evmParams(),
    rest.crossvmParams(),
    rest.circuitDisableList(),
  ]);
  const snap: Snapshot = {
    network,
    observedAt: now().toISOString(),
    identity: {
      rest:
        restBlock.status === "ok"
          ? {
              status: "ok",
              value: {
                chainId: restBlock.value.block.header.chain_id,
                height: restBlock.value.block.header.height,
              },
              evidenceId: restBlock.evidenceId,
            }
          : restBlock,
      evm: evmChain,
    },
    evmParams,
    crossvm,
    circuit,
  };
  if (restBlock.status === "ok") {
    snap.cosmosChainId = restBlock.value.block.header.chain_id;
    snap.restHeight = restBlock.value.block.header.height;
  }
  if (evmChain.status === "ok") snap.evmChainId = evmChain.value;
  if (evmBlock.status === "ok") snap.evmBlock = evmBlock.value.toString();

  if (input.target && crossvm.status === "ok") {
    const pin = findPin(crossvm.value, input.target);
    if (pin) {
      const [info, hist] = await Promise.all([
        rest.contractInfo(input.target),
        rest.contractHistory(input.target),
      ]);
      snap.pinCheck = {
        codeId:
          info.status === "ok"
            ? { status: "ok", value: info.value.contract_info.code_id, evidenceId: info.evidenceId }
            : info,
        historyLen:
          hist.status === "ok"
            ? { status: "ok", value: hist.value.entries.length, evidenceId: hist.evidenceId }
            : hist,
      };
    }
  }
  if (input.caller) {
    const qor = isQorAddress(input.caller) ? input.caller : toQorAddress(normalizeEvmAddress(input.caller));
    snap.window = { address: qor, result: await fetchWindow(network.rest, qor, evidence, http) };
  }
  return snap;
}

const why = (o: Observed<unknown>): string =>
  o.status === "unavailable"
    ? `endpoint unavailable (${o.reason})`
    : o.status === "http-error"
      ? `HTTP ${o.httpStatus}`
      : o.status === "unrecognized"
        ? `response schema not recognised (${o.reason})`
        : "ok";

/** Pure function: deterministic given a snapshot. All status logic lives here and is unit-tested. */
export function evaluateReadiness(
  snap: Snapshot,
  input: ReadinessInput,
): { findings: Finding[]; readiness: Readiness } {
  const f: Finding[] = [];
  const ids = (...o: Array<Observed<unknown> | undefined>) =>
    o.filter((x): x is Observed<unknown> => !!x).map((x) => x.evidenceId);

  // 1. Identity (fail closed)
  const expectedCosmos = snap.network.cosmosChainId;
  const expectedEvm = snap.network.evmChainId;
  const restId = snap.identity.rest;
  const evmId = snap.identity.evm;
  const identityIds = [restId.evidenceId, evmId.evidenceId];
  if (restId.status !== "ok" || evmId.status !== "ok") {
    f.push({
      code: "NETWORK_IDENTITY",
      status: "unknown",
      severity: "high",
      required: true,
      title: "Network identity could not be verified",
      detail: `REST: ${restId.status === "ok" ? "ok" : why(restId)}; EVM RPC: ${evmId.status === "ok" ? "ok" : evmId.status === "rpc-error" ? evmId.message : evmId.reason}. Results from this endpoint set are not trusted.`,
      evidenceIds: identityIds,
    });
  } else if (restId.value.chainId !== expectedCosmos || evmId.value !== expectedEvm) {
    const override = input.allowIdentityOverride === true;
    f.push({
      code: "NETWORK_IDENTITY",
      status: override ? "warning" : "fail",
      errorCode: "NETWORK_IDENTITY_MISMATCH",
      severity: "high",
      required: true,
      title: "Endpoint identity does not match the selected network",
      detail: `Expected ${expectedCosmos} / EVM ${expectedEvm}; observed ${restId.value.chainId} / EVM ${evmId.value}. Never combine endpoints from different networks.`,
      remediation:
        "Use consistent endpoints for one network, or pass --allow-identity-override if you really mean a custom network.",
      evidenceIds: identityIds,
    });
  } else {
    f.push({
      code: "NETWORK_IDENTITY",
      status: "pass",
      severity: "info",
      required: true,
      title: "Network identity verified",
      detail: `${restId.value.chainId} (EVM chain ${evmId.value}) at height ${restId.value.height}.`,
      evidenceIds: identityIds,
    });
  }

  // 2. Selected path
  if (input.targetVm !== 1) {
    f.push({
      code: "PATH_SUPPORTED",
      status: "unsupported",
      errorCode: "INVALID_TARGET_VM",
      severity: "high",
      required: true,
      title: `Target VM ${input.targetVm} is not supported by QoreTrail's MVP`,
      detail:
        input.targetVm === 2
          ? "EVM-to-SVM is described in the current docs for testnet, but QoreTrail has no separate verified flow for it, and the public core interface file lists targetVM 2 as reserved. Not marked supported."
          : "Only targetVM 1 (QoreChain Native / CosmWasm) is a documented lane for the 0x0901 precompile.",
      evidenceIds: [],
    });
  }

  // 3. Precompile active
  if (snap.evmParams.status !== "ok") {
    f.push({
      code: "PRECOMPILE_ACTIVE",
      status: "unknown",
      severity: "high",
      required: true,
      title: "CrossVM precompile state unknown",
      detail: `Could not read active_static_precompiles: ${why(snap.evmParams)}.`,
      evidenceIds: ids(snap.evmParams),
    });
  } else {
    const active = snap.evmParams.value.params.active_static_precompiles.some((a) =>
      sameEvmAddress(a, CROSSVM_PRECOMPILE),
    );
    f.push(
      active
        ? {
            code: "PRECOMPILE_ACTIVE",
            status: "pass",
            severity: "info",
            required: true,
            title: "CrossVM precompile 0x…0901 is active",
            detail: "Present in active_static_precompiles.",
            evidenceIds: ids(snap.evmParams),
          }
        : {
            code: "PRECOMPILE_ACTIVE",
            status: "fail",
            errorCode: "PRECOMPILE_INACTIVE",
            severity: "high",
            required: true,
            title: "CrossVM precompile 0x…0901 is NOT active on this network",
            detail:
              "Absent from active_static_precompiles. A call to an inactive precompile address returns empty data rather than reverting, so it can look like success.",
            remediation:
              "Use a network where governance has activated the precompile (currently the documented testnet).",
            evidenceIds: ids(snap.evmParams),
          },
    );
  }

  // 4. Module enabled + 5. circuit breaker + 6. allowlist
  if (snap.crossvm.status !== "ok") {
    f.push({
      code: "MODULE_ENABLED",
      status: "unknown",
      severity: "high",
      required: true,
      title: "CrossVM module state unknown",
      detail: `Could not read x/crossvm params: ${why(snap.crossvm)}.`,
      evidenceIds: ids(snap.crossvm),
    });
  } else {
    f.push(
      snap.crossvm.value.enabled
        ? {
            code: "MODULE_ENABLED",
            status: "pass",
            severity: "info",
            required: true,
            title: "CrossVM module enabled",
            detail: "params.enabled = true.",
            evidenceIds: ids(snap.crossvm),
          }
        : {
            code: "MODULE_ENABLED",
            status: "fail",
            errorCode: "CROSSVM_MODULE_DISABLED",
            severity: "high",
            required: true,
            title: "CrossVM module disabled",
            detail: "params.enabled = false.",
            remediation: "Governance must re-enable the module.",
            evidenceIds: ids(snap.crossvm),
          },
    );
  }

  if (snap.circuit.status !== "ok") {
    f.push({
      code: "CROSSVM_MESSAGE_ENABLED",
      status: "unknown",
      severity: "high",
      required: true,
      title: "Circuit-breaker state unknown",
      detail: `Could not read the disable list: ${why(snap.circuit)}. A missing list is not treated as an empty list.`,
      evidenceIds: ids(snap.circuit),
    });
  } else {
    const disabled = snap.circuit.value.disabled_list.includes(MSG_CROSSVM_CALL);
    f.push(
      disabled
        ? {
            code: "CROSSVM_MESSAGE_ENABLED",
            status: "fail",
            errorCode: "CROSSVM_MESSAGE_DISABLED",
            severity: "high",
            required: true,
            title: "MsgCrossVMCall is disabled by the circuit breaker",
            detail: `${MSG_CROSSVM_CALL} is in the disable list. The module "enabled" flag is a separate check.`,
            remediation: "Wait for governance/circuit-breaker reset.",
            evidenceIds: ids(snap.circuit),
          }
        : {
            code: "CROSSVM_MESSAGE_ENABLED",
            status: "pass",
            severity: "info",
            required: true,
            title: "MsgCrossVMCall not in the circuit-breaker disable list",
            detail: `${snap.circuit.value.disabled_list.length} message type(s) disabled; ${MSG_CROSSVM_CALL} is not among them.`,
            evidenceIds: ids(snap.circuit),
          },
    );
  }

  if (snap.crossvm.status === "ok") {
    const n = snap.crossvm.value.bridge_allowed_targets.length;
    f.push({
      code: "ALLOWLIST_STATE",
      status: n > 0 ? "pass" : "fail",
      ...(n > 0 ? {} : { errorCode: "TARGET_NOT_ALLOWLISTED" as const }),
      severity: n > 0 ? "info" : "high",
      required: true,
      title: n > 0 ? `Allowlist has ${n} entr${n === 1 ? "y" : "ies"}` : "Allowlist is empty (bridge shut)",
      detail:
        n > 0
          ? "A non-empty allowlist alone does not prove the whole path works."
          : "An empty bridge_allowed_targets keeps the bridge shut.",
      evidenceIds: ids(snap.crossvm),
    });
  }

  // 7. Target
  if (input.target && input.targetVm === 1) {
    const target = normalizeCosmwasmTarget(input.target);
    if (snap.crossvm.status !== "ok") {
      f.push({
        code: "TARGET_ALLOWLISTED",
        status: "unknown",
        severity: "high",
        required: true,
        title: "Target allowlist membership unknown",
        detail: `Allowlist unavailable: ${why(snap.crossvm)}.`,
        evidenceIds: ids(snap.crossvm),
      });
    } else if (!isAllowlisted(snap.crossvm.value, target)) {
      f.push({
        code: "TARGET_ALLOWLISTED",
        status: "fail",
        errorCode: "TARGET_NOT_ALLOWLISTED",
        severity: "high",
        required: true,
        title: "Target is not in the live allowlist",
        detail: `"cosmwasm:${target}" is absent from bridge_allowed_targets.`,
        remediation:
          "A governance proposal must add the contract (and an optional pin). QoreTrail never submits proposals.",
        evidenceIds: ids(snap.crossvm),
      });
    } else {
      f.push({
        code: "TARGET_ALLOWLISTED",
        status: "pass",
        severity: "info",
        required: true,
        title: "Target is allowlisted",
        detail: `"cosmwasm:${target}" is in bridge_allowed_targets.`,
        evidenceIds: ids(snap.crossvm),
      });
      const pin = findPin(snap.crossvm.value, target);
      if (!pin) {
        f.push({
          code: "TARGET_PIN",
          status: "warning",
          severity: "low",
          required: false,
          title: "Target has no pin",
          detail:
            "No bridge_target_pins entry. An unpinned target is allowed only if the contract has no admin.",
          evidenceIds: ids(snap.crossvm),
        });
      } else if (!snap.pinCheck) {
        f.push({
          code: "TARGET_PIN_MATCH",
          status: "unknown",
          severity: "medium",
          required: false,
          title: "Pin present but not verified",
          detail: `Pin: code_id ${pin.code_id ?? "?"}, history_len ${pin.history_len ?? "?"}.`,
          evidenceIds: ids(snap.crossvm),
        });
      } else {
        const { codeId, historyLen } = snap.pinCheck;
        if (codeId.status !== "ok" || historyLen.status !== "ok") {
          f.push({
            code: "TARGET_PIN_MATCH",
            status: "unknown",
            severity: "medium",
            required: false,
            title: "Pin could not be verified",
            detail: `Contract info/history unavailable (${codeId.status !== "ok" ? why(codeId) : why(historyLen)}). Pin: code_id ${pin.code_id}, history_len ${pin.history_len}.`,
            evidenceIds: ids(snap.crossvm, codeId, historyLen),
          });
        } else if (pin.code_id !== undefined && pin.code_id !== codeId.value) {
          f.push({
            code: "TARGET_PIN_MATCH",
            status: "fail",
            errorCode: "TARGET_PIN_MISMATCH",
            severity: "high",
            required: true,
            title: "Target code no longer matches its pin",
            detail: `Pinned code_id ${pin.code_id}, live code_id ${codeId.value}. The bridge refuses a target whose code differs from its pin.`,
            remediation: "Governance must re-pin the target, or use the pinned code.",
            evidenceIds: ids(snap.crossvm, codeId),
          });
        } else if (pin.history_len !== undefined && pin.history_len !== String(historyLen.value)) {
          f.push({
            code: "TARGET_PIN_MATCH",
            status: "warning",
            severity: "medium",
            required: false,
            title: "Pinned history length differs from live history",
            detail: `Pin history_len ${pin.history_len}, live code-history entries ${historyLen.value}. (INFERRED: history_len counts contract code-history entries.)`,
            evidenceIds: ids(snap.crossvm, historyLen),
          });
        } else {
          f.push({
            code: "TARGET_PIN_MATCH",
            status: "pass",
            severity: "info",
            required: false,
            title: "Target matches its pin",
            detail: `code_id ${codeId.value} and ${historyLen.value} history entr${historyLen.value === 1 ? "y" : "ies"} match the pin. (Pin semantics for history_len are INFERRED.)`,
            evidenceIds: ids(snap.crossvm, codeId, historyLen),
          });
        }
      }
    }
    f.push({
      code: "TARGET_SCHEMA",
      status: "warning",
      severity: "medium",
      required: false,
      title: "Target execute schema not validated",
      detail:
        "Allowlisting says nothing about which execute messages the contract accepts. Do not assume `{}` is valid (a published example is a CW20 parse error).",
      remediation: "Inspect the contract's execute schema before choosing a payload.",
      evidenceIds: [],
    });
  } else if (!input.target && !input.networkOnly) {
    f.push({
      code: "TARGET_ALLOWLISTED",
      status: "warning",
      severity: "low",
      required: false,
      title: "No target selected",
      detail: "Pass --contract to check a specific target.",
      evidenceIds: [],
    });
  }

  // 8. Caller authorisation window
  if (!input.caller && !input.networkOnly) {
    f.push({
      code: "CALLER_WINDOW",
      status: "warning",
      severity: "medium",
      required: false,
      title: "WINDOW_STATUS_NOT_CHECKED",
      detail:
        "An account sending a transaction to the precompile needs an open EVM authorisation window that admits 0x…0901 (and the calling helper contract, if any). Read-only eth_call needs none. Pass --caller to check.",
      evidenceIds: [],
    });
  } else if (snap.window) {
    const w = snap.window.result;
    const wid = ids(w);
    if (w.status !== "ok") {
      f.push({
        code: "CALLER_WINDOW",
        status: "unknown",
        severity: "medium",
        required: false,
        title: "Caller window state unknown",
        detail: `Could not read the window for ${snap.window.address}: ${why(w)}.`,
        evidenceIds: wid,
      });
    } else if (!w.value.found) {
      f.push({
        code: "CALLER_WINDOW",
        status: "fail",
        errorCode: "CALLER_WINDOW_REQUIRED",
        severity: "high",
        required: false,
        title: "No EVM window is open for the caller",
        detail: `${snap.window.address} has no stored EVM window; its EVM transactions are refused.`,
        remediation:
          "Open a scoped EVM window with the account's ML-DSA key whose allowed_targets includes the precompile (and any helper contract). QoreTrail never opens windows.",
        evidenceIds: wid,
      });
    } else if (!w.value.live) {
      f.push({
        code: "CALLER_WINDOW",
        status: "fail",
        errorCode: "CALLER_WINDOW_REQUIRED",
        severity: "high",
        required: false,
        title: "Caller's EVM window is expired or exhausted",
        detail: `Window stored but not live (remaining blocks ${w.value.remainingBlocks}, txs ${w.value.remainingTxs}).`,
        remediation: "Open a new window.",
        evidenceIds: wid,
      });
    } else if (w.value.nativeOnly) {
      f.push({
        code: "CALLER_WINDOW",
        status: "fail",
        errorCode: "CALLER_WINDOW_REQUIRED",
        severity: "high",
        required: false,
        title: "Caller's window admits plain native transfers only",
        detail: "nativeOnly = true; contract and precompile calls are refused.",
        remediation: "Open a non-native-only window.",
        evidenceIds: wid,
      });
    } else if (w.value.allowedTargets.length > 0) {
      const need = input.viaContract ? [input.viaContract] : [CROSSVM_PRECOMPILE];
      const missing = need.filter((n) => !w.value.allowedTargets.some((t) => sameEvmAddress(t, n)));
      f.push(
        missing.length === 0
          ? {
              code: "CALLER_WINDOW",
              status: "pass",
              severity: "info",
              required: false,
              title: "Caller window is live and admits the call target",
              detail: `Live window; allowed_targets include ${need.join(", ")}.`,
              evidenceIds: wid,
            }
          : {
              code: "CALLER_WINDOW",
              status: "fail",
              errorCode: "CALLER_WINDOW_REQUIRED",
              severity: "high",
              required: false,
              title: "Window allowed_targets does not admit the call",
              detail: `Missing from allowed_targets: ${missing.join(", ")}. The cross-VM bridge must be listed when an account calls it directly.`,
              remediation: "Open a window whose allowed_targets include it.",
              evidenceIds: wid,
            },
      );
    } else {
      f.push({
        code: "CALLER_WINDOW",
        status: "pass",
        severity: "info",
        required: false,
        title: "Caller window is live (no target restriction)",
        detail: "Live window with no allowed_targets list.",
        evidenceIds: wid,
      });
    }
  }

  // 9. Network-level doc/live consistency
  if (!snap.network.crossVmDocumentedAvailable && snap.evmParams.status === "ok") {
    const active = snap.evmParams.value.params.active_static_precompiles.some((a) =>
      sameEvmAddress(a, CROSSVM_PRECOMPILE),
    );
    if (active) {
      f.push({
        code: "NETWORK_PATH_SUPPORTED",
        status: "warning",
        severity: "medium",
        required: false,
        title: "Live state differs from documentation",
        detail:
          "Docs say CrossVM is unavailable on this network but the precompile is active. Live state wins; docs may be stale.",
        evidenceIds: ids(snap.evmParams),
      });
    }
  }

  return { findings: f, readiness: summarize(f) };
}

export function validateInput(input: ReadinessInput): void {
  if (!Number.isInteger(input.targetVm) || input.targetVm < 0 || input.targetVm > 255)
    throw new InputError("targetVm must be an integer 0-255.");
}
