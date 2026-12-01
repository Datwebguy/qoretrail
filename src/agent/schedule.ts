import type { Bill } from "./gate.js";

/**
 * A schedule for an autonomous agent: each entry pays `times` times, `everySeconds` apart, the first one immediately.
 * Expansion is pure so the order and timing can be tested without a clock or a network.
 */
export interface ScheduleEntry extends Bill {
  everySeconds: number;
  times: number;
}

export interface Due {
  /** Milliseconds after the agent starts. */
  atMs: number;
  bill: Bill;
  label: string;
}

const ADDR = /^qor1[02-9ac-hj-np-z]{38,58}$/;

export function parseSchedule(json: unknown): { entries: ScheduleEntry[]; errors: string[] } {
  const errors: string[] = [];
  const list = (json as { payments?: unknown } | null)?.payments;
  if (!Array.isArray(list) || list.length === 0 || list.length > 20) return { entries: [], errors: ['"payments" must be a list of 1 to 20 entries'] };
  const entries: ScheduleEntry[] = [];
  list.forEach((e: Record<string, unknown>, i) => {
    const at = `payments[${i}]`;
    if (typeof e?.["to"] !== "string" || !ADDR.test(e["to"])) errors.push(`${at}.to must be a qor1 address`);
    if (typeof e?.["qor"] !== "string" || !/^\d{1,12}(\.\d{1,6})?$/.test(e["qor"])) errors.push(`${at}.qor must be a QOR amount string`);
    const every = e?.["everySeconds"] ?? 0;
    const times = e?.["times"] ?? 1;
    if (typeof every !== "number" || !Number.isInteger(every) || every < 0 || every > 86_400) errors.push(`${at}.everySeconds must be 0 to 86400`);
    if (typeof times !== "number" || !Number.isInteger(times) || times < 1 || times > 50) errors.push(`${at}.times must be 1 to 50`);
    if (errors.length === 0)
      entries.push({ to: e["to"] as string, qor: e["qor"] as string, ...(typeof e["memo"] === "string" ? { memo: e["memo"] } : {}), everySeconds: every as number, times: times as number });
  });
  return { entries, errors };
}

/** Every payment the schedule asks for, in the order the agent should attempt them. */
export function expandSchedule(entries: readonly ScheduleEntry[]): Due[] {
  const out: Due[] = [];
  entries.forEach((e, i) => {
    for (let n = 0; n < e.times; n++)
      out.push({ atMs: n * e.everySeconds * 1000, bill: { to: e.to, qor: e.qor, ...(e.memo ? { memo: e.memo } : {}) }, label: `payment ${i + 1}.${n + 1}` });
  });
  return out.sort((a, b) => a.atMs - b.atMs);
}
