import { writeFileSync } from "node:fs";
import { Command, InvalidArgumentError } from "commander";
import {
  cmdCheck,
  cmdDryRun,
  cmdEncode,
  cmdInspect,
  cmdStatus,
  cmdTargets,
  cmdTest,
  readPayload,
  type Ctx,
} from "../app/commands.js";
import { renderDashboard } from "../app/dashboard.js";
import { appendHistory, readHistory } from "../app/history.js";
import { renderHtml, renderText, sanitizeText } from "../app/render.js";
import { InputError, QoretrailError } from "../core/errors.js";
import { DEFAULT_HTTP, type HttpOptions } from "../core/http.js";
import { redact } from "../core/redact.js";
import { packageVersion } from "../core/version.js";
import { resolveNetwork } from "../domain/networks.js";
import { TransportEvidence } from "../evidence/transport.js";
import { sealFindings } from "../evidence/findings.js";
import { RunWriter } from "../evidence/run-dir.js";
import { randomBytes } from "node:crypto";
import { analyzeAgent } from "../agent/analyze.js";
import { readAgentSnapshot } from "../agent/chain.js";
import { sealAnalysis, toJson } from "../agent/evidence.js";
import { renderAnalysis } from "../agent/render.js";
import { readTxRecorded, sealPayment } from "../agent/payments.js";
import {
  EXPLORER_TX,
  agentPay,
  assertTestnet,
  deriveActors,
  linkAgent,
  loadKeys,
  registerPqKey,
  revokeAgent,
  sendQor,
  toUqor,
  uqorBalance,
  type TxContext,
} from "../agent/tx.js";
import { exitCodeForError, type Report } from "../domain/report.js";

export interface CliIo {
  out(s: string): void;
  err(s: string): void;
  /** test hook: inject a deterministic fetch (production never sets this) */
  fetchImpl?: typeof fetch;
  now?: () => Date;
}
let io: CliIo = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) };
let exitCode = 0;

interface GlobalOpts {
  network: string;
  rest?: string;
  rpc?: string;
  evmRpc?: string;
  json?: boolean;
  verbose?: boolean;
  history?: string;
  timeout: number;
  retries: number;
  strict?: boolean;
  node?: string;
  allowIdentityOverride?: boolean;
  evidenceDir?: string;
}

/** One CLI invocation runs one command, so one evidence session per process. */
let session: { sink: TransportEvidence; writer?: RunWriter } | undefined;

const int =
  (name: string, min: number, max: number) =>
  (v: string): number => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max)
      throw new InvalidArgumentError(`${name} must be an integer ${min}-${max}.`);
    return n;
  };
const envInt = (k: string, d: number): number => {
  const v = process.env[k];
  const n = v === undefined || v === "" ? d : Number(v);
  return Number.isFinite(n) ? n : d;
};

function makeCtx(g: GlobalOpts): Ctx {
  const useSecondNode = g.node === "2";
  if (g.node !== undefined && g.node !== "1" && g.node !== "2")
    throw new InputError("--node must be 1 (main) or 2 (second public testnet node).");
  const network = resolveNetwork(g.network, {
    rest: g.rest ?? process.env["QORETRAIL_REST_URL_OVERRIDE"],
    rpc: g.rpc,
    evmRpc: g.evmRpc,
    useSecondNode,
    allowIdentityOverride: g.allowIdentityOverride,
    hosted: process.env["QORETRAIL_HOSTED"] === "true",
  });
  const http: HttpOptions = {
    timeoutMs: g.timeout,
    maxRetries: g.retries,
    maxResponseBytes: envInt("QORETRAIL_MAX_RESPONSE_BYTES", DEFAULT_HTTP.maxResponseBytes),
    retryDelayMs: io.fetchImpl ? 0 : (DEFAULT_HTTP.retryDelayMs ?? 300),
    ...(io.fetchImpl ? { fetchImpl: io.fetchImpl } : {}),
    // Evidence v2 (Phase 2): in-memory only; not yet rendered or written to disk.
    // Chain ids here are the configured network, not yet bound to a verified identity record (Phase 3, F1).
    sink: newSession(g, network),
  };
  return { network, http, ...(g.strict ? { strict: true } : {}), ...(io.now ? { now: io.now } : {}) };
}

function newSession(
  g: GlobalOpts,
  network: { label: string; cosmosChainId: string; evmChainId: number; alias?: string },
) {
  const now = io.now ?? (() => new Date());
  const transport = io.fetchImpl ? ("fixture" as const) : ("network" as const);
  // Opt-in: persist the run (raw bytes, records, manifest). Off by default; nothing is written otherwise.
  const writer = g.evidenceDir
    ? new RunWriter(
        g.evidenceDir,
        `${now().toISOString().replace(/[-:.]/g, "").replace("T", "-").slice(0, 15)}-${randomBytes(4).toString("hex")}`,
        {
          tool: "qoretrail",
          version: packageVersion(),
          network: network.label,
          transport,
          startedAt: now().toISOString(),
        },
      )
    : undefined;
  const sink = new TransportEvidence({
    network: { label: network.label, cosmosChainId: network.cosmosChainId, evmChainId: network.evmChainId },
    clientVersion: packageVersion(),
    transport,
    ...(writer ? { writer } : {}),
    ...(io.now ? { now: io.now } : {}),
  });
  session = { sink, ...(writer ? { writer } : {}) };
  return sink;
}

/**
 * Seals findings and closes the run. Findings are sealed only when the whole run used one command
 * log: legacy ids (E1, E2, …) restart per log, and a wrong premise link is worse than none.
 */
function finishSession(reports: Report[], label?: string): void {
  if (!session) return;
  const now = (io.now ?? (() => new Date()))();
  const single = reports.length === 1 && session.sink.logCount() <= 1;
  const recs = single ? sealFindings(session.sink, reports[0]!.findings, now) : [];
  if (session.writer) {
    session.writer.close({
      command: label ?? reports.map((r) => r.command).join("+"),
      readiness: reports[0]?.readiness ?? null,
      records: session.sink.store.allRecords().length,
      findingRecords: recs.map((r) => r.id),
      ...(single
        ? {}
        : { findingsNotSealed: "run combines several commands; per-command sealing arrives with report v2" }),
      finishedAt: now.toISOString(),
    });
    io.err(`evidence run written: ${session.writer.dir}\n`);
  }
  session = undefined;
}

function emit(report: Report, g: GlobalOpts): void {
  finishSession([report]);
  if (g.history) appendHistory(g.history, report);
  if (g.verbose)
    for (const e of report.evidence)
      io.err(
        `evidence ${e.id} ${e.sourceType} ${e.endpoint}${e.methodOrRoute} ${e.outcome} ${e.observedAt}${e.rawExcerpt ? ` :: ${sanitizeText(redact(e.rawExcerpt.slice(0, 160)))}` : ""}\n`,
      );
  io.out((g.json ? JSON.stringify(report, null, 2) : renderText(report)) + "\n");
  exitCode = report.summary.exitCode;
}

async function main(argv: string[]): Promise<void> {
  const program = new Command();
  program
    .name("qoretrail")
    .description(
      "CrossVM preflight, test automation and execution diagnostics for QoreChain. Read-only: never signs or broadcasts.",
    )
    .version(packageVersion())
    .option("--network <testnet|mainnet>", "network preset", process.env["QORETRAIL_NETWORK"] ?? "testnet")
    .option("--rest <url>", "override REST (LCD) URL")
    .option("--rpc <url>", "override consensus RPC URL")
    .option("--evm-rpc <url>", "override EVM JSON-RPC URL")
    .option("--node <1|2>", "testnet node: 1 = main endpoints, 2 = second public node")
    .option("--json", "machine-readable JSON output (schema docs/report.schema.v1.json)")
    .option("--verbose", "print every evidence record (endpoint, outcome, excerpt) to stderr")
    .option(
      "--timeout <ms>",
      "per-request timeout in milliseconds",
      int("--timeout", 100, 120000),
      envInt("QORETRAIL_HTTP_TIMEOUT_MS", 10000),
    )
    .option(
      "--retries <n>",
      "bounded retries for idempotent reads (0-5)",
      int("--retries", 0, 5),
      envInt("QORETRAIL_MAX_RETRIES", 2),
    )
    .option(
      "--history <file.jsonl>",
      "append a one-line run summary to a local history file (optional; no raw responses stored)",
    )
    .option("--strict", "treat warnings as failures (exit 1)")
    .option(
      "--evidence-dir <dir>",
      "save this run's evidence (full raw responses, sealed records, manifest) under <dir>/runs/<run id>",
    )
    .option(
      "--allow-identity-override",
      "downgrade a chain-identity mismatch to a warning (custom networks only)",
    )
    .showHelpAfterError()
    .exitOverride();

  const g = (): GlobalOpts => program.opts<GlobalOpts>();

  program
    .command("status")
    .description("network identity and CrossVM readiness")
    .action(async () => {
      emit(await cmdStatus(makeCtx(g()), { allowIdentityOverride: g().allowIdentityOverride }), g());
    });

  const agent = program
    .command("agent")
    .description("analyse what an AI agent's on-chain permissions allow (read-only)");
  agent
    .command("inspect")
    .description("read an account's agent keys, spending rules and window live and compute the worst case")
    .argument("<address>", "the qor1… account that granted the agent its permissions")
    .action(async (address: string) => {
      const ctx = makeCtx(g());
      const sink = ctx.http.sink;
      if (!sink) throw new QoretrailError("INTERNAL", "evidence sink missing");
      const now = ctx.now ?? (() => new Date());
      const read = await readAgentSnapshot({
        rest: ctx.network.rest,
        address,
        sink,
        now,
        ...(ctx.http.fetchImpl ? { fetchImpl: ctx.http.fetchImpl } : {}),
      });
      const analysis = analyzeAgent(read.snapshot, now());
      const record = sealAnalysis(sink, analysis, read.recordIds, now());
      if (g().json)
        io.out(
          JSON.stringify(
            toJson({
              analysis,
              readNotes: read.notes,
              evidence: {
                observations: read.recordIds,
                analysisRecord: record.id,
                status: record.verification.status,
                class: record.class,
              },
            }),
            null,
            2,
          ) + "\n",
        );
      else
        io.out(
          renderAnalysis(analysis, {
            rest: ctx.network.rest,
            readNotes: read.notes,
            transportRecords: read.recordIds.length,
            analysisRecordId: record.id,
            analysisStatus: record.verification.status,
          }) + "\n",
        );
      finishSession([], "agent inspect");
      exitCode = 0;
    });

  // --- signing commands: testnet only, throwaway keys read from a private file ---
  const signing = () => {
    const ctx = makeCtx(g());
    const tc: TxContext = {
      rest: ctx.network.rest,
      rpc: ctx.network.consensusRpc,
      chainId: ctx.network.cosmosChainId,
    };
    assertTestnet(tc);
    return { ctx, tc };
  };
  const qorText = (n: bigint) =>
    `${(Number(n) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 })} QOR`;
  agent
    .command("keys")
    .description("show the testnet agent accounts and their balances (no secrets are printed)")
    .action(async () => {
      const { tc } = signing();
      const a = await deriveActors(loadKeys());
      for (const [name, addr] of [
        ["owner", a.owner.cosmos],
        ["gas wallet", a.gas.cosmos],
      ] as const)
        io.out(`${name.padEnd(11)} ${addr}  ${qorText(await uqorBalance(tc, addr))}\n`);
      io.out(`agent key   ed25519 ${a.agent.pkHex.slice(0, 16)}…\n`);
    });
  agent
    .command("register")
    .description("register an account's post-quantum (ML-DSA-87) key, once")
    .argument("<who>", "owner or gas")
    .action(async (who: string) => {
      if (who !== "owner" && who !== "gas") throw new InputError("register takes owner or gas.");
      const { tc } = signing();
      const a = await deriveActors(loadKeys());
      const acc = who === "owner" ? a.owner : a.gas;
      const r = await registerPqKey(tc, acc);
      io.out(
        r.already
          ? `${acc.cosmos}: key already registered\n`
          : r.tx?.code === 0
            ? `${acc.cosmos}: ML-DSA-87 key registered  ${EXPLORER_TX}${r.tx.hash}\n`
            : `REFUSED code ${r.tx?.code}: ${redact(r.tx?.rawLog ?? "")}\n`,
      );
      exitCode = r.already || r.tx?.code === 0 ? 0 : 1;
    });
  agent
    .command("fund")
    .description("send QOR from the owner to the gas wallet")
    .argument("<qor>", "amount in QOR")
    .action(async (qor: string) => {
      const { tc } = signing();
      const a = await deriveActors(loadKeys());
      const r = await sendQor(tc, a.owner, a.gas.cosmos, toUqor(qor));
      io.out(
        r.code === 0
          ? `sent ${qor} QOR to the gas wallet  ${EXPLORER_TX}${r.hash}\n`
          : `REFUSED code ${r.code}: ${redact(r.rawLog)}\n`,
      );
      exitCode = r.code === 0 ? 0 : 1;
    });
  agent
    .command("link")
    .description("link the agent key to the owner's account under chain-enforced limits")
    .requiredOption("--per-tx <qor>", "largest single payment, in QOR")
    .requiredOption("--daily <qor>", "largest total per UTC day, in QOR")
    .option("--hours <n>", "how long the link lasts (1 to 720)", "24")
    .option("--label <text>", "name shown on chain", "qoretrail-agent")
    .action(async (o: { perTx: string; daily: string; hours: string; label: string }) => {
      const { tc } = signing();
      const a = await deriveActors(loadKeys());
      const r = await linkAgent(tc, a, {
        perTxUqor: toUqor(o.perTx),
        dailyUqor: toUqor(o.daily),
        hours: Number(o.hours),
        label: o.label,
      });
      io.out(
        r.code === 0
          ? `agent linked: per payment ${o.perTx} QOR, per UTC day ${o.daily} QOR, ${o.hours} h  ${EXPLORER_TX}${r.hash}\n`
          : `REFUSED code ${r.code}: ${redact(r.rawLog)}\n`,
      );
      exitCode = r.code === 0 ? 0 : 1;
    });
  agent
    .command("pay")
    .description("the agent tries a payment from the owner's account; the chain decides")
    .argument("<to>", "recipient qor1… address")
    .argument("<qor>", "amount in QOR")
    .option("--memo <text>", "memo", "agent payment")
    .action(async (to: string, qor: string, o: { memo: string }) => {
      const { ctx, tc } = signing();
      const sink = ctx.http.sink;
      if (!sink) throw new QoretrailError("INTERNAL", "evidence sink missing");
      const now = ctx.now ?? (() => new Date());
      const a = await deriveActors(loadKeys());
      const ids: string[] = [];
      const p = await agentPay(tc, a, to, toUqor(qor), o.memo, (h) =>
        readTxRecorded(sink, tc.rest, h, ids, now, ctx.http.fetchImpl),
      );
      const rec = sealPayment(sink, p, ids, now());
      const line =
        p.outcome === "paid"
          ? `PAID ${qor} QOR -> ${to}`
          : p.outcome === "refused_in_block"
            ? `REFUSED BY THE CHAIN (in block): ${p.reason}`
            : p.outcome === "refused_before_inclusion"
              ? `REFUSED BEFORE INCLUSION: ${p.reason}`
              : `NOT COMPLETED: ${p.reason}`;
      io.out(
        `${line}\n${p.txHash ? `  ${EXPLORER_TX}${p.txHash}\n` : ""}  evidence ${rec.id} (${rec.class}, ${rec.verification.status})\n`,
      );
      finishSession([], "agent pay");
      exitCode = p.outcome === "paid" ? 0 : 1;
    });
  agent
    .command("revoke")
    .description("revoke the agent key")
    .action(async () => {
      const { tc } = signing();
      const a = await deriveActors(loadKeys());
      const r = await revokeAgent(tc, a);
      io.out(
        r.code === 0
          ? `agent revoked  ${EXPLORER_TX}${r.hash}\n`
          : `REFUSED code ${r.code}: ${redact(r.rawLog)}\n`,
      );
      exitCode = r.code === 0 ? 0 : 1;
    });

  program
    .command("targets")
    .description("list live allowlisted targets and pins")
    .option("--verify-pins", "compare each pin with the live contract code_id (extra requests)")
    .action(async (o: { verifyPins?: boolean }) => {
      const { report, targets } = await cmdTargets(makeCtx(g()), { verifyPins: o.verifyPins === true });
      if (g().json) {
        io.out(JSON.stringify({ ...report, targets }, null, 2) + "\n");
      } else {
        io.out(renderText(report) + "\n\n");
        for (const t of targets)
          io.out(
            `${t.vm.padEnd(9)} ${t.address}${t.pin ? `  pin code_id=${t.pin.code_id} history_len=${t.pin.history_len}` : "  (no pin)"}${t.pinMatches === undefined ? "" : t.pinMatches === true ? "  pin OK" : t.pinMatches === false ? `  PIN MISMATCH (live ${t.liveCodeId})` : "  pin unverified"}\n`,
          );
      }
      finishSession([report]);
      exitCode = report.summary.exitCode;
    });

  program
    .command("check")
    .description("evaluate a proposed CrossVM path and target")
    .requiredOption("--contract <qor1-address>", "CosmWasm target contract")
    .option("--source <evm>", "source VM (only evm is supported)", "evm")
    .option("--target <cosmwasm>", "target VM kind (cosmwasm = targetVM 1)", "cosmwasm")
    .option("--target-vm <n>", "numeric target VM (1 = CosmWasm)", int("--target-vm", 0, 255))
    .option("--caller <address>", "caller 0x or qor1 address, to read its EVM authorisation window")
    .option(
      "--via-contract <0x-address>",
      "helper contract that calls the precompile (must be admitted by a scoped window)",
    )
    .action(
      async (o: {
        contract: string;
        source: string;
        target: string;
        targetVm?: number;
        caller?: string;
        viaContract?: string;
      }) => {
        if (o.source !== "evm") throw new InputError("Only --source evm is supported.");
        const vm = o.targetVm ?? (o.target === "cosmwasm" ? 1 : o.target === "svm" ? 2 : -1);
        if (vm < 0) throw new InputError('--target must be "cosmwasm" (svm is reported as unsupported).');
        emit(
          await cmdCheck(makeCtx(g()), {
            targetVm: vm,
            target: o.contract,
            caller: o.caller,
            viaContract: o.viaContract,
            allowIdentityOverride: g().allowIdentityOverride,
          }),
          g(),
        );
      },
    );

  program
    .command("encode")
    .description("encode executeCrossVMCall calldata (calldata only; nothing is sent)")
    .requiredOption("--contract <qor1-address>", "CosmWasm target contract")
    .option("--target-vm <n>", "target VM (only 1 is supported)", int("--target-vm", 0, 255), 1)
    .option("--payload <json>", "execute message as JSON text")
    .option("--payload-file <path>", "file containing the execute message JSON")
    .action((o: { contract: string; targetVm: number; payload?: string; payloadFile?: string }) => {
      const report = cmdEncode(makeCtx(g()), {
        targetVm: o.targetVm,
        contract: o.contract,
        payload: readPayload(o),
      });
      if (g().json) io.out(JSON.stringify(report, null, 2) + "\n");
      else {
        const enc = report.encoded as { to: string; data: string; selector: string };
        io.out(
          `${renderText(report)}\n\nCALLDATA ONLY — not a transaction.\nto:   ${enc.to}\ndata: ${enc.data}\n`,
        );
      }
      finishSession([report]);
      exitCode = report.summary.exitCode;
    });

  program
    .command("dry-run")
    .description("explicit read-only eth_call simulation of a CrossVM call (never broadcasts)")
    .requiredOption("--from <0x-address>", "caller address for the simulation")
    .requiredOption("--contract <qor1-address>", "CosmWasm target contract")
    .option("--target-vm <n>", "target VM (only 1 is supported)", int("--target-vm", 0, 255), 1)
    .option("--payload <json>", "execute message as JSON text")
    .option("--payload-file <path>", "file containing the execute message JSON")
    .option("--block <tag>", "block tag", "latest")
    .option("--skip-preflight", "simulate even if preflight is blocked or unknown")
    .action(
      async (o: {
        from: string;
        contract: string;
        targetVm: number;
        payload?: string;
        payloadFile?: string;
        block: string;
        skipPreflight?: boolean;
      }) => {
        const ctx = makeCtx(g());
        if (ctx.network.alias === "mainnet")
          throw new InputError(
            "dry-run is not run against mainnet: CrossVM is documented as unavailable there.",
          );
        emit(
          await cmdDryRun(ctx, {
            from: o.from,
            contract: o.contract,
            payload: readPayload(o),
            targetVm: o.targetVm,
            block: o.block,
            skipPreflight: o.skipPreflight,
          }),
          g(),
        );
      },
    );

  program
    .command("inspect <hash>")
    .description("inspect a transaction by EVM (0x…) or Cosmos hash")
    .option(
      "--replay",
      "for a reverted EVM tx, replay it with eth_call at the previous block to read revert data",
    )
    .option("--message-id <id...>", "also look up these CrossVM message ids")
    .option("--no-trace-probe", "skip the trace-method capability probe")
    .action(async (hash: string, o: { replay?: boolean; messageId?: string[]; traceProbe: boolean }) => {
      emit(
        await cmdInspect(makeCtx(g()), hash, {
          replay: o.replay === true,
          messageIds: o.messageId ?? [],
          noTraceProbe: !o.traceProbe,
        }),
        g(),
      );
    });

  program
    .command("test")
    .description("run the CrossVM Test Lab (fixtures by default; --live-read-only for the testnet)")
    .option(
      "--live-read-only",
      "opt in to read-only checks against the live testnet (no signing, no broadcast)",
    )
    .action(async (o: { liveReadOnly?: boolean }) => {
      emit(await cmdTest(makeCtx(g()), { liveReadOnly: o.liveReadOnly === true }), g());
    });

  program
    .command("report")
    .description("write a JSON or HTML report")
    .option("--format <json|html>", "output format", "json")
    .option("--out <path>", "output file (stdout if omitted)")
    .option("--contract <qor1-address>", "include a target check")
    .option("--with-tests", "append the offline fixture Test Lab results")
    .action(async (o: { format: string; out?: string; contract?: string; withTests?: boolean }) => {
      if (o.format !== "json" && o.format !== "html") throw new InputError("--format must be json or html.");
      const ctx = makeCtx(g());
      const parts: Report[] = [];
      let report = o.contract
        ? await cmdCheck(ctx, { targetVm: 1, target: o.contract })
        : await cmdStatus(ctx);
      parts.push(report);
      if (o.withTests) {
        const t = await cmdTest(ctx, {});
        parts.push(t);
        report = {
          ...report,
          command: `${report.command}+test`,
          findings: [...report.findings, ...t.findings],
          tests: t.tests ?? [],
          evidence: [...report.evidence],
          limitations: [
            ...report.limitations,
            ...t.limitations.filter((l) => !report.limitations.includes(l)),
          ],
          summary: {
            ...report.summary,
            fail: report.summary.fail + t.summary.fail,
            pass: report.summary.pass + t.summary.pass,
            warning: report.summary.warning + t.summary.warning,
          },
        };
      }
      const body = o.format === "html" ? renderHtml(report) : JSON.stringify(report, null, 2) + "\n";
      if (o.out) writeFileSync(o.out, body, "utf8");
      else io.out(body);
      // Merged findings come from several logs; finishSession seals only single-command runs.
      finishSession(parts);
      io.err(`report: ${report.readiness ?? "n/a"} (exit ${report.summary.exitCode})\n`);
      exitCode = report.summary.exitCode;
    });

  program
    .command("dashboard")
    .description(
      "write a read-only, script-free HTML dashboard (overview, targets, test runs, transaction, evidence)",
    )
    .requiredOption("--out <path>", "output .html file")
    .option("--tx <hash>", "include a transaction view")
    .option("--with-tests", "include the offline fixture Test Lab")
    .option("--no-pins", "skip live pin verification")
    .action(async (o: { out: string; tx?: string; withTests?: boolean; pins: boolean }) => {
      const ctx = makeCtx(g());
      if (!o.out.endsWith(".html")) throw new InputError("--out must be an .html file.");
      const status = await cmdStatus(ctx);
      const targets = await cmdTargets(ctx, { verifyPins: o.pins });
      const tests = o.withTests ? await cmdTest(ctx, {}) : undefined;
      const transaction = o.tx ? await cmdInspect(ctx, o.tx, { replay: false }) : undefined;
      if (g().history)
        for (const r of [status, ...(tests ? [tests] : []), ...(transaction ? [transaction] : [])])
          appendHistory(g().history as string, r);
      const history = g().history ? readHistory(g().history as string) : undefined;
      writeFileSync(o.out, renderDashboard({ status, targets, tests, transaction, history }), "utf8");
      finishSession([
        status,
        targets.report,
        ...(tests ? [tests] : []),
        ...(transaction ? [transaction] : []),
      ]);
      io.err(`dashboard: ${status.readiness ?? "n/a"} -> ${o.out}\n`);
      exitCode = status.summary.exitCode;
    });

  try {
    await program.parseAsync(argv);
  } catch (e) {
    if (
      e &&
      typeof e === "object" &&
      "code" in e &&
      typeof (e as { code: unknown }).code === "string" &&
      String((e as { code: string }).code).startsWith("commander.")
    ) {
      const c = (e as { code: string; exitCode?: number }).code;
      exitCode =
        c === "commander.helpDisplayed" || c === "commander.version" || c === "commander.help" ? 0 : 2;
      return;
    }
    const x = exitCodeForError(e);
    const message = redact(e instanceof Error ? e.message : String(e));
    if (program.opts<GlobalOpts>().json) {
      io.out(
        JSON.stringify(
          {
            error: {
              code: e instanceof QoretrailError ? e.code : "INTERNAL",
              message: sanitizeText(message),
              exitCode: x.code,
            },
          },
          null,
          2,
        ) + "\n",
      );
    } else {
      io.err(`qoretrail: ${x.code === 2 ? "invalid input" : "internal error"}: ${sanitizeText(message)}\n`);
    }
    exitCode = x.code;
  }
}

/** Run the CLI and return its exit code (never calls process.exit). */
export async function runCli(argv: string[], custom?: CliIo): Promise<number> {
  io = custom ?? { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) };
  exitCode = 0;
  await main(argv);
  return exitCode;
}
