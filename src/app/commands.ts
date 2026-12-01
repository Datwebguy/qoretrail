import { readFileSync } from "node:fs";
import { EvmRpcClient } from "../adapters/evm.js";
import { RestClient } from "../adapters/rest.js";
import { InputError } from "../core/errors.js";
import { EvidenceLog } from "../core/evidence.js";
import type { HttpOptions } from "../core/http.js";
import { packageVersion } from "../core/version.js";
import { encodeCrossVmCall } from "../domain/calldata.js";
import { runDryRun } from "../domain/dryrun.js";
import type { Finding } from "../domain/findings.js";
import { inspectTransaction } from "../domain/inspect.js";
import type { NetworkConfig } from "../domain/networks.js";
import {
  collectSnapshot,
  evaluateReadiness,
  type ReadinessInput,
  type Snapshot,
} from "../domain/readiness.js";
import { buildReport, networkSection, type Report } from "../domain/report.js";
import { parseAllowlistEntry } from "../domain/targets.js";
import { liveScenarios } from "../lab/live.js";
import { FIXTURE_SCENARIOS, runLab } from "../lab/scenarios.js";

export interface Ctx {
  network: NetworkConfig;
  http: HttpOptions;
  strict?: boolean;
  now?: () => Date;
}
const mk = (ctx: Ctx) => ({ evidence: new EvidenceLog(), now: ctx.now ?? (() => new Date()) });
const netOf = (ctx: Ctx, s?: Snapshot) =>
  networkSection(ctx.network, {
    cosmosChainId: s?.cosmosChainId,
    evmChainId: s?.evmChainId,
    height: s?.restHeight,
  });
const strictOpt = (ctx: Ctx) => (ctx.strict ? { strict: true } : {});

export function readPayload(o: { payload?: string | undefined; payloadFile?: string | undefined }): string {
  if (o.payload !== undefined && o.payloadFile !== undefined)
    throw new InputError("Use either --payload or --payload-file, not both.");
  if (o.payloadFile !== undefined) {
    try {
      return readFileSync(o.payloadFile, "utf8").trim();
    } catch (e) {
      throw new InputError(`Cannot read --payload-file: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (o.payload === undefined)
    throw new InputError("A payload is required: --payload '<json>' or --payload-file <path>.");
  return o.payload;
}

/** `status`: network identity and CrossVM readiness without a target. */
export async function cmdStatus(ctx: Ctx, input: Partial<ReadinessInput> = {}): Promise<Report> {
  const { evidence, now } = mk(ctx);
  const i: ReadinessInput = { targetVm: 1, networkOnly: true, ...input };
  const snap = await collectSnapshot(ctx.network, i, evidence, ctx.http, now);
  const { findings, readiness } = evaluateReadiness(snap, i);
  const extra: Finding[] = [];
  if (snap.crossvm.status === "ok") {
    const cw = snap.crossvm.value.bridge_allowed_targets.filter(
      (t) => parseAllowlistEntry(t).vm === "cosmwasm",
    ).length;
    const other = snap.crossvm.value.bridge_allowed_targets.length - cw;
    extra.push({
      code: "ALLOWLIST_COUNT",
      status: "pass",
      severity: "info",
      required: false,
      title: `Allowlist: ${cw} cosmwasm target(s), ${other} other`,
      detail: `${snap.crossvm.value.bridge_target_pins?.length ?? 0} pin(s). max_message_size ${snap.crossvm.value.max_message_size ?? "?"}, queue_timeout_blocks ${snap.crossvm.value.queue_timeout_blocks ?? "?"}, record_retention_blocks ${snap.crossvm.value.record_retention_blocks ?? "?"} (read live, never hardcoded).`,
      evidenceIds: [snap.crossvm.evidenceId],
    });
  }
  return buildReport({
    command: "status",
    mode: "live",
    version: packageVersion(),
    network: netOf(ctx, snap),
    readiness,
    findings: [...findings, ...extra],
    evidence: evidence.all(),
    ...strictOpt(ctx),
    now: now(),
  });
}

/** `check`: evaluate a proposed path and target. */
export async function cmdCheck(ctx: Ctx, input: ReadinessInput): Promise<Report> {
  const { evidence, now } = mk(ctx);
  const snap = await collectSnapshot(ctx.network, input, evidence, ctx.http, now);
  const { findings, readiness } = evaluateReadiness(snap, input);
  return buildReport({
    command: "check",
    mode: "live",
    version: packageVersion(),
    network: netOf(ctx, snap),
    readiness,
    findings,
    evidence: evidence.all(),
    ...strictOpt(ctx),
    now: now(),
  });
}

export interface TargetRow {
  entry: string;
  vm: string;
  address: string;
  pin?: { code_id?: string | undefined; history_len?: string | undefined };
  liveCodeId?: string;
  pinMatches?: boolean | "unknown";
}

/** `targets`: live allowlist and pins; optionally verify pins against live contract info. */
export async function cmdTargets(
  ctx: Ctx,
  opts: { verifyPins?: boolean },
): Promise<{ report: Report; targets: TargetRow[] }> {
  const { evidence, now } = mk(ctx);
  const rest = new RestClient(ctx.network.rest, evidence, ctx.http);
  const p = await rest.crossvmParams();
  const findings: Finding[] = [];
  const rows: TargetRow[] = [];
  if (p.status !== "ok") {
    findings.push({
      code: "ALLOWLIST_STATE",
      status: "unknown",
      severity: "high",
      required: true,
      title: "Allowlist unavailable",
      detail: `Could not read x/crossvm params (${p.status}). No list is assumed.`,
      evidenceIds: [p.evidenceId],
    });
  } else {
    for (const entry of p.value.bridge_allowed_targets) {
      const t = parseAllowlistEntry(entry);
      const pin = p.value.bridge_target_pins?.find((x) => x.target === entry);
      const row: TargetRow = {
        entry,
        vm: t.vm,
        address: t.address,
        ...(pin ? { pin: { code_id: pin.code_id, history_len: pin.history_len } } : {}),
      };
      if (opts.verifyPins && pin?.code_id && t.vm === "cosmwasm") {
        const info = await rest.contractInfo(t.address);
        if (info.status === "ok") {
          row.liveCodeId = info.value.contract_info.code_id;
          row.pinMatches = info.value.contract_info.code_id === pin.code_id;
        } else row.pinMatches = "unknown";
      }
      rows.push(row);
    }
    findings.push({
      code: "ALLOWLIST_STATE",
      status: rows.length > 0 ? "pass" : "fail",
      ...(rows.length > 0 ? {} : { errorCode: "TARGET_NOT_ALLOWLISTED" as const }),
      severity: rows.length > 0 ? "info" : "high",
      required: true,
      title: `${rows.length} allowlisted target(s)`,
      detail: "Read live from x/crossvm params; never from a bundled list.",
      evidenceIds: [p.evidenceId],
    });
    const otherVm = rows.filter((r) => r.vm !== "cosmwasm");
    if (otherVm.length > 0)
      findings.push({
        code: "TARGET_VM_UNSUPPORTED",
        status: "unsupported",
        severity: "low",
        required: false,
        title: `${otherVm.length} target(s) on a VM QoreTrail does not check`,
        detail: `${[...new Set(otherVm.map((r) => r.vm))].join(", ")}: listed as read from chain, but QoreTrail verifies only CosmWasm targets in this version. Their state is unknown (unsupported), not assumed valid.`,
        evidenceIds: [p.evidenceId],
      });
    for (const r of rows.filter((x) => x.pinMatches === false)) {
      findings.push({
        code: "TARGET_PIN_MATCH",
        status: "fail",
        errorCode: "TARGET_PIN_MISMATCH",
        severity: "high",
        required: true,
        title: `Pin mismatch: ${r.address}`,
        detail: `pin code_id ${r.pin?.code_id}, live ${r.liveCodeId}`,
        evidenceIds: evidence
          .all()
          .slice(-1)
          .map((e) => e.id),
      });
    }
  }
  const readiness = findings.some((f) => f.status === "fail")
    ? ("BLOCKED" as const)
    : findings.some((f) => f.status === "unknown")
      ? ("UNKNOWN" as const)
      : ("READY" as const);
  const report = buildReport({
    command: "targets",
    mode: "live",
    version: packageVersion(),
    network: netOf(ctx),
    readiness,
    findings,
    evidence: evidence.all(),
    ...strictOpt(ctx),
    now: now(),
  });
  return { report, targets: rows };
}

export function cmdEncode(
  ctx: Ctx,
  o: { targetVm: number; contract: string; payload: string; maxMessageSize?: number | undefined },
): Report {
  const enc = encodeCrossVmCall(o);
  const findings: Finding[] = [
    {
      code: "CALLDATA_ENCODED",
      status: "pass",
      severity: "info",
      required: true,
      title: "Calldata encoded (calldata only; nothing sent)",
      detail: `selector ${enc.selector}, to ${enc.to}, ${enc.payloadBytes} payload byte(s); documented precompile gas floor ${enc.documentedMinPrecompileGas}.`,
      evidenceIds: [],
    },
    ...enc.warnings.map((w, n) => ({
      code: `ENCODE_WARNING_${n + 1}`,
      status: "warning" as const,
      severity: "low" as const,
      required: false,
      title: "Warning",
      detail: w,
      evidenceIds: [],
    })),
  ];
  return buildReport({
    command: "encode",
    mode: "live",
    version: packageVersion(),
    network: netOf(ctx),
    findings,
    evidence: [],
    now: (ctx.now ?? (() => new Date()))(),
    ...strictOpt(ctx),
    extra: { encoded: enc as unknown as Record<string, unknown> },
  });
}

export async function cmdDryRun(
  ctx: Ctx,
  o: {
    from: string;
    contract: string;
    payload: string;
    targetVm: number;
    block?: string | undefined;
    skipPreflight?: boolean | undefined;
  },
): Promise<Report> {
  const { evidence, now } = mk(ctx);
  const input: ReadinessInput = { targetVm: o.targetVm, target: o.contract };
  const snap = await collectSnapshot(ctx.network, input, evidence, ctx.http, now);
  const pre = evaluateReadiness(snap, input);
  const findings = [...pre.findings];
  let readiness = pre.readiness;
  let dry: Report["dryRun"];
  const blocked =
    pre.readiness === "BLOCKED" || pre.readiness === "NOT_SUPPORTED" || pre.readiness === "UNKNOWN";
  if (blocked && !o.skipPreflight) {
    findings.push({
      code: "DRYRUN_SKIPPED",
      status: "warning",
      severity: "medium",
      required: false,
      title: "Dry-run not attempted",
      detail: `Preflight is ${pre.readiness}. QoreTrail validates the live allowlist before using the precompile path. Use --skip-preflight to simulate anyway.`,
      evidenceIds: [],
    });
  } else {
    const maxSize =
      snap.crossvm.status === "ok" && snap.crossvm.value.max_message_size
        ? Number(snap.crossvm.value.max_message_size)
        : undefined;
    const evm = new EvmRpcClient(ctx.network.evmRpc, evidence, ctx.http);
    const r = await runDryRun(
      {
        from: o.from,
        contract: o.contract,
        payload: o.payload,
        targetVm: o.targetVm,
        ...(o.block ? { blockTag: o.block } : {}),
        maxMessageSize: maxSize,
      },
      evm,
    );
    dry = r as unknown as Report["dryRun"];
    const out = r.outcome;
    findings.push(
      out.kind === "success"
        ? {
            code: "DRYRUN_RESULT",
            status: "pass",
            severity: "info",
            required: false,
            title: "Simulation succeeded (not persisted)",
            detail: `Returned ${out.resultBytes.length / 2 - 1} byte(s).${out.resultUtf8 ? ` UTF-8: ${out.resultUtf8.slice(0, 200)}` : ""} eth_call does not prove a state change.`,
            evidenceIds: r.evidenceIds,
          }
        : out.kind === "empty-return-ambiguous"
          ? {
              code: "DRYRUN_RESULT",
              status: "unknown",
              severity: "medium",
              required: false,
              title: "Empty return — ambiguous",
              detail: out.explanation,
              evidenceIds: r.evidenceIds,
            }
          : out.kind === "reverted"
            ? {
                code: "DRYRUN_RESULT",
                status: "fail",
                errorCode: out.classification,
                severity: "high",
                required: false,
                title: `Simulation reverted: ${out.classification}`,
                detail: `${out.reason} (classification confidence: ${out.confidence})`,
                evidenceIds: r.evidenceIds,
              }
            : {
                code: "DRYRUN_RESULT",
                status: "unknown",
                severity: "medium",
                required: false,
                title: out.kind === "rpc-error" ? "RPC error" : "RPC unavailable",
                detail: out.kind === "rpc-error" ? `${out.code}: ${out.message}` : out.reason,
                evidenceIds: r.evidenceIds,
              },
    );
    if (out.kind === "reverted")
      readiness = readiness === "READY" || readiness === "WARNING" ? "BLOCKED" : readiness;
  }
  return buildReport({
    command: "dry-run",
    // eth_call executes nothing on chain: the report is a simulation, never a live execution.
    mode: "simulation",
    version: packageVersion(),
    network: netOf(ctx, snap),
    readiness,
    findings,
    evidence: evidence.all(),
    ...strictOpt(ctx),
    now: now(),
    ...(dry ? { extra: { dryRun: dry } } : {}),
  });
}

export async function cmdInspect(
  ctx: Ctx,
  hash: string,
  o: { replay?: boolean; messageIds?: string[]; noTraceProbe?: boolean },
): Promise<Report> {
  const { evidence, now } = mk(ctx);
  const r = await inspectTransaction(
    hash,
    {
      rest: new RestClient(ctx.network.rest, evidence, ctx.http),
      evm: new EvmRpcClient(ctx.network.evmRpc, evidence, ctx.http),
      evidence,
      http: ctx.http,
    },
    { replayRevert: o.replay === true, probeTraces: o.noTraceProbe !== true, messageIds: o.messageIds ?? [] },
  );
  const findings: Finding[] = [];
  const ev = r.evidenceIds;
  findings.push(
    r.status === "not_found"
      ? {
          code: "TRANSACTION",
          status: "fail",
          errorCode: "TRANSACTION_NOT_FOUND",
          severity: "high",
          required: true,
          title: "Transaction not found on either lane",
          detail: "Neither EVM RPC nor the Cosmos REST API knows this hash.",
          evidenceIds: ev,
        }
      : r.status === "unknown"
        ? {
            code: "TRANSACTION",
            status: "unknown",
            severity: "high",
            required: true,
            title: "Transaction status unknown",
            detail: r.gaps.join(" ") || "Could not determine status.",
            evidenceIds: ev,
          }
        : {
            code: "TRANSACTION",
            status: "pass",
            severity: "info",
            required: true,
            title: `Transaction ${r.status}`,
            detail: `EVM: ${r.evm ? `${r.evm.status} in block ${r.evm.blockNumber ?? "?"}, gas ${r.evm.gasUsed ?? "?"}, ${r.evm.logs.length} log(s)` : "not on the EVM lane"}; Cosmos: ${r.cosmos ? `height ${r.cosmos.height}` : "not found / unavailable"}.`,
            evidenceIds: ev,
          },
  );
  findings.push({
    code: "EXECUTION_MODEL",
    status: r.executionModel.value === "unknown" ? "unknown" : "pass",
    severity: "info",
    required: false,
    title: `Execution model: ${r.executionModel.value}`,
    detail: r.executionModel.basis,
    evidenceIds: ev,
  });
  const so = r.storedOutcome;
  if (so) {
    const d = so.decode;
    const failedCheck = so.checks.find((c) => c.passed === false);
    const rv = so.revert;
    const reason = !rv
      ? undefined
      : rv.kind === "error_string"
        ? `Error("${rv.message}")`
        : rv.kind === "panic"
          ? `Panic(${rv.code})${rv.meaning ? `: ${rv.meaning}` : ""}`
          : rv.kind === "custom_error"
            ? rv.detail
            : rv.kind === "none"
              ? "no revert data returned"
              : `revert data could not be decoded (${rv.detail})`;
    findings.push(
      d.status !== "decoded"
        ? {
            code: "EXECUTION_OUTCOME",
            status: d.status === "absent" ? "warning" : "unknown",
            severity: "low",
            required: false,
            title:
              d.status === "absent"
                ? "No stored execution outcome"
                : "Stored execution outcome could not be decoded",
            detail: `${d.reason}. No revert reason is reported.`,
            evidenceIds: so.evidenceIds,
          }
        : !d.eth
          ? {
              code: "EXECUTION_OUTCOME",
              status: "warning",
              severity: "low",
              required: false,
              title: "Stored outcome has no EVM execution response",
              detail: `Message responses: ${d.msgResponses.map((m) => m.typeUrl).join(", ") || "(none)"}.`,
              evidenceIds: so.evidenceIds,
            }
          : failedCheck
            ? {
                code: "EXECUTION_OUTCOME",
                status: "fail",
                severity: "high",
                required: false,
                title: "Stored outcome does not match the EVM receipt",
                detail: `${failedCheck.name}: ${failedCheck.detail}. The decoded outcome is not trusted.`,
                evidenceIds: so.evidenceIds,
              }
            : {
                code: "EXECUTION_OUTCOME",
                status: "pass",
                severity: "info",
                required: false,
                title: d.eth.vmError
                  ? `Stored outcome: ${d.eth.vmError}`
                  : "Stored outcome: executed without a VM error",
                detail: `Decoded from the Cosmos transaction's stored MsgEthereumTxResponse (gas used ${d.eth.gasUsed ?? "unknown"}, ${d.eth.logCount} log(s)); matches the EVM receipt (${
                  so.checks
                    .filter((c) => c.passed === true)
                    .map((c) => c.name)
                    .join(", ") || "no comparable fields"
                }).${reason ? ` Revert reason: ${reason}.` : ""}`,
                evidenceIds: so.evidenceIds,
              },
    );
  }
  for (const m of r.messages) {
    findings.push({
      code: "MESSAGE_RECORD",
      status: m.state === "found" ? "pass" : m.state === "unavailable" ? "unknown" : "warning",
      ...(m.state === "not_found_or_pruned" ? { errorCode: "MESSAGE_NOT_FOUND_OR_PRUNED" as const } : {}),
      severity: "info",
      required: false,
      title: `Message ${m.id}: ${m.state}${m.record ? ` (${m.record.status})` : ""}`,
      detail: m.explanation,
      evidenceIds: m.evidenceIds,
    });
  }
  for (const g of r.gaps) {
    const trace = g.startsWith("TRACE_METHOD_UNAVAILABLE");
    findings.push({
      code: trace ? "TRACE_METHOD_UNAVAILABLE" : "GAP",
      status: "warning",
      ...(trace ? { errorCode: "TRACE_METHOD_UNAVAILABLE" as const } : {}),
      severity: "low",
      required: false,
      title: trace ? "No trace methods on this endpoint" : "Evidence gap",
      detail: g,
      evidenceIds: [],
    });
  }
  const readiness =
    r.status === "not_found"
      ? ("BLOCKED" as const)
      : r.status === "unknown"
        ? ("UNKNOWN" as const)
        : ("READY" as const);
  return buildReport({
    command: "inspect",
    mode: "live",
    version: packageVersion(),
    network: netOf(ctx),
    readiness,
    findings,
    evidence: evidence.all(),
    ...strictOpt(ctx),
    now: now(),
    limitations: r.limitations,
    extra: {
      transactions: [r as unknown as Record<string, unknown>],
      messages: r.messages as unknown as Array<Record<string, unknown>>,
      correlations: r.correlations as unknown as Array<Record<string, unknown>>,
    },
  });
}

export async function cmdTest(ctx: Ctx, o: { liveReadOnly?: boolean }): Promise<Report> {
  const evidence = new EvidenceLog();
  const now = ctx.now ?? (() => new Date());
  const results = o.liveReadOnly
    ? await runLab(liveScenarios(ctx.network, evidence, ctx.http), "live-read-only")
    : await runLab(FIXTURE_SCENARIOS, "fixture");
  const findings: Finding[] = results.map((t) => ({
    code: t.id,
    status:
      t.status === "pass"
        ? ("pass" as const)
        : t.status === "skipped"
          ? ("warning" as const)
          : ("fail" as const),
    severity: t.status === "fail" ? ("high" as const) : ("info" as const),
    required: true,
    title: t.title,
    detail: `expected: ${t.expected}; observed: ${t.observed}`,
    evidenceIds: t.evidenceIds,
  }));
  const readiness = findings.some((f) => f.status === "fail") ? ("BLOCKED" as const) : ("READY" as const);
  return buildReport({
    command: o.liveReadOnly ? "test --live-read-only" : "test",
    mode: o.liveReadOnly ? "live" : "fixture",
    version: packageVersion(),
    network: netOf(ctx),
    readiness,
    findings,
    evidence: evidence.all(),
    ...strictOpt(ctx),
    now: now(),
    extra: { tests: results as unknown as Array<Record<string, unknown>> },
    limitations: o.liveReadOnly
      ? []
      : [
          "Fixture mode: results come from recorded or synthetic fixtures, not the live network. Each scenario says which.",
        ],
  });
}
