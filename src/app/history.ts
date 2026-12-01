import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { InputError } from "../core/errors.js";
import type { Report } from "../domain/report.js";

/** Optional local run history: one JSON object per line. No secrets, no raw responses, bounded size. */
export const historyEntrySchema = z.object({
  at: z.string(),
  command: z.string(),
  mode: z.enum(["live", "fixture", "simulation"]),
  network: z.string(),
  readiness: z.string().optional(),
  pass: z.number(),
  fail: z.number(),
  warning: z.number(),
  unknown: z.number(),
  exitCode: z.number(),
  schemaVersion: z.string(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const MAX_HISTORY_ENTRIES = 500;

export function toHistoryEntry(r: Report): HistoryEntry {
  return {
    at: r.generatedAt,
    command: r.command,
    mode: r.mode,
    network: r.network.cosmosChainId,
    ...(r.readiness ? { readiness: r.readiness } : {}),
    pass: r.summary.pass,
    fail: r.summary.fail,
    warning: r.summary.warning,
    unknown: r.summary.unknown,
    exitCode: r.summary.exitCode,
    schemaVersion: r.schemaVersion,
  };
}

export function readHistory(path: string): HistoryEntry[] {
  if (!existsSync(path)) return [];
  const out: HistoryEntry[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const p = historyEntrySchema.safeParse(JSON.parse(line));
      if (p.success) out.push(p.data);
    } catch {
      /* skip corrupt lines rather than fail */
    }
  }
  return out.slice(-MAX_HISTORY_ENTRIES);
}

export function appendHistory(path: string, r: Report): void {
  if (!path.endsWith(".jsonl")) throw new InputError("--history must be a .jsonl file path.");
  mkdirSync(dirname(path) || ".", { recursive: true });
  const existing = readHistory(path);
  const next = [...existing, toHistoryEntry(r)].slice(-MAX_HISTORY_ENTRIES);
  if (next.length > existing.length)
    appendFileSync(path, JSON.stringify(next[next.length - 1]) + "\n", "utf8");
  else writeFileSync(path, next.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
}
