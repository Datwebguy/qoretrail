import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { Command } from "commander";
import { analyzeAgent } from "../agent/analyze.js";
import { readAgentSnapshot } from "../agent/chain.js";
import { sealAnalysis, toJson } from "../agent/evidence.js";
import {
  MemoryNonceStore,
  newNonce,
  signIntent,
  verifyIntent,
  type NonceStore,
  type SignedIntent,
} from "../agent/intent.js";
import { gatedPay, type Bill } from "../agent/gate.js";
import { expandSchedule, parseSchedule } from "../agent/schedule.js";
import { checkPolicy, parseQor, validatePolicy, type Policy } from "../agent/policy.js";
import { readTxRecorded, sealPayment } from "../agent/payments.js";
import { renderAnalysis } from "../agent/render.js";
import {
  EXPLORER_TX,
  agentPay,
  closeWindow,
  openWindow,
  assertTestnet,
  deriveActors,
  linkAgent,
  loadKeys,
  registerPqKey,
  revokeAgent,
  sendQor,
  toUqor,
  uqorBalance,
  type Actors,
  type TxContext,
} from "../agent/tx.js";
import { InputError, QoretrailError, exitCodeForError } from "../core/errors.js";
import { redact } from "../core/redact.js";
import { sanitizeText } from "../core/text.js";
import { packageVersion } from "../core/version.js";
import { resolveNetwork, type NetworkConfig } from "../domain/networks.js";
import { RunWriter, listRuns, verifyRun } from "../evidence/run-dir.js";
import { TransportEvidence } from "../evidence/transport.js";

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
  json?: boolean;
  evidenceDir?: string;
}

interface Ctx {
  network: NetworkConfig;
  sink: TransportEvidence;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/** One CLI invocation runs one command, so one evidence session per process. */
let session: { sink: TransportEvidence; writer?: RunWriter } | undefined;

function makeCtx(g: GlobalOpts, persist = true): Ctx {
  const network = resolveNetwork(g.network, {
    rest: g.rest ?? process.env["QORETRAIL_REST_URL_OVERRIDE"],
    rpc: g.rpc,
    hosted: process.env["QORETRAIL_HOSTED"] === "true",
  });
  const now = io.now ?? (() => new Date());
  const transport = io.fetchImpl ? ("fixture" as const) : ("network" as const);
  // Opt-in: persist the run (raw bytes, sealed records, manifest). Nothing is written unless asked.
  const writer =
    g.evidenceDir && persist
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
  return {
    network,
    sink,
    ...(io.fetchImpl ? { fetchImpl: io.fetchImpl } : {}),
    ...(io.now ? { now: io.now } : {}),
  };
}

/** Runs one payment through the gates and prints the outcome. Returns true only when the chain accepted it. */
async function attempt(
  label: string,
  bill: Bill,
  actors: Actors,
  tc: TxContext,
  ctx: Ctx,
  now: () => Date,
  pol: { policy: Policy } | null,
  nonces: NonceStore,
): Promise<boolean> {
  const r = await gatedPay({
    tc,
    actors,
    sink: ctx.sink,
    now,
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    bill,
    ...(pol?.policy.allowedRecipients ? { allowedRecipients: pol.policy.allowedRecipients } : {}),
    nonces,
  });
  const head = `${label}: ${bill.qor} QOR -> ${bill.to}\n`;
  if (!r.payment) {
    const why = r.verdict.checks
      .filter((c) => !c.passed)
      .map((c) => sanitizeText(c.detail))
      .join("; ");
    io.out(`${head}  NOT SENT, the request failed verification: ${why}\n`);
    return false;
  }
  const p = r.payment;
  io.out(
    `${head}  ${p.outcome === "paid" ? "PAID" : `REFUSED (${p.outcome}): ${sanitizeText(p.reason)}`}${p.txHash ? `  ${EXPLORER_TX}${p.txHash}` : ""}\n  evidence ${r.recordId} (${r.recordClass}, ${r.recordStatus})\n`,
  );
  for (const n of r.verdict.advisories) io.out(`  note: ${n}\n`);
  return p.outcome === "paid";
}

/** Closes the run directory (if one was requested). A run that is never closed is flagged incomplete on verification. */
function finishSession(label: string): void {
  if (!session) return;
  const now = (io.now ?? (() => new Date()))();
  if (session.writer) {
    session.writer.close({
      command: label,
      records: session.sink.store.allRecords().length,
      finishedAt: now.toISOString(),
    });
    io.err(`evidence run written: ${session.writer.dir}\n`);
  }
  session = undefined;
}

async function main(argv: string[]): Promise<void> {
  const program = new Command();
  program
    .name("qoretrail")
    .description(
      "Know the worst an AI agent can do on QoreChain before you give it authority, then watch the chain prove it. Signing commands are testnet-only.",
    )
    .version(packageVersion())
    .option("--network <testnet|mainnet>", "network preset", process.env["QORETRAIL_NETWORK"] ?? "testnet")
    .option("--rest <url>", "override REST (LCD) URL")
    .option("--rpc <url>", "override consensus RPC URL")
    .option("--json", "machine-readable JSON output")
    .option(
      "--evidence-dir <dir>",
      "save this run's evidence (full raw responses, sealed records, manifest) under <dir>/runs/<run id>",
    )
    .showHelpAfterError()
    .exitOverride();

  const g = (): GlobalOpts => program.opts<GlobalOpts>();

  const agent = program
    .command("agent")
    .description("analyse what an AI agent's on-chain permissions allow (read-only)");
  agent
    .command("inspect")
    .description("read an account's agent keys, spending rules and window live and compute the worst case")
    .argument("<address>", "the qor1… account that granted the agent its permissions")
    .action(async (address: string) => {
      const ctx = makeCtx(g());
      const sink = ctx.sink;
      if (!sink) throw new QoretrailError("INTERNAL", "evidence sink missing");
      const now = ctx.now ?? (() => new Date());
      const read = await readAgentSnapshot({
        rest: ctx.network.rest,
        address,
        sink,
        now,
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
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
      finishSession("agent inspect");
      exitCode = 0;
    });

  // --- signing commands: testnet only, throwaway keys read from a private file ---
  const signing = (persist = false) => {
    // Only a payment attempt is sealed as a run; setup commands leave no half-written run behind.
    const ctx = makeCtx(g(), persist);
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
    .option("--evm", "send through the agent's EVM lane; <to> is then a 0x address")
    .action(async (to: string, qor: string, o: { memo: string; evm?: boolean }) => {
      const { ctx, tc } = signing(true);
      const sink = ctx.sink;
      if (!sink) throw new QoretrailError("INTERNAL", "evidence sink missing");
      const now = ctx.now ?? (() => new Date());
      const a = await deriveActors(loadKeys());
      const ids: string[] = [];
      const p = await agentPay(
        tc,
        a,
        to,
        toUqor(qor),
        o.memo,
        (h) => readTxRecorded(sink, tc.rest, h, ids, now, ctx.fetchImpl),
        o.evm ? "evm" : "cosmos",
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
      finishSession("agent pay");
      exitCode = p.outcome === "paid" ? 0 : 1;
    });
  agent
    .command("run")
    .description(
      "a bill-paying agent: for each bill it signs an intent, verifies it, and only then pays; the chain still decides",
    )
    .argument("<bills>", 'JSON file: [{ "to": "qor1...", "qor": "0.5", "memo": "rent" }]')
    .option("--policy <file>", "policy file; allowedRecipients is enforced before anything is sent")
    .action(async (billsFile: string, o: { policy?: string }) => {
      const { ctx, tc } = signing(true);
      const now = ctx.now ?? (() => new Date());
      const bills = JSON.parse(readFileSync(billsFile, "utf8")) as Bill[];
      if (!Array.isArray(bills) || bills.length === 0 || bills.length > 50)
        throw new InputError("the bills file must be a list of 1 to 50 payments");
      const pol = o.policy ? validatePolicy(JSON.parse(readFileSync(o.policy, "utf8"))) : null;
      if (pol?.errors.length) throw new InputError(`policy: ${pol.errors.join("; ")}`);
      const actors = await deriveActors(loadKeys());
      const nonces = new MemoryNonceStore();
      let failed = 0;
      for (const [i, b] of bills.entries()) {
        if (typeof b.to !== "string" || typeof b.qor !== "string")
          throw new InputError(`bill ${i + 1}: needs "to" and "qor" as strings`);
        if (!(await attempt(`bill ${i + 1}`, b, actors, tc, ctx, now, pol, nonces))) failed++;
      }
      finishSession("agent run");
      exitCode = failed === 0 ? 0 : 1;
    });
  agent
    .command("autopilot")
    .description(
      "an autonomous agent: pays on a schedule through every gate, re-reading the chain before each payment, until the schedule ends",
    )
    .argument(
      "<schedule>",
      'JSON file: { "payments": [{ "to": "qor1...", "qor": "0.5", "everySeconds": 60, "times": 5 }] }',
    )
    .option("--policy <file>", "policy file; allowedRecipients is enforced before anything is sent")
    .action(async (file: string, o: { policy?: string }) => {
      const { ctx, tc } = signing(true);
      const now = ctx.now ?? (() => new Date());
      const parsed = parseSchedule(JSON.parse(readFileSync(file, "utf8")));
      if (parsed.errors.length) throw new InputError(`schedule: ${parsed.errors.join("; ")}`);
      const pol = o.policy ? validatePolicy(JSON.parse(readFileSync(o.policy, "utf8"))) : null;
      if (pol?.errors.length) throw new InputError(`policy: ${pol.errors.join("; ")}`);
      const actors = await deriveActors(loadKeys());
      const nonces = new MemoryNonceStore();
      const due = expandSchedule(parsed.entries);
      io.out(
        `autopilot: ${due.length} payment(s) scheduled, the last in ${(due[due.length - 1]?.atMs ?? 0) / 1000}s\n`,
      );
      const start = now().getTime();
      let failed = 0;
      for (const d of due) {
        const wait = start + d.atMs - now().getTime();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        if (!(await attempt(d.label, d.bill, actors, tc, ctx, now, pol, nonces))) failed++;
      }
      finishSession("agent autopilot");
      exitCode = failed === 0 ? 0 : 1;
    });
  const win = agent.command("window").description("the owner's scoped EVM window (testnet)");
  win
    .command("open")
    .description(
      "open a scoped window: blocks, transactions, value (fees included) and targets are all bounded by the chain",
    )
    .requiredOption("--blocks <n>", "how many blocks it stays open (1 to 17280)")
    .requiredOption("--txs <n>", "how many EVM transactions it admits (1 to 1000)")
    .requiredOption(
      "--max-value <qor>",
      "total it may spend, value plus the maximum fee of every transaction",
    )
    .option("--native-only", "plain native transfers only: no calldata, no contract creation")
    .option(
      "--target <0x...>",
      "only these recipients (repeatable, at most 16)",
      (v: string, prev: string[] = []) => [...prev, v],
    )
    .action(
      async (o: {
        blocks: string;
        txs: string;
        maxValue: string;
        nativeOnly?: boolean;
        target?: string[];
      }) => {
        const { tc } = signing();
        const max = parseQor(o.maxValue);
        if (max === null || max === 0n) throw new InputError("--max-value must be a QOR amount above zero");
        const a = await deriveActors(loadKeys());
        const r = await openWindow(tc, a.owner, {
          blocks: Number(o.blocks),
          maxTxs: Number(o.txs),
          maxValueUqor: max,
          nativeOnly: o.nativeOnly === true,
          allowedTargets: o.target ?? [],
        });
        io.out(
          r.code === 0
            ? `window opened  ${EXPLORER_TX}${r.hash}\n`
            : `REFUSED code ${r.code}: ${redact(r.rawLog)}\n`,
        );
        exitCode = r.code === 0 ? 0 : 1;
      },
    );
  win
    .command("close")
    .description("close the owner's window; the revocation takes effect in the same block")
    .action(async () => {
      const { tc } = signing();
      const a = await deriveActors(loadKeys());
      const r = await closeWindow(tc, a.owner);
      io.out(
        r.code === 0
          ? `window closed  ${EXPLORER_TX}${r.hash}\n`
          : `REFUSED code ${r.code}: ${redact(r.rawLog)}\n`,
      );
      exitCode = r.code === 0 ? 0 : 1;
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

  agent
    .command("check")
    .description("check an account against your policy file; exits 1 on any violation (for CI)")
    .argument("<address>", "account address")
    .requiredOption("--policy <file>", "policy JSON file")
    .action(async (address: string, o: { policy: string }) => {
      const ctx = makeCtx(g(), false);
      const parsed = validatePolicy(JSON.parse(readFileSync(o.policy, "utf8")));
      if (parsed.errors.length) throw new InputError(`policy: ${parsed.errors.join("; ")}`);
      const now = ctx.now ?? (() => new Date());
      const read = await readAgentSnapshot({
        rest: ctx.network.rest,
        address,
        sink: ctx.sink,
        now,
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      const result = checkPolicy(analyzeAgent(read.snapshot, now()), parsed.policy, now());
      if (g().json) io.out(JSON.stringify(result, null, 2) + "\n");
      else {
        io.out(
          `Checked ${result.checked.length} rule(s) against ${address} (read live from ${ctx.network.rest})\n`,
        );
        for (const x of result.violations)
          io.out(`VIOLATION  ${x.key ?? "account"}: ${sanitizeText(x.text)}\n`);
        io.out(result.ok ? "POLICY OK\n" : "POLICY VIOLATED\n");
      }
      exitCode = result.ok ? 0 : 1;
    });
  agent
    .command("plan")
    .description(
      "before linking: the worst case of proposed limits (computed from the rules, nothing is sent)",
    )
    .requiredOption("--per-tx <qor>", "limit per payment")
    .requiredOption("--daily <qor>", "limit per UTC day")
    .option("--hours <n>", "key lifetime in hours", "24")
    .action((o: { perTx: string; daily: string; hours: string }) => {
      const perTx = parseQor(o.perTx);
      const daily = parseQor(o.daily);
      const hours = Number(o.hours);
      if (perTx === null || daily === null || !(hours > 0 && hours <= 720))
        throw new InputError("--per-tx and --daily must be QOR amounts; --hours must be 1 to 720");
      const now = (io.now ?? (() => new Date()))();
      const a = analyzeAgent(
        {
          address: "(proposed)",
          observedAt: now.toISOString(),
          accountRules: [
            {
              id: "proposed",
              enabled: true,
              perTxLimit: perTx,
              dailyLimit: daily,
              allowedDenoms: ["uqor"],
              allowedEvmCalls: [],
              denomLimits: [],
            },
          ],
          keyRules: [],
          keys: [
            {
              scheme: "ed25519",
              pubkeyHex: "00".repeat(32),
              permissions: ["send"],
              expiryUnix: BigInt(Math.floor(now.getTime() / 1000 + hours * 3600)),
              label: "proposed key",
              revoked: false,
              hasSpendRule: false,
            },
          ],
          window: null,
          permissionSchema: null,
        },
        now,
      );
      io.out("Proposed rule (computed here from your numbers; nothing was read from or sent to the chain)\n");
      const text = renderAnalysis(a, {
        rest: "(none)",
        readNotes: [],
        transportRecords: 0,
        analysisRecordId: "(not sealed)",
        analysisStatus: "not applicable",
      });
      // The shared renderer describes chain reads; a plan has none, so those two lines are dropped.
      io.out(
        text
          .split("\n")
          .filter((l) => !l.startsWith("Read live from") && !l.startsWith("Evidence:"))
          .join("\n") + "\n",
      );
      exitCode = 0;
    });

  const intent = agent
    .command("intent")
    .description("signed payment intents: authenticated requests with an expiry and replay protection");
  intent
    .command("sign")
    .description("sign a payment intent with the agent key (testnet keys file; prints JSON)")
    .argument("<to>", "recipient address")
    .argument("<qor>", "amount in QOR")
    .option("--ttl <seconds>", "lifetime in seconds (max 600)", "300")
    .action(async (to: string, qor: string, o: { ttl: string }) => {
      const { tc } = signing();
      const a = await deriveActors(loadKeys());
      const ttl = Number(o.ttl);
      if (!Number.isInteger(ttl) || ttl < 1 || ttl > 600)
        throw new InputError("--ttl must be 1 to 600 seconds");
      const now = (io.now ?? (() => new Date()))();
      const signed = signIntent(a.agent.sk, {
        chainId: tc.chainId,
        account: a.owner.cosmos,
        keyHex: a.agent.pkHex,
        to,
        uqor: toUqor(qor),
        nonce: newNonce(),
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
      });
      io.out(JSON.stringify(signed, null, 2) + "\n");
      exitCode = 0;
    });
  intent
    .command("verify")
    .description("verify a signed intent against the chain's current agent keys (read-only)")
    .argument("<file>", "JSON file written by `agent intent sign`")
    .option(
      "--nonces <file>",
      "file that remembers used nonces (one per line); without it, replays are not detected across runs",
    )
    .option("--policy <file>", "policy file; its allowedRecipients list is enforced")
    .action(async (file: string, o: { nonces?: string; policy?: string }) => {
      const ctx = makeCtx(g(), false);
      const signed = JSON.parse(readFileSync(file, "utf8")) as SignedIntent;
      if (typeof signed.text !== "string" || typeof signed.signatureHex !== "string")
        throw new InputError("not a signed intent file");
      const account = /^account: (\S+)$/m.exec(signed.text)?.[1];
      if (!account) throw new InputError("the intent does not name an account");
      const now = ctx.now ?? (() => new Date());
      const read = await readAgentSnapshot({
        rest: ctx.network.rest,
        address: account,
        sink: ctx.sink,
        now,
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      const used =
        o.nonces && existsSync(o.nonces)
          ? new Set(readFileSync(o.nonces, "utf8").split("\n").filter(Boolean))
          : new Set<string>();
      const store: NonceStore = Object.assign(new MemoryNonceStore(), {
        has: (n: string) => used.has(n),
        add: (n: string) => {
          used.add(n);
          if (o.nonces) appendFileSync(o.nonces, n + "\n", { mode: 0o600 });
        },
      });
      const pol = o.policy ? validatePolicy(JSON.parse(readFileSync(o.policy, "utf8"))) : null;
      if (pol?.errors.length) throw new InputError(`policy: ${pol.errors.join("; ")}`);
      const v = verifyIntent(signed, {
        ...(pol?.policy.allowedRecipients ? { allowedRecipients: pol.policy.allowedRecipients } : {}),
        analysis: analyzeAgent(read.snapshot, now()),
        chainId: ctx.network.cosmosChainId,
        now: now(),
        nonces: store,
      });
      if (g().json) io.out(JSON.stringify(toJson(v), null, 2) + "\n");
      else {
        for (const c of v.checks)
          io.out(`${c.passed ? "pass" : "FAIL"}  ${c.name}: ${sanitizeText(c.detail)}\n`);
        for (const x of v.advisories) io.out(`note  ${x}\n`);
        io.out(v.accepted ? "ACCEPTED\n" : "REJECTED\n");
      }
      exitCode = v.accepted ? 0 : 1;
    });

  const evidence = program
    .command("evidence")
    .description("list and verify saved evidence runs offline (no network access)");
  evidence
    .command("list")
    .description("list the runs in an evidence directory")
    .argument("<dir>", "the directory given to --evidence-dir")
    .action((dir: string) => {
      const runs = listRuns(dir);
      if (g().json) io.out(JSON.stringify(runs, null, 2) + "\n");
      else for (const r of runs) io.out(`${r.runId}  ${r.complete ? "complete" : "INCOMPLETE"}\n`);
      exitCode = 0;
    });
  evidence
    .command("verify")
    .description("check a run's manifest, raw responses, record formats and content-addressed ids")
    .argument("<dir>", "the directory given to --evidence-dir")
    .argument("[run]", "one run id; default: every run")
    .action((dir: string, run?: string) => {
      const ids = run ? [run] : listRuns(dir).map((r) => r.runId);
      if (ids.length === 0) throw new InputError(`No runs found in ${dir}.`);
      let bad = 0;
      const results = ids.map((id) => ({ run: id, ...verifyRun(dir, id) }));
      for (const r of results) if (!r.ok) bad++;
      if (g().json) io.out(JSON.stringify(results, null, 2) + "\n");
      else {
        for (const r of results)
          io.out(
            `${r.ok ? "ok      " : "FAILED  "}${r.run}${r.ok ? "" : `\n  - ${r.problems.join("\n  - ")}`}\n`,
          );
        io.out(`${results.length - bad} of ${results.length} run(s) verified\n`);
      }
      exitCode = bad === 0 ? 0 : 1;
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
