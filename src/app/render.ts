import type { Report } from "../domain/report.js";

const MARK: Record<string, string> = {
  pass: "PASS",
  fail: "FAIL",
  warning: "WARN",
  unknown: "UNKNOWN",
  unsupported: "UNSUPPORTED",
};

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Plain terminal/CI text. Chain-supplied text is printed as data; control characters are stripped. */
export function sanitizeText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "?");
}

export function renderText(r: Report): string {
  const L: string[] = [];
  L.push(`QoreTrail ${r.tool.version} — ${r.command} (${r.mode})`);
  L.push(`Network : ${r.network.label} [${r.network.cosmosChainId} / EVM ${r.network.evmChainId}]`);
  if (r.network.blockHeight) L.push(`Height  : ${r.network.blockHeight}`);
  L.push(`Observed: ${r.generatedAt}`);
  L.push(`Source  : REST ${r.network.endpoints.rest} | EVM ${r.network.endpoints.evmRpc}`);
  if (r.readiness) L.push(`Readiness: ${r.readiness}`);
  L.push("");
  const showTests = Boolean(r.tests?.length) && r.command.startsWith("test");
  for (const f of showTests ? [] : r.findings) {
    L.push(`[${MARK[f.status]}] ${f.code}: ${sanitizeText(f.title)}`);
    L.push(`        ${sanitizeText(f.detail)}`);
    if (f.remediation) L.push(`        fix: ${sanitizeText(f.remediation)}`);
    if (f.evidenceIds.length) L.push(`        evidence: ${f.evidenceIds.join(", ")}`);
  }
  if (r.tests?.length && r.command.startsWith("test")) {
    L.push("", "Tests:");
    for (const t of r.tests as Array<Record<string, unknown>>) {
      L.push(
        `  [${String(t["status"]).toUpperCase()}] ${String(t["id"])} ${sanitizeText(String(t["title"]))}\n         expected: ${sanitizeText(String(t["expected"]))}\n         observed: ${sanitizeText(String(t["observed"]))}\n         basis   : ${sanitizeText(String(t["evidenceNote"]))}`,
      );
    }
  }
  L.push(
    "",
    `Summary: ${r.summary.pass} pass, ${r.summary.fail} fail, ${r.summary.warning} warning, ${r.summary.unknown} unknown, ${r.summary.unsupported} unsupported -> exit ${r.summary.exitCode} (${r.summary.exitReason})`,
  );
  L.push("Limits : " + (r.limitations[0] ?? ""));
  return sanitizeText(L.join("\n"));
}

/** Self-contained static HTML report. Everything from the chain or the network is escaped; no scripts, no external assets. */
export function renderHtml(r: Report): string {
  const e = escapeHtml;
  const rows = r.findings
    .map(
      (f) =>
        `<tr class="${e(f.status)}"><td>${e(f.status.toUpperCase())}</td><td><code>${e(f.code)}</code></td><td>${e(f.title)}<br><small>${e(f.detail)}</small>${f.remediation ? `<br><small>Fix: ${e(f.remediation)}</small>` : ""}</td><td>${e(f.evidenceIds.join(", "))}</td></tr>`,
    )
    .join("\n");
  const tests = ((r.command.startsWith("test") ? r.tests : []) ?? []) as Array<Record<string, unknown>>;
  const trows = tests
    .map(
      (t) =>
        `<tr class="${e(String(t["status"]))}"><td>${e(String(t["status"]).toUpperCase())}</td><td><code>${e(String(t["id"]))}</code></td><td>${e(String(t["title"]))}<br><small>expected: ${e(String(t["expected"]))}<br>observed: ${e(String(t["observed"]))}<br>basis: ${e(String(t["evidenceNote"]))}</small></td><td>${e(((t["evidenceIds"] as string[]) ?? []).join(", "))}</td></tr>`,
    )
    .join("\n");
  const ev = r.evidence
    .map(
      (x) =>
        `<tr><td>${e(x.id)}</td><td>${e(x.sourceType)}</td><td>${e(x.endpoint)}${e(x.methodOrRoute)}</td><td>${e(x.observedAt)}</td><td>${e(x.outcome)}</td></tr>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>QoreTrail report — ${e(r.command)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:70rem;padding:0 1rem;color:#14171f;background:#fff}
table{border-collapse:collapse;width:100%;margin:1rem 0}td,th{border:1px solid #cfd4de;padding:.4rem .6rem;vertical-align:top;text-align:left}
tr.pass td:first-child{color:#116329;font-weight:600}tr.fail td:first-child,tr.unsupported td:first-child{color:#a40e26;font-weight:600}tr.warning td:first-child{color:#8a5a00;font-weight:600}tr.unknown td:first-child{color:#444;font-weight:600}
code{background:#eef0f4;padding:0 .25rem;border-radius:3px}small{color:#4a5160}.badge{display:inline-block;padding:.1rem .6rem;border-radius:1rem;background:#eef0f4;font-weight:600}
@media (prefers-color-scheme:dark){body{background:#0f1218;color:#e6e9f0}td,th{border-color:#2c3340}code,.badge{background:#1d2330}small{color:#a9b1c2}tr.pass td:first-child{color:#5bd48a}tr.fail td:first-child,tr.unsupported td:first-child{color:#ff7a8e}tr.warning td:first-child{color:#f0b84c}}</style></head><body>
<h1>QoreTrail report</h1>
<p><span class="badge">${e(r.readiness ?? "n/a")}</span> ${e(r.network.label)} · <code>${e(r.network.cosmosChainId)}</code> · EVM ${e(String(r.network.evmChainId))} · mode: ${e(r.mode)}</p>
<p>Generated ${e(r.generatedAt)} · schema ${e(r.schemaVersion)} · exit code ${e(String(r.summary.exitCode))} (${e(r.summary.exitReason)})${r.network.blockHeight ? ` · height ${e(r.network.blockHeight)}` : ""}</p>
<h2>Findings</h2><table><thead><tr><th>Status</th><th>Code</th><th>Detail</th><th>Evidence</th></tr></thead><tbody>${rows}</tbody></table>
${tests.length ? `<h2>Test Lab</h2><table><thead><tr><th>Status</th><th>ID</th><th>Scenario</th><th>Evidence</th></tr></thead><tbody>${trows}</tbody></table>` : ""}
<h2>Evidence</h2><table><thead><tr><th>ID</th><th>Source</th><th>Endpoint</th><th>Observed</th><th>Outcome</th></tr></thead><tbody>${ev}</tbody></table>
<h2>Limitations</h2><ul>${r.limitations.map((l) => `<li>${e(l)}</li>`).join("")}</ul>
</body></html>`;
}
