import { escapeHtml as e } from "./render.js";
import type { HistoryEntry } from "./history.js";
import type { TargetRow } from "./commands.js";
import type { Report } from "../domain/report.js";

export interface DashboardInput {
  status: Report;
  targets?: { report: Report; targets: TargetRow[] } | undefined;
  tests?: Report | undefined;
  transaction?: Report | undefined;
  history?: HistoryEntry[] | undefined;
}

const badge = (s: string) => `<span class="b ${e(s.toLowerCase())}">${e(s)}</span>`;
const findingRows = (r: Report) =>
  r.findings
    .map(
      (f) =>
        `<tr class="${e(f.status)}"><td>${e(f.status.toUpperCase())}</td><td><code>${e(f.code)}</code></td><td>${e(f.title)}<br><small>${e(f.detail)}</small>${f.remediation ? `<br><small>Fix: ${e(f.remediation)}</small>` : ""}</td><td>${e(f.evidenceIds.join(", "))}</td></tr>`,
    )
    .join("");

/**
 * Read-only dashboard: ONE self-contained HTML file, no scripts (tabs are CSS-only radio inputs), CSP default-src 'none',
 * no wallet, no signing, no network access from the page. Every value is escaped. It renders reports produced by the same
 * application services as the CLI.
 */
export function renderDashboard(d: DashboardInput): string {
  const s = d.status;
  const tx = d.transaction
    ? (d.transaction.transactions[0] as Record<string, unknown> | undefined)
    : undefined;
  const txEvm = tx?.["evm"] as Record<string, unknown> | undefined;
  const txCosmos = tx?.["cosmos"] as Record<string, unknown> | undefined;
  const events =
    (tx?.["crossvmEvents"] as Array<{ type: string; attributes: Record<string, string> }> | undefined) ?? [];
  const model = tx?.["executionModel"] as { value: string; basis: string } | undefined;
  const traces =
    (tx?.["traces"] as Array<{ method: string; available: boolean; detail: string }> | undefined) ?? [];
  const allEvidence = [
    ...s.evidence,
    ...(d.targets?.report.evidence ?? []),
    ...(d.transaction?.evidence ?? []),
  ];
  const tabs = [
    ["overview", "Overview"],
    ["targets", "Targets"],
    ["tests", "Test runs"],
    ["tx", "Transaction"],
    ["evidence", "Evidence"],
  ] as const;
  const tabRadios = tabs
    .map(([id], i) => `<input type="radio" name="tab" id="t-${id}" ${i === 0 ? "checked" : ""}>`)
    .join("");
  const tabLabels = tabs.map(([id, label]) => `<label for="t-${id}">${e(label)}</label>`).join("");
  const targetRows = (d.targets?.targets ?? [])
    .map(
      (t) =>
        `<tr><td>${e(t.vm)}</td><td><code>${e(t.address)}</code></td><td>${t.pin ? `code_id ${e(String(t.pin.code_id))}, history_len ${e(String(t.pin.history_len))}` : "no pin"}</td><td>${t.pinMatches === undefined ? "not verified" : t.pinMatches === true ? "match" : t.pinMatches === false ? `MISMATCH (live ${e(String(t.liveCodeId))})` : "unverified"}</td></tr>`,
    )
    .join("");
  const testRows = ((d.tests?.tests ?? []) as Array<Record<string, unknown>>)
    .map(
      (t) =>
        `<tr class="${e(String(t["status"]))}"><td>${e(String(t["status"]).toUpperCase())}</td><td><code>${e(String(t["id"]))}</code></td><td>${e(String(t["title"]))}<br><small>expected: ${e(String(t["expected"]))}<br>observed: ${e(String(t["observed"]))}<br>basis: ${e(String(t["evidenceNote"]))}</small></td></tr>`,
    )
    .join("");
  const histRows = [...(d.history ?? [])]
    .reverse()
    .map(
      (h) =>
        `<tr><td>${e(h.at)}</td><td><code>${e(h.command)}</code></td><td>${e(h.mode)}</td><td>${e(h.network)}</td><td>${e(h.readiness ?? "-")}</td><td>${h.pass}/${h.fail}/${h.warning}/${h.unknown}</td><td>${h.exitCode}</td></tr>`,
    )
    .join("");
  const evRows = allEvidence
    .map(
      (x) =>
        `<tr><td>${e(x.id)}</td><td>${e(x.sourceType)}</td><td>${e(x.endpoint)}${e(x.methodOrRoute)}</td><td>${e(x.observedAt)}</td><td>${e(x.outcome)}</td></tr>`,
    )
    .join("");
  const sel = tabs
    .map(
      ([id]) =>
        `#t-${id}:checked~.panels #p-${id}{display:block}#t-${id}:checked~nav label[for=t-${id}]{border-bottom-color:#4c8dff;color:inherit}`,
    )
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>QoreTrail dashboard</title>
<style>:root{--bg:#fff;--fg:#14171f;--mut:#4a5160;--line:#cfd4de;--chip:#eef0f4}
@media (prefers-color-scheme:dark){:root{--bg:#0f1218;--fg:#e6e9f0;--mut:#a9b1c2;--line:#2c3340;--chip:#1d2330}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}main{max-width:72rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{margin:.2rem 0}input[name=tab]{position:absolute;opacity:0;pointer-events:none}
nav{display:flex;gap:.25rem;flex-wrap:wrap;border-bottom:1px solid var(--line);margin:1rem 0}
nav label{padding:.5rem .9rem;cursor:pointer;color:var(--mut);border-bottom:3px solid transparent}
input[name=tab]:focus-visible~nav label{outline:2px solid #4c8dff}
.panels>section{display:none}${sel}
table{border-collapse:collapse;width:100%;margin:.8rem 0;table-layout:fixed}td,th{border:1px solid var(--line);padding:.4rem .6rem;vertical-align:top;text-align:left;overflow-wrap:anywhere}
code{background:var(--chip);padding:0 .25rem;border-radius:3px;word-break:break-all}small{color:var(--mut)}
.b{display:inline-block;padding:.1rem .7rem;border-radius:1rem;background:var(--chip);font-weight:700}.b.ready,.b.pass{color:#116329}.b.blocked,.b.not_supported,.b.fail{color:#a40e26}.b.warning{color:#8a5a00}
tr.pass td:first-child{color:#116329;font-weight:600}tr.fail td:first-child,tr.unsupported td:first-child{color:#a40e26;font-weight:600}tr.warning td:first-child{color:#8a5a00;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(11rem,1fr));gap:.7rem;margin:1rem 0}.card{border:1px solid var(--line);border-radius:8px;padding:.7rem 1rem}.card b{display:block;font-size:1.4rem}
.note{border-left:4px solid #f0b84c;padding:.2rem .8rem;color:var(--mut);margin:1rem 0}
@media (max-width:640px){td,th{font-size:13px;padding:.3rem}}</style></head><body><main>
<h1>QoreTrail dashboard</h1>
<p>${badge(s.readiness ?? "n/a")} ${e(s.network.label)} · <code>${e(s.network.cosmosChainId)}</code> · EVM ${e(String(s.network.evmChainId))}${s.network.blockHeight ? ` · height ${e(s.network.blockHeight)}` : ""} · observed ${e(s.generatedAt)} · schema ${e(s.schemaVersion)}</p>
<p class="note">Read-only view. No wallet, no signing, no scripts, no network access from this page. Every value was observed at the time shown and can change by governance.</p>
${tabRadios}<nav>${tabLabels}</nav>
<div class="panels">
<section id="p-overview"><div class="grid"><div class="card"><small>pass</small><b>${s.summary.pass}</b></div><div class="card"><small>fail</small><b>${s.summary.fail}</b></div><div class="card"><small>warning</small><b>${s.summary.warning}</b></div><div class="card"><small>unknown</small><b>${s.summary.unknown}</b></div></div>
<table><thead><tr><th>Status</th><th>Code</th><th>Detail</th><th>Evidence</th></tr></thead><tbody>${findingRows(s)}</tbody></table></section>
<section id="p-targets">${d.targets ? `<p>${e(String(d.targets.targets.length))} live allowlist entr${d.targets.targets.length === 1 ? "y" : "ies"} (never from a bundled list).</p><table><thead><tr><th>VM</th><th>Address</th><th>Pin</th><th>Pin check</th></tr></thead><tbody>${targetRows}</tbody></table>` : "<p>Targets were not collected for this dashboard.</p>"}</section>
<section id="p-tests">${d.tests ? `<p>${badge(d.tests.readiness ?? "n/a")} ${e(d.tests.mode)} Test Lab · ${d.tests.summary.pass} pass · ${d.tests.summary.fail} fail</p><table><thead><tr><th>Status</th><th>ID</th><th>Scenario</th></tr></thead><tbody>${testRows}</tbody></table>` : "<p>The Test Lab was not run for this dashboard.</p>"}
<h3>Run history</h3>${d.history?.length ? `<table><thead><tr><th>At</th><th>Command</th><th>Mode</th><th>Network</th><th>Readiness</th><th>pass/fail/warn/unknown</th><th>Exit</th></tr></thead><tbody>${histRows}</tbody></table>` : "<p>No history file was supplied (history is optional and local).</p>"}</section>
<section id="p-tx">${
    d.transaction
      ? `<p>${badge(String(tx?.["status"] ?? "unknown"))} ${model ? `Execution model: <b>${e(model.value)}</b><br><small>${e(model.basis)}</small>` : ""}</p>
<table><tbody><tr><th>EVM tx</th><td><code>${e(String(txEvm?.["hash"] ?? "-"))}</code> status ${e(String(txEvm?.["status"] ?? "-"))}, block ${e(String(txEvm?.["blockNumber"] ?? "-"))}, gas ${e(String(txEvm?.["gasUsed"] ?? "-"))}</td></tr><tr><th>Cosmos tx</th><td><code>${e(String(txCosmos?.["hash"] ?? "-"))}</code> height ${e(String(txCosmos?.["height"] ?? "-"))}</td></tr></tbody></table>
<h3>CrossVM events</h3>${
          events.length
            ? `<table><thead><tr><th>Event</th><th>Attributes (raw)</th></tr></thead><tbody>${events
                .map(
                  (x) =>
                    `<tr><td><code>${e(x.type)}</code></td><td>${Object.entries(x.attributes)
                      .map(([k, v]) => `${e(k)}=<code>${e(v)}</code>`)
                      .join("<br>")}</td></tr>`,
                )
                .join("")}</tbody></table>`
            : "<p>No CrossVM events in this transaction.</p>"
        }
<h3>Correlations (exact evidence only)</h3><table><thead><tr><th>Relation</th><th>Confidence</th><th>Explanation</th></tr></thead><tbody>${d.transaction.correlations.map((c) => `<tr><td>${e(String(c["relation"]))}</td><td>${e(String(c["confidence"]))}</td><td>${e(String(c["explanation"]))}</td></tr>`).join("") || "<tr><td colspan=3>none</td></tr>"}</tbody></table>
<h3>Trace / subscription capabilities</h3><table><tbody>${traces.map((t) => `<tr><td><code>${e(t.method)}</code></td><td>${t.available ? "available" : "unavailable"}</td><td><small>${e(t.detail)}</small></td></tr>`).join("")}</tbody></table>
<p class="note">${e(d.transaction.limitations[1] ?? "")}</p>`
      : "<p>No transaction was supplied (use --tx &lt;hash&gt;).</p>"
  }</section>
<section id="p-evidence"><table><thead><tr><th>ID</th><th>Source</th><th>Endpoint</th><th>Observed</th><th>Outcome</th></tr></thead><tbody>${evRows}</tbody></table></section>
</div></main></body></html>`;
}
