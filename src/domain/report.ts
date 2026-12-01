import { z } from "zod";
import type { Evidence } from "../core/evidence.js";
import { QoretrailError } from "../core/errors.js";
import type { Finding, Readiness } from "./findings.js";
import type { NetworkConfig } from "./networks.js";

export const REPORT_SCHEMA_VERSION = "1.0.0";

const findingSchema = z.object({
  code: z.string(),
  status: z.enum(["pass", "fail", "warning", "unknown", "unsupported"]),
  severity: z.enum(["info", "low", "medium", "high"]),
  title: z.string(),
  detail: z.string(),
  remediation: z.string().optional(),
  errorCode: z.string().optional(),
  required: z.boolean(),
  evidenceIds: z.array(z.string()),
});

const evidenceSchema = z.object({
  id: z.string(),
  sourceType: z.enum(["rest", "evm-rpc", "consensus-rpc", "sdk", "fixture"]),
  endpoint: z.string(),
  methodOrRoute: z.string(),
  observedAt: z.string(),
  blockHeight: z.string().optional(),
  requestSummary: z.record(z.string(), z.unknown()).optional(),
  outcome: z.string(),
  responseDigest: z.string().optional(),
  rawExcerpt: z.string().optional(),
});

/** Published, versioned report contract (docs/report.schema.v1.json is generated from this). */
export const reportSchema = z.object({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  generatedAt: z.string(),
  tool: z.object({ name: z.literal("qoretrail"), version: z.string() }),
  command: z.string(),
  mode: z.enum(["live", "fixture", "simulation"]),
  network: z.object({
    label: z.string(),
    alias: z.enum(["testnet", "mainnet", "custom"]),
    cosmosChainId: z.string(),
    evmChainId: z.number(),
    observedCosmosChainId: z.string().optional(),
    observedEvmChainId: z.number().optional(),
    blockHeight: z.string().optional(),
    endpoints: z.object({ rest: z.string(), consensusRpc: z.string(), evmRpc: z.string() }),
  }),
  readiness: z.enum(["READY", "BLOCKED", "WARNING", "UNKNOWN", "NOT_SUPPORTED"]).optional(),
  summary: z.object({
    pass: z.number(),
    fail: z.number(),
    warning: z.number(),
    unknown: z.number(),
    unsupported: z.number(),
    exitCode: z.number(),
    exitReason: z.string(),
  }),
  findings: z.array(findingSchema),
  dryRun: z.record(z.string(), z.unknown()).optional(),
  encoded: z.record(z.string(), z.unknown()).optional(),
  transactions: z.array(z.record(z.string(), z.unknown())),
  messages: z.array(z.record(z.string(), z.unknown())),
  correlations: z.array(z.record(z.string(), z.unknown())),
  tests: z.array(z.record(z.string(), z.unknown())).optional(),
  evidence: z.array(evidenceSchema),
  limitations: z.array(z.string()),
});
export type Report = z.infer<typeof reportSchema>;

export const STANDARD_LIMITATIONS = [
  "Read-only: QoreTrail never signs or broadcasts transactions and never opens or widens EVM authorisation windows.",
  "eth_call results are simulations and do not prove persisted state.",
  "Receipts, logs and chain events are not an internal EVM call trace; public RPC trace methods are probed, not assumed.",
  "Network state is governance-controlled and volatile; every value is an observation at `generatedAt`.",
  "Allowlisting does not validate the target contract's own execute schema.",
];

export type ExitReason =
  | "ok"
  | "ok-with-warnings"
  | "strict-warnings"
  | "check-failed"
  | "indeterminate"
  | "invalid-input"
  | "internal-error";

/**
 * Stable exit codes (docs/CLI.md). Precedence when a report mixes statuses:
 *   2 invalid input  >  4 internal error  >  1 definitive failure  >  3 indeterminate  >  0
 * A known failure outranks an unknown one because it is actionable; unknown never becomes pass.
 * Warnings exit 0 unless `strict` is set. Optional (non-required) unknowns never change the exit code.
 */
export function exitCodeFor(
  readiness: Readiness | undefined,
  findings: Finding[],
  opts: { strict?: boolean } = {},
): { code: 0 | 1 | 3; reason: ExitReason } {
  if (
    readiness === "BLOCKED" ||
    readiness === "NOT_SUPPORTED" ||
    findings.some((f) => f.required && f.status === "fail")
  )
    return { code: 1, reason: "check-failed" };
  if (readiness === "UNKNOWN") return { code: 3, reason: "indeterminate" };
  if (findings.some((f) => f.status === "fail")) return { code: 1, reason: "check-failed" };
  if (findings.some((f) => f.status === "warning"))
    return opts.strict ? { code: 1, reason: "strict-warnings" } : { code: 0, reason: "ok-with-warnings" };
  return { code: 0, reason: "ok" };
}

export function exitCodeForError(e: unknown): { code: 2 | 4; reason: ExitReason } {
  if (
    e instanceof QoretrailError &&
    e.code !== "INTERNAL" &&
    ["INVALID_INPUT", "INVALID_TARGET_VM", "INVALID_PAYLOAD"].includes(e.code)
  )
    return { code: 2, reason: "invalid-input" };
  return { code: 4, reason: "internal-error" };
}

export function countFindings(findings: Finding[]) {
  const c = { pass: 0, fail: 0, warning: 0, unknown: 0, unsupported: 0 };
  for (const f of findings) c[f.status]++;
  return c;
}

export function networkSection(
  network: NetworkConfig,
  observed: {
    cosmosChainId?: string | undefined;
    evmChainId?: number | undefined;
    height?: string | undefined;
  } = {},
): Report["network"] {
  return {
    label: network.label,
    alias: network.alias,
    cosmosChainId: network.cosmosChainId,
    evmChainId: network.evmChainId,
    ...(observed.cosmosChainId ? { observedCosmosChainId: observed.cosmosChainId } : {}),
    ...(observed.evmChainId !== undefined ? { observedEvmChainId: observed.evmChainId } : {}),
    ...(observed.height ? { blockHeight: observed.height } : {}),
    endpoints: { rest: network.rest, consensusRpc: network.consensusRpc, evmRpc: network.evmRpc },
  };
}

export function buildReport(args: {
  command: string;
  mode: "live" | "fixture" | "simulation";
  version: string;
  network: Report["network"];
  readiness?: Readiness | undefined;
  findings: Finding[];
  evidence: Evidence[];
  strict?: boolean;
  now?: Date;
  extra?: Partial<
    Pick<Report, "dryRun" | "encoded" | "transactions" | "messages" | "correlations" | "tests">
  >;
  limitations?: string[];
}): Report {
  const exit = exitCodeFor(args.readiness, args.findings, { strict: args.strict === true });
  const report: Report = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: (args.now ?? new Date()).toISOString(),
    tool: { name: "qoretrail", version: args.version },
    command: args.command,
    mode: args.mode,
    network: args.network,
    ...(args.readiness ? { readiness: args.readiness } : {}),
    summary: { ...countFindings(args.findings), exitCode: exit.code, exitReason: exit.reason },
    findings: args.findings.map((f) => ({ ...f })),
    transactions: args.extra?.transactions ?? [],
    messages: args.extra?.messages ?? [],
    correlations: args.extra?.correlations ?? [],
    ...(args.extra?.dryRun ? { dryRun: args.extra.dryRun } : {}),
    ...(args.extra?.encoded ? { encoded: args.extra.encoded } : {}),
    ...(args.extra?.tests ? { tests: args.extra.tests } : {}),
    evidence: args.evidence,
    limitations: [...STANDARD_LIMITATIONS, ...(args.limitations ?? [])],
  };
  return reportSchema.parse(report);
}

export function reportJsonSchema(): unknown {
  return z.toJSONSchema(reportSchema);
}
