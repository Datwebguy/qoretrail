import type { ErrorCode } from "../core/errors.js";

export type FindingStatus = "pass" | "fail" | "warning" | "unknown" | "unsupported";
export type Severity = "info" | "low" | "medium" | "high";

/** A single check result, with a stable error code for failures and the evidence that supports it. */
export interface Finding {
  code: string;
  status: FindingStatus;
  severity: Severity;
  title: string;
  detail: string;
  remediation?: string;
  errorCode?: ErrorCode;
  /** Whether a non-pass blocks READY (required prerequisite). */
  required: boolean;
  evidenceIds: string[];
}

export type Readiness = "READY" | "BLOCKED" | "WARNING" | "UNKNOWN" | "NOT_SUPPORTED";

/**
 * Readiness precedence:
 *  1. identity mismatch or any definitive failure of a required check -> BLOCKED
 *     (but an inactive precompile / unsupported path -> NOT_SUPPORTED)
 *  2. any required check unknown -> UNKNOWN   (READY is never reported with an unknown prerequisite)
 *  3. any warning                  -> WARNING
 *  4. otherwise                    -> READY
 */
export function summarize(findings: Finding[]): Readiness {
  const requiredFail = findings.filter((f) => f.required && f.status === "fail");
  const unsupported = findings.filter((f) => f.status === "unsupported");
  if (unsupported.length > 0 || requiredFail.some((f) => f.errorCode === "PRECOMPILE_INACTIVE"))
    return "NOT_SUPPORTED";
  if (requiredFail.length > 0 || findings.some((f) => f.status === "fail")) return "BLOCKED";
  if (findings.some((f) => f.required && f.status === "unknown")) return "UNKNOWN";
  if (findings.some((f) => f.status === "warning" || f.status === "unknown")) return "WARNING";
  return "READY";
}
