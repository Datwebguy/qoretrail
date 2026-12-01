import type { Cap } from "../../../src/agent/analyze.ts";

/** uqor has 6 decimals. */
export function qor(n: bigint): string {
  const whole = (n / 1_000_000n).toLocaleString("en-US");
  const frac = (n % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole}${frac ? "." + frac : ""} QOR`;
}

export function denomName(denom: string): string {
  if (denom === "uqor") return "QOR";
  return denom.length > 22 ? `${denom.slice(0, 12)}…${denom.slice(-6)}` : denom;
}

export function fmtCap(denom: string, c: Cap): string {
  if (c.kind === "unbounded") return "No limit";
  return denom === "uqor" ? qor(c.amount) : `${c.amount.toLocaleString("en-US")} base units`;
}

export const shortHex = (h: string, a = 10, b = 6): string =>
  h.length > a + b + 1 ? `${h.slice(0, a)}…${h.slice(-b)}` : h;

export const utc = (iso: string): string => iso.replace("T", " ").slice(0, 16) + " UTC";
