import React, { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { AgentAnalysis, AnalysisFinding, KeyAnalysis } from "../../src/agent/analyze.ts";
import { denomName, fmtCap, qor, shortHex, utc } from "./lib/format.ts";
import { ADDRESS, REST, latestHeight } from "./lib/chain.ts";
import type { LiveResult } from "./lib/live.ts";

// The chain SDK is large, so it loads only when someone runs an analysis.
const analyzeLive = (address: string) => import("./lib/live.ts").then((m) => m.analyzeLive(address));
import { ed25519 } from "@noble/curves/ed25519";
import {
  MemoryNonceStore,
  newNonce,
  parseIntent,
  signIntent,
  verifyIntent,
  type IntentVerdict,
} from "../../src/agent/intent.ts";
import { checkPolicy, parseQor, type Policy } from "../../src/agent/policy.ts";
import { analyzeAgent } from "../../src/agent/analyze.ts";
import proof from "./proof.json";

const nonces = new MemoryNonceStore();

/** The account that holds the QoreTrail example agent on the Diana testnet (throwaway, no value). */
const DEMO_ACCOUNT = "qor14kxn8utcs8g6dyz8tudksztp0q7y4fczh08jea";
const EXPLORER_TX = "https://explore.qore.network/tx/";
const REPO = "https://github.com/Datwebguy/qoretrail";
const ease = [0.2, 0.7, 0.2, 1] as const;

function Reveal({
  children,
  delay = 0,
  className = "",
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 16 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={{ duration: 0.6, ease, delay }}
    >
      {children}
    </motion.div>
  );
}

function Mark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 33 33" className={className} aria-hidden>
      <path
        d="M17.08 22.46A9 9 0 1 1 22.46 17.08"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
      <circle cx="23.4" cy="23.4" r="2.1" fill="currentColor" />
      <circle cx="27" cy="27" r="1.6" fill="currentColor" opacity=".75" />
      <circle cx="30.1" cy="30.1" r="1.15" fill="currentColor" opacity=".5" />
    </svg>
  );
}

const SEV: Record<string, string> = {
  high: "text-bad bg-bad/10",
  medium: "text-warn bg-warn/10",
  low: "text-dim bg-violet/10",
  info: "text-faint bg-violet/[0.06]",
};
const SEV_LABEL: Record<string, string> = { high: "High", medium: "Medium", low: "Low", info: "Note" };

function Badge({ cls, children }: { cls: string; children: ReactNode }) {
  return (
    <span
      className={`inline-flex h-6 items-center whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium ${cls}`}
    >
      {children}
    </span>
  );
}

function Provenance({ kind }: { kind: "live" | "recorded" }) {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border border-line-2 px-2.5 text-[11.5px] text-dim">
      <i
        className="size-1.5 rounded-[2px]"
        style={{ background: kind === "live" ? "var(--color-live)" : "var(--color-hist)" }}
      />
      {kind === "live" ? "Live read" : "Recorded on testnet"}
    </span>
  );
}

function DemoClip({ name, label }: { name: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-4">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex items-center gap-2 rounded-full border border-line-2 bg-white px-3.5 py-1.5 text-[13px] font-medium text-violet transition hover:bg-violet/10"
      >
        <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden>
          <path d="M4 2.5v11l9-5.5z" fill="currentColor" />
        </svg>
        {open ? "Hide demo" : label}
      </button>
      {open && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease }}
          className="edge glass mt-3 max-w-3xl overflow-hidden rounded-2xl p-2"
        >
          <video
            className="w-full rounded-xl bg-ink-2"
            src={`${import.meta.env.BASE_URL}demos/${name}.mp4`}
            poster={`${import.meta.env.BASE_URL}demos/${name}.jpg`}
            controls
            autoPlay
            muted
            playsInline
            preload="metadata"
          />
        </motion.div>
      )}
    </div>
  );
}

function HowTo({ steps }: { steps: string[] }) {
  return (
    <div className="mt-5 max-w-2xl">
      <div className="fig mb-2">How to use</div>
      <ol className="grid gap-2">
        {steps.map((t, i) => (
          <li
            key={i}
            className="grid grid-cols-[24px_1fr] items-start gap-3 text-[14px] leading-relaxed text-dim"
          >
            <span className="mt-0.5 grid size-6 place-items-center rounded-full bg-violet/10 font-mono text-[12px] text-violet">
              {i + 1}
            </span>
            <span>{t}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function SectionHead({
  fig,
  title,
  sub,
  steps,
  demo,
}: {
  fig: string;
  title: string;
  sub: string;
  steps?: string[];
  demo?: { name: string; label: string };
}) {
  return (
    <Reveal className="mb-8 max-w-3xl">
      <div className="fig mb-4">{fig}</div>
      <h2 className="text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] sm:text-[34px]">{title}</h2>
      <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-dim">{sub}</p>
      {steps && <HowTo steps={steps} />}
      {demo && <DemoClip name={demo.name} label={demo.label} />}
    </Reveal>
  );
}

/* ---------- nav ---------- */
function Nav({ height }: { height: string | null }) {
  const go = (id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-white/70 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <button
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          className="flex items-center gap-2.5"
          aria-label="QoreTrail home"
        >
          <Mark className="size-6 text-violet" />
          <span className="text-[15px] font-semibold tracking-[-0.01em]">QoreTrail</span>
        </button>
        <nav className="ml-4 hidden items-center gap-1 md:flex" aria-label="Sections">
          {(
            [
              ["analyze", "Analyze"],
              ["plan", "Plan"],
              ["proof", "Proof run"],
              ["verify", "Verify a request"],
              ["how", "How it works"],
            ] as const
          ).map(([id, l]) => (
            <button
              key={id}
              onClick={() => go(id)}
              className="rounded-md px-3 py-1.5 text-[13.5px] text-dim transition-colors hover:bg-violet/10 hover:text-fg"
            >
              {l}
            </button>
          ))}
          <a
            href={REPO}
            target="_blank"
            rel="noreferrer"
            className="rounded-md px-3 py-1.5 text-[13.5px] text-dim transition-colors hover:bg-violet/10 hover:text-fg"
          >
            Source
          </a>
        </nav>
        <div
          className="ml-auto flex items-center gap-2 rounded-full border border-line-2 bg-panel/60 py-1.5 pl-2.5 pr-3 text-[12.5px]"
          title="Read live from the testnet"
        >
          <span className="relative flex size-2">
            <span
              className={`absolute inline-flex size-full rounded-full ${height ? "animate-ping bg-ok/60" : ""}`}
            />
            <span className={`relative inline-flex size-2 rounded-full ${height ? "bg-ok" : "bg-faint"}`} />
          </span>
          <span className="hidden text-dim sm:inline">Diana testnet</span>
          <span className="font-mono text-fg">{height ? Number(height).toLocaleString("en-US") : "—"}</span>
        </div>
      </div>
    </header>
  );
}

/* ---------- hero ---------- */
function Concept() {
  const nodes = [
    { y: 30, t: "Owner", s: "signs the rules once" },
    { y: 140, t: "Rules on chain", s: "per payment · per day · expiry" },
    { y: 250, t: "Agent", s: "only asks to pay" },
  ];
  return (
    <svg viewBox="0 0 560 340" className="w-full max-w-[520px]" aria-hidden>
      <defs>
        <linearGradient id="g-l" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5b47e0" />
          <stop offset="1" stopColor="#3aa0e8" />
        </linearGradient>
      </defs>
      <path d="M70 76 V 140 M70 186 V 250" stroke="url(#g-l)" strokeWidth="1.6" fill="none" />
      {nodes.map((n, i) => (
        <motion.g
          key={n.t}
          initial={{ opacity: 0, x: -10 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.6, ease, delay: 0.15 + i * 0.15 }}
        >
          <rect x="20" y={n.y} width="100" height="46" rx="12" fill="#ffffff" stroke="rgba(91,71,224,.35)" />
          <circle cx="70" cy={n.y + 23} r="5" fill="#ffffff" stroke="#5b47e0" strokeWidth="1.8" />
          <text
            x="140"
            y={n.y + 20}
            fill="#17142b"
            fontSize="15"
            fontFamily="Geist, sans-serif"
            fontWeight="500"
          >
            {n.t}
          </text>
          <text x="140" y={n.y + 38} fill="#6b6886" fontSize="12" fontFamily="Geist, sans-serif">
            {n.s}
          </text>
        </motion.g>
      ))}
      <motion.g initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.9 }}>
        <rect
          x="380"
          y="104"
          width="160"
          height="118"
          rx="14"
          fill="rgba(12,138,100,.07)"
          stroke="rgba(12,138,100,.35)"
        />
        <text x="398" y="132" fill="#0c8a64" fontSize="12" fontFamily="Geist Mono, monospace">
          THE CHAIN DECIDES
        </text>
        <text x="398" y="160" fill="#17142b" fontSize="13" fontFamily="Geist, sans-serif">
          0.5 QOR allowed
        </text>
        <text x="398" y="184" fill="#17142b" fontSize="13" fontFamily="Geist, sans-serif">
          5 QOR refused
        </text>
        <text x="398" y="208" fill="#6b6886" fontSize="11" fontFamily="Geist, sans-serif">
          recorded, not simulated
        </text>
      </motion.g>
      <path d="M330 163 H 380" stroke="rgba(91,71,224,.4)" strokeDasharray="3 4" fill="none" />
    </svg>
  );
}

function Hero({
  onSubmit,
  busy,
  value,
  setValue,
}: {
  onSubmit: (a: string) => void;
  busy: boolean;
  value: string;
  setValue: (v: string) => void;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(value.trim());
  };
  return (
    <section className="relative mx-auto max-w-6xl px-4 pb-10 pt-16 sm:px-6 sm:pt-24">
      <div className="grid items-center gap-12 lg:grid-cols-[1.3fr_1fr]">
        <div>
          <Reveal>
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-line-2 bg-panel/50 px-3 py-1 text-[12.5px] text-dim">
              <span className="size-1.5 rounded-full bg-violet" />
              Read-only analysis. Signing runs on the testnet only.
            </div>
          </Reveal>
          <Reveal delay={0.05}>
            <h1 className="text-[38px] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-[56px]">
              See the worst your AI agent can do{" "}
              <span className="bg-gradient-to-b from-[#5b47e0] to-[#9a7bf7] bg-clip-text text-transparent">
                before you give it money.
              </span>
            </h1>
          </Reveal>
          <Reveal delay={0.1}>
            <p className="mt-6 max-w-xl text-[16px] leading-relaxed text-dim">
              Agents that hold a spending key are easy to misconfigure. Paste a QoreChain account to see what
              its agent keys can really do, check that against your own policy, and plan safe limits before
              you link anything. Every number in an analysis is read from the chain.
            </p>
          </Reveal>
          <Reveal delay={0.15}>
            <form
              id="analyze-form"
              onSubmit={submit}
              className="edge glass mt-8 flex max-w-xl items-center gap-3 rounded-xl px-4 py-3 transition-shadow focus-within:shadow-[0_0_0_4px_rgba(91,71,224,.12)]"
            >
              <input
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="qor1… account address"
                className="min-w-0 flex-1 bg-transparent font-mono text-[13.5px] outline-none placeholder:font-sans placeholder:text-faint"
                aria-label="Account address"
                spellCheck={false}
                autoComplete="off"
              />
              <button
                disabled={busy}
                className="rounded-lg bg-violet px-4 py-1.5 text-[13px] font-medium text-white transition hover:brightness-110 disabled:opacity-60"
              >
                {busy ? "Reading…" : "Analyze"}
              </button>
            </form>
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-faint">
              <button
                type="button"
                onClick={() => {
                  setValue(DEMO_ACCOUNT);
                  onSubmit(DEMO_ACCOUNT);
                }}
                className="text-violet underline-offset-4 hover:underline"
              >
                Try an example agent
              </button>
              <span>It is a throwaway testnet account that our own runs use.</span>
            </div>
            <HowTo
              steps={[
                "Paste a QoreChain account (it starts with qor1), or tap the example agent.",
                "Read the most each agent key could ever move, and what it can reach.",
                "Check it against your own limits below.",
              ]}
            />
            <div className="flex flex-wrap gap-x-3">
              <DemoClip name="qoretrail-demo" label="Watch the 2-minute video" />
              <DemoClip name="analyze" label="Watch a short demo" />
            </div>
          </Reveal>
        </div>
        <div className="relative flex justify-center lg:justify-end">
          <div
            aria-hidden
            className="pointer-events-none absolute left-1/2 top-1/2 size-[380px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(124,108,242,.22),rgba(90,150,255,.08)_45%,transparent_70%)] blur-2xl"
          />
          <Concept />
        </div>
      </div>
    </section>
  );
}

/* ---------- results ---------- */
function FindingRow({ f }: { f: AnalysisFinding }) {
  return (
    <li className="grid grid-cols-[64px_1fr] gap-3 py-2.5 text-[13.5px]">
      <Badge cls={SEV[f.severity] ?? SEV["info"]!}>{SEV_LABEL[f.severity]}</Badge>
      <span className="leading-relaxed text-dim">{f.text}</span>
    </li>
  );
}

function KeyCard({ k }: { k: KeyAnalysis }) {
  const active = k.status === "active";
  return (
    <div className="edge glass overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4 sm:px-6">
        <span className="text-[15px] font-medium">{k.label}</span>
        <Badge cls={active ? "text-ok bg-ok/10" : "text-bad bg-bad/10"}>
          {k.status === "active" ? "Active" : k.status === "expired" ? "Expired" : "Revoked"}
        </Badge>
        <span className="text-[12.5px] text-faint">
          {active
            ? `expires ${utc(k.expiresAtIso)} · ${k.utcDaysUntilExpiry} UTC day${k.utcDaysUntilExpiry === 1 ? "" : "s"}`
            : `expiry ${k.expiresAtIso.slice(0, 10)}`}
        </span>
        <span className="ml-auto flex flex-wrap gap-1.5">
          {k.permissions.map((p) => (
            <span
              key={p}
              className="rounded-md border border-line-2 px-2 py-0.5 font-mono text-[11.5px] text-dim"
            >
              {p}
            </span>
          ))}
        </span>
      </div>
      {!active ? (
        <p className="px-5 py-5 text-[13.5px] text-dim sm:px-6">
          This key can no longer act, so it adds nothing to the worst case.
        </p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-px bg-line">
          {k.denoms.length > 0 && (
            <div className="bg-panel/80 px-5 py-5 sm:px-6">
              <div className="fig mb-3">If this key is fully hijacked it can move at most</div>
              <div className="scroll-x overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="text-[12px] text-faint">
                      <th className="pb-2 pr-2 align-bottom font-normal sm:pr-4">Token</th>
                      <th className="pb-2 pr-2 align-bottom font-normal sm:pr-4">Per payment</th>
                      <th className="pb-2 pr-2 align-bottom font-normal sm:pr-4">Per UTC day</th>
                      <th className="pb-2 font-normal">Until expiry (upper bound)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {k.denoms.map((d) => (
                      <tr key={d.denom} className="border-t border-line text-[14px]">
                        <td className="py-2.5 pr-4 font-medium">{denomName(d.denom)}</td>
                        <td
                          className={`py-2.5 pr-4 font-mono text-[13px] ${d.perTx.kind === "unbounded" ? "text-bad" : ""}`}
                        >
                          {fmtCap(d.denom, d.perTx)}
                        </td>
                        <td
                          className={`py-2.5 pr-4 font-mono text-[13px] ${d.daily.kind === "unbounded" ? "text-bad" : ""}`}
                        >
                          {fmtCap(d.denom, d.daily)}
                        </td>
                        <td
                          className={`py-2.5 font-mono text-[13px] ${d.untilExpiry.kind === "unbounded" ? "text-bad" : ""}`}
                        >
                          {fmtCap(d.denom, d.untilExpiry)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-[12.5px] text-faint">
                Governing rule:{" "}
                {k.governingRule.source === "none"
                  ? "none found"
                  : `${k.governingRule.source === "key" ? "the key's own rule" : "the account rule"} “${k.governingRule.id}”`}
                .
              </p>
            </div>
          )}
          {k.reach.length > 0 && (
            <div className="bg-panel/80 px-5 py-5 sm:px-6">
              <div className="fig mb-3">What it can reach</div>
              <ul className="grid gap-2 text-[13.5px] leading-relaxed text-dim">
                {k.reach.map((r, i) => (
                  <li key={i} className="grid grid-cols-[14px_1fr] gap-2">
                    <span className="mt-[9px] size-1.5 rounded-full bg-violet/70" />
                    <span>{r.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {k.findings.length > 0 && (
            <div className="bg-panel/80 px-5 py-4 sm:px-6">
              <div className="fig mb-1">Findings</div>
              <ul className="divide-y divide-line">
                {k.findings.map((f, i) => (
                  <FindingRow key={i} f={f} />
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Results({ r }: { r: LiveResult }) {
  const a: AgentAnalysis = r.analysis;
  const all = [...a.findings, ...a.keys.flatMap((k) => k.findings)];
  const count = (s: string) => all.filter((f) => f.severity === s).length;
  const active = a.keys.filter((k) => k.status === "active").length;
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease }}
      className="grid grid-cols-[minmax(0,1fr)] gap-4"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Provenance kind="live" />
        <span className="font-mono text-[12.5px] text-dim">{shortHex(a.address, 14, 8)}</span>
        <span className="text-[12.5px] text-faint">
          read {utc(a.observedAt)} from {REST.replace("https://", "")}
        </span>
      </div>
      <div className="edge glass grid grid-cols-2 overflow-hidden rounded-2xl md:grid-cols-4">
        {(
          [
            ["Agent keys", `${a.keys.length}`],
            ["Active", `${active}`],
            ["High findings", `${count("high")}`],
            ["Medium findings", `${count("medium")}`],
          ] as const
        ).map(([k, v], i) => (
          <div
            key={k}
            className={`px-5 py-4 ${i % 2 ? "border-l border-line" : ""} ${i > 1 ? "border-t border-line md:border-t-0" : ""} ${i === 2 ? "md:border-l" : ""}`}
          >
            <div className="text-[12.5px] text-faint">{k}</div>
            <div
              className={`mt-1 font-mono text-[22px] ${k === "High findings" && v !== "0" ? "text-bad" : k === "Medium findings" && v !== "0" ? "text-warn" : ""}`}
            >
              {v}
            </div>
          </div>
        ))}
      </div>
      {a.keys.length === 0 && (
        <div className="edge glass rounded-2xl px-6 py-6 text-[14px] text-dim">
          No agent keys are linked to this account, so no agent can act for it.
        </div>
      )}
      {a.keys.map((k) => (
        <KeyCard key={k.pubkeyHex} k={k} />
      ))}
      <PolicyPanel a={a} />
      {a.window && (
        <div className="edge glass rounded-2xl px-5 py-4 text-[13.5px] text-dim sm:px-6">
          <span className="text-fg">EVM window: </span>
          {a.window.live
            ? `open, ${a.window.remainingBlocks} blocks, ${a.window.remainingTxs} transactions and ${qor(a.window.remainingValueUqor)} left${a.window.nativeOnly ? ", native transfers only" : ""}${a.window.allowedTargets.length ? `, ${a.window.allowedTargets.length} allowed target(s)` : ""}.`
            : "none open."}
          {!a.window.live && a.address === DEMO_ACCOUNT && proof.window && (
            <span className="mt-2 block text-[12.5px] text-faint">
              <Provenance kind="recorded" /> Last recorded window on this account (
              {utc(proof.window.observedAt)}): {proof.window.remainingBlocks} blocks,{" "}
              {proof.window.remainingTxs} transactions and {qor(BigInt(proof.window.remainingValueUqor))} left
              {proof.window.nativeOnly ? ", native transfers only" : ""}. Sealed in the evidence set.
            </span>
          )}
        </div>
      )}
      {[...r.notes, ...a.findings.map((f) => f.text)].length > 0 && (
        <ul className="grid gap-1.5 px-1 text-[12.5px] text-faint">
          {r.notes.map((n, i) => (
            <li key={`n${i}`}>{n}</li>
          ))}
        </ul>
      )}
      <details className="edge glass rounded-2xl px-5 py-4 sm:px-6">
        <summary className="cursor-pointer text-[13.5px] text-dim">
          How to read this, and what was read from the chain
        </summary>
        <ul className="mt-3 grid gap-1.5 text-[12.5px] leading-relaxed text-faint">
          {a.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
        <div className="scroll-x mt-4 overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="text-faint">
                <th className="pb-2 pr-3 font-normal">Read</th>
                <th className="pb-2 pr-3 font-normal">HTTP</th>
                <th className="pb-2 pr-3 font-normal">Bytes</th>
                <th className="pb-2 font-normal">SHA-256 of the response</th>
              </tr>
            </thead>
            <tbody className="font-mono text-dim">
              {r.reads.map((x) => (
                <tr key={x.url} className="border-t border-line">
                  <td className="py-2 pr-3 font-sans text-fg">{x.label}</td>
                  <td className="py-2 pr-3">{x.status ?? "error"}</td>
                  <td className="py-2 pr-3">{x.bytes}</td>
                  <td className="py-2" title={x.sha256 ?? x.error}>
                    {x.sha256 ? shortHex(x.sha256, 16, 8) : x.error}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-[12.5px] text-faint">
          The CLI records the same responses as sealed evidence:{" "}
          <span className="font-mono">
            qoretrail agent inspect {shortHex(a.address, 10, 6)} --evidence-dir ./evidence
          </span>
          .
        </p>
      </details>
    </motion.div>
  );
}

function Analyzer() {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LiveResult | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const run = async (address: string) => {
    setError(null);
    if (!ADDRESS.test(address)) {
      setError("Enter a QoreChain account address that starts with qor1.");
      return;
    }
    setBusy(true);
    try {
      const r = await analyzeLive(address);
      setResult(r);
      setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Hero onSubmit={run} busy={busy} value={value} setValue={setValue} />
      <section id="analyze" ref={ref} className="mx-auto max-w-6xl scroll-mt-20 px-4 pb-16 sm:px-6">
        <AnimatePresence mode="wait">
          {error && (
            <motion.div
              key="err"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="rounded-xl border border-bad/30 bg-bad/10 px-5 py-4 text-[14px] text-bad"
            >
              {error}
            </motion.div>
          )}
          {!error && result && <Results key={result.analysis.observedAt} r={result} />}
        </AnimatePresence>
      </section>
    </>
  );
}

/* ---------- policy check (inside results) ---------- */
function NumField({
  label,
  value,
  set,
  unit,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  unit: string;
}) {
  return (
    <label className="grid gap-1.5 text-[12.5px] text-faint">
      {label}
      <span className="flex items-center gap-2 rounded-lg border border-line-2 bg-ink-2 px-3 py-2 focus-within:border-violet/50">
        <input
          value={value}
          onChange={(e) => set(e.target.value)}
          inputMode="decimal"
          className="w-full min-w-0 bg-transparent font-mono text-[13px] text-fg outline-none"
        />
        <span className="text-faint">{unit}</span>
      </span>
    </label>
  );
}

function PolicyPanel({ a }: { a: AgentAnalysis }) {
  const [perTx, setPerTx] = useState("1");
  const [daily, setDaily] = useState("6");
  const [days, setDays] = useState("31");
  const policy: Policy = {};
  const bad: string[] = [];
  if (perTx.trim())
    parseQor(perTx) === null ? bad.push("per payment") : (policy.maxPerPaymentQor = perTx.trim());
  if (daily.trim()) parseQor(daily) === null ? bad.push("per day") : (policy.maxPerDayQor = daily.trim());
  if (days.trim())
    Number.isFinite(Number(days)) && Number(days) >= 0
      ? (policy.maxExpiryDays = Number(days))
      : bad.push("expiry");
  const result = bad.length ? null : checkPolicy(a, policy, new Date());
  const json = JSON.stringify(policy, null, 2);
  return (
    <div className="edge glass rounded-2xl p-5 sm:p-6">
      <div className="fig mb-1">Check it against your policy</div>
      <p className="mb-4 text-[13.5px] leading-relaxed text-dim">
        Say what you intend the agent to be able to do. QoreTrail compares that with what the chain actually
        enforces, and fails loudly when they differ.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <NumField label="Most per payment" value={perTx} set={setPerTx} unit="QOR" />
        <NumField label="Most per UTC day" value={daily} set={setDaily} unit="QOR" />
        <NumField label="Furthest expiry" value={days} set={setDays} unit="days" />
      </div>
      <div className="mt-4">
        {bad.length > 0 ? (
          <p className="text-[13.5px] text-warn">
            Fix the {bad.join(", ")} value: use a number with at most 6 decimals.
          </p>
        ) : result && result.ok ? (
          <div className="flex items-center gap-3">
            <Badge cls="text-ok bg-ok/10">Within policy</Badge>
            <span className="text-[13.5px] text-dim">
              {result.checked.length} rules checked against the live rules.
            </span>
          </div>
        ) : (
          result && (
            <div>
              <Badge cls="text-bad bg-bad/10">Policy violated</Badge>
              <ul className="mt-3 grid gap-1.5 text-[13.5px] text-dim">
                {result.violations.map((x, i) => (
                  <li key={i} className="grid grid-cols-[14px_1fr] gap-2">
                    <span className="mt-[9px] size-1.5 rounded-full bg-bad/80" />
                    <span>
                      <span className="text-fg">{x.key ?? "Account"}:</span> {x.text}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )
        )}
      </div>
      <details className="mt-4">
        <summary className="cursor-pointer text-[12.5px] text-faint">Run the same check in CI</summary>
        <pre className="scroll-x mt-3 overflow-x-auto rounded-lg border border-line-2 bg-ink-2 p-3 font-mono text-[12px] leading-relaxed text-dim">{`# policy.json\n${json}\n\nqoretrail agent check ${shortHex(a.address, 12, 6)} --policy policy.json   # exits 1 on any violation`}</pre>
      </details>
    </div>
  );
}

/* ---------- plan before you link ---------- */
function Planner() {
  const [perTx, setPerTx] = useState("1");
  const [daily, setDaily] = useState("3");
  const [hours, setHours] = useState("24");
  const a = parseQor(perTx),
    d = parseQor(daily),
    h = Number(hours);
  const ok = a !== null && d !== null && Number.isFinite(h) && h > 0 && h <= 720;
  let worst: AgentAnalysis["keys"][number] | null = null;
  if (ok) {
    const now = new Date();
    worst =
      analyzeAgent(
        {
          address: "(proposed)",
          observedAt: now.toISOString(),
          accountRules: [
            {
              id: "proposed",
              enabled: true,
              perTxLimit: a,
              dailyLimit: d,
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
              expiryUnix: BigInt(Math.floor(now.getTime() / 1000 + h * 3600)),
              label: "proposed",
              revoked: false,
              hasSpendRule: false,
            },
          ],
          window: null,
          permissionSchema: null,
        },
        now,
      ).keys[0] ?? null;
  }
  const cap = worst?.denoms[0];
  return (
    <section id="plan" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
      <SectionHead
        fig="Plan before you link"
        title="Know the worst case before you sign anything."
        sub="Try limits and a lifetime to see the most an agent could ever move. Nothing is sent: it is computed in your browser."
        steps={[
          "Enter the most the agent may pay at once, and the most per day.",
          "Set how long its key should last.",
          "Read the worst case. Happy with it? Copy the command at the bottom to apply it.",
        ]}
        demo={{ name: "plan", label: "Watch a short demo" }}
      />
      <Reveal>
        <div className="edge glass grid gap-6 rounded-2xl p-5 sm:p-6 lg:grid-cols-[1fr_1.2fr]">
          <div className="grid gap-3">
            <NumField label="Limit per payment" value={perTx} set={setPerTx} unit="QOR" />
            <NumField label="Limit per UTC day" value={daily} set={setDaily} unit="QOR" />
            <NumField label="Key lifetime" value={hours} set={setHours} unit="hours" />
          </div>
          <div className="grid content-center gap-3">
            {cap && worst ? (
              <>
                <div className="text-[12.5px] text-faint">
                  If the agent is fully hijacked, it can move at most
                </div>
                <div className="font-mono text-[34px] leading-none tracking-tight">
                  {fmtCap("uqor", cap.untilExpiry)}
                </div>
                <div className="text-[13.5px] text-dim">
                  over {worst.utcDaysUntilExpiry} UTC day{worst.utcDaysUntilExpiry === 1 ? "" : "s"}, at{" "}
                  {fmtCap("uqor", cap.perTx)} per payment and {fmtCap("uqor", cap.daily)} per day. It counts
                  every remaining UTC day at the full daily cap.
                </div>
                <CmdBox
                  label="Happy with these limits? Run this to apply them:"
                  cmd={`qoretrail agent link --per-tx ${perTx} --daily ${daily} --hours ${hours}`}
                />
              </>
            ) : (
              <p className="text-[13.5px] text-warn">
                Enter QOR amounts (up to 6 decimals) and a lifetime of 1 to 720 hours.
              </p>
            )}
          </div>
        </div>
      </Reveal>
    </section>
  );
}

/* ---------- why ---------- */
function Why() {
  const items = [
    [
      "Before you fund an agent",
      "Run its limits through the analyzer. See the real worst case, in tokens, not a guess. Fix a missing daily limit or an expiry that is months away before it costs anything.",
    ],
    [
      "While an agent runs",
      "Check the live account against your written policy in CI. If a rule is replaced or loosened later, the check fails the same day.",
    ],
    [
      "When you must show someone",
      "Hand over sealed evidence: the chain's own accept and refuse decisions, verifiable offline by anyone, with the transaction links.",
    ],
  ] as const;
  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
      <SectionHead
        fig="Why use it"
        title="Agent permissions are easy to get wrong."
        sub="A zero means no limit. A per-token entry replaces the rule's own limits. Rules are replaced as a whole. QoreTrail turns that into one answer you can act on."
      />
      <div className="grid gap-4 md:grid-cols-3">
        {items.map(([t, d], i) => (
          <Reveal key={t} delay={i * 0.06}>
            <div className="edge glass h-full rounded-2xl p-6">
              <div className="text-[17px] font-medium">{t}</div>
              <p className="mt-2 text-[14px] leading-relaxed text-dim">{d}</p>
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

/* ---------- proof ---------- */
const OUTCOME: Record<string, [string, string]> = {
  paid: ["Paid", "text-ok bg-ok/10"],
  refused_in_block: ["Refused by the chain", "text-warn bg-warn/10"],
};

function Proof() {
  const copy = "node dist/cli/main.js evidence verify evidence/diana-2026-12-01";
  const [done, setDone] = useState(false);
  return (
    <section id="proof" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
      <SectionHead
        fig="Proof run"
        title="The chain enforced the limits. We only asked."
        sub="We linked an agent with spending limits on the testnet and asked it to pay. The chain, not our code, accepted or refused every payment. Each row below is one attempt."
        steps={[
          "Read the outcome and the reason the chain gave.",
          "Open a transaction link to see it in the explorer.",
          "Run the command under the table to verify all the evidence offline.",
        ]}
        demo={{ name: "proof", label: "Watch a short demo" }}
      />
      <Reveal>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Provenance kind="recorded" />
          <span className="text-[12.5px] text-faint">
            {proof.network}, {utc(proof.payments[0]!.observedAt)} to{" "}
            {utc(proof.payments[proof.payments.length - 1]!.observedAt)}. Not live: each row is a sealed
            record in the repository.
          </span>
        </div>
        <div className="mb-4 grid grid-cols-3 overflow-hidden rounded-2xl border border-line bg-white/70 text-center">
          {(
            [
              [String(proof.payments.length), "decisions by the chain"],
              [String(proof.payments.filter((x) => x.outcome !== "paid").length), "refused over the limits"],
              [String(proof.runsVerified), "sealed runs, all verified"],
            ] as const
          ).map(([n, l], i) => (
            <div key={l} className={`px-3 py-4 ${i ? "border-l border-line" : ""}`}>
              <div className="font-mono text-[26px] text-fg">{n}</div>
              <div className="mt-0.5 text-[12.5px] text-faint">{l}</div>
            </div>
          ))}
        </div>
        <div className="edge glass overflow-hidden rounded-2xl">
          <div className="scroll-x overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line text-[12px] text-faint">
                  <th className="px-5 py-3 font-normal">Time (UTC)</th>
                  <th className="px-3 py-3 font-normal">Attempt</th>
                  <th className="px-3 py-3 font-normal">Outcome</th>
                  <th className="px-3 py-3 font-normal">The chain's reason</th>
                  <th className="px-5 py-3 font-normal">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {proof.payments.map((p) => {
                  const [label, cls] = OUTCOME[p.outcome] ?? [p.outcome, "text-dim bg-violet/10"];
                  return (
                    <tr key={p.recordId} className="border-b border-line align-top last:border-0">
                      <td className="px-5 py-3.5 font-mono text-[12.5px] text-dim">
                        {p.observedAt.slice(11, 19)}
                      </td>
                      <td className="px-3 py-3.5 font-mono text-[13px]">
                        {qor(BigInt(p.uqor))}
                        <span className="ml-2 text-[11px] text-faint">
                          {p.to.startsWith("0x") ? "EVM" : "native"}
                        </span>
                      </td>
                      <td className="px-3 py-3.5">
                        <Badge cls={cls}>{label}</Badge>
                      </td>
                      <td className="px-3 py-3.5 text-[13px] leading-relaxed text-dim">
                        {p.reason
                          ? p.reason.replace(/: spending limit exceeded$/, "")
                          : "Accepted and executed."}
                      </td>
                      <td className="px-5 py-3.5">
                        {p.txHash ? (
                          <a
                            href={`${EXPLORER_TX}${p.txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-[12.5px] text-violet underline-offset-4 hover:underline"
                          >
                            {shortHex(p.txHash, 8, 6)}
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <div className="mt-5 grid gap-4 md:grid-cols-[1fr_auto] md:items-center">
          <p className="max-w-2xl text-[13.5px] leading-relaxed text-dim">
            Every row is a sealed evidence record derived from the transaction as read back from the chain (
            {proof.runsVerified} runs, all verified). Check them yourself, offline, with no network access:
          </p>
          <button
            onClick={() => {
              void navigator.clipboard?.writeText(copy);
              setDone(true);
              setTimeout(() => setDone(false), 1200);
            }}
            className="rounded-lg border border-line-2 bg-panel/60 px-3 py-2 text-left font-mono text-[12px] text-dim transition-colors hover:text-fg"
            title="Copy"
          >
            {done ? "copied" : copy}
          </button>
        </div>
      </Reveal>
    </section>
  );
}

/* ---------- verify a signed request ---------- */
function CmdBox({ cmd, label }: { cmd: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="rounded-lg border border-line-2 bg-ink-2 p-3">
      {label && <div className="mb-1.5 text-[12px] text-faint">{label}</div>}
      <div className="flex items-start gap-3">
        <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-[12.5px] leading-relaxed text-dim">
          {cmd}
        </code>
        <button
          onClick={() => {
            void navigator.clipboard?.writeText(cmd);
            setDone(true);
            setTimeout(() => setDone(false), 1200);
          }}
          className="shrink-0 rounded-md border border-line-2 bg-white px-2.5 py-1 text-[12px] font-medium text-violet transition hover:bg-violet/10"
        >
          {done ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function RequestSummary({ text }: { text: string }) {
  let i = null as ReturnType<typeof parseIntent>;
  try {
    const j = JSON.parse(text) as { text?: unknown };
    if (typeof j.text === "string") i = parseIntent(j.text);
  } catch {
    /* an unparsable request has no summary */
  }
  if (!i) return null;
  const rows: [string, string][] = [
    ["Asks to pay", qor(i.uqor)],
    ["To", shortHex(i.to, 12, 8)],
    ["From account", shortHex(i.account, 12, 8)],
    ["Signed by key", shortHex(i.keyHex, 10, 6)],
    ["Expires", utc(i.expiresAt)],
  ];
  return (
    <div className="mt-4 rounded-xl border border-line bg-white/70 p-4">
      <div className="fig mb-2">The request</div>
      <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-1.5 text-[13.5px]">
        {rows.map(([k, v]) => (
          <React.Fragment key={k}>
            <dt className="text-faint">{k}</dt>
            <dd className="font-mono text-[13px] text-fg">{v}</dd>
          </React.Fragment>
        ))}
      </dl>
      <details className="mt-3">
        <summary className="cursor-pointer text-[12.5px] text-faint">Show the raw signed text</summary>
        <pre className="scroll-x mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11.5px] text-dim">
          {text}
        </pre>
      </details>
    </div>
  );
}

function VerifyRequest() {
  const [text, setText] = useState("");
  const [mine, setMine] = useState(false);
  const [verdict, setVerdict] = useState<IntentVerdict | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (input: string) => {
    setErr(null);
    setVerdict(null);
    setBusy(true);
    try {
      const signed = JSON.parse(input) as { text?: unknown; signatureHex?: unknown };
      if (typeof signed.text !== "string" || typeof signed.signatureHex !== "string")
        throw new Error("That is not a signed request. Make one with the command shown below.");
      const account = /^account: (\S+)$/m.exec(signed.text)?.[1];
      if (!account || !ADDRESS.test(account)) throw new Error("The request does not name a valid account.");
      const live = await analyzeLive(account);
      setVerdict(
        verifyIntent(
          { text: signed.text, signatureHex: signed.signatureHex },
          { analysis: live.analysis, chainId: "qorechain-diana", now: new Date(), nonces },
        ),
      );
    } catch (e) {
      setErr(
        e instanceof SyntaxError
          ? "That does not look like a signed request."
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      setBusy(false);
    }
  };
  // A sample is signed in this browser by a throwaway key, so the account's linked keys do not include it.
  // It shows what a forged request looks like: every check passes except the key checks.
  const checkSample = () => {
    const sk = ed25519.utils.randomPrivateKey();
    const now = new Date();
    const signed = signIntent(sk, {
      chainId: "qorechain-diana",
      account: DEMO_ACCOUNT,
      keyHex: Array.from(ed25519.getPublicKey(sk), (x) => x.toString(16).padStart(2, "0")).join(""),
      to: "qor1e6r43qcymdu0mksakklylt35n8k58ns2santd2",
      uqor: 500_000n,
      nonce: newNonce(),
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 300_000).toISOString(),
    });
    const json = JSON.stringify(signed, null, 2);
    setText(json);
    setMine(false);
    void run(json);
  };
  return (
    <section id="verify" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
      <SectionHead
        fig="Authenticated requests"
        title="Check an agent's payment request."
        sub="Before an agent's payment is sent, QoreTrail checks that the request is genuine, recent, used once, and from a key the account actually linked."
        steps={[
          "Press Check a sample request. We make one in your browser, signed by a throwaway key.",
          "Read the result. It is rejected, because the account never linked that key.",
          "Have a real request from your own agent? Press Paste my own request.",
        ]}
        demo={{ name: "verify", label: "Watch a short demo" }}
      />
      <Reveal>
        <div className="edge glass rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={checkSample}
              disabled={busy}
              className="rounded-lg bg-violet px-4 py-2 text-[14px] font-medium text-white transition hover:brightness-110 disabled:opacity-60"
            >
              {busy ? "Checking…" : "Check a sample request"}
            </button>
            <button
              onClick={() => setMine((v) => !v)}
              aria-expanded={mine}
              className="rounded-lg border border-line-2 bg-white px-4 py-2 text-[14px] font-medium text-violet transition hover:bg-violet/10"
            >
              {mine ? "Hide" : "Paste my own request"}
            </button>
          </div>
          {mine && (
            <div className="mt-4 grid gap-3">
              <CmdBox
                label="1. Make a request from your agent's key:"
                cmd="qoretrail agent intent sign <recipient> <amount-in-QOR>"
              />
              <div className="text-[12.5px] text-faint">2. Paste what it prints here, then press Verify.</div>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Paste the signed request here"
                rows={5}
                spellCheck={false}
                aria-label="Signed request"
                className="w-full resize-y rounded-lg border border-line-2 bg-ink-2 p-3 font-mono text-[12.5px] outline-none placeholder:font-sans placeholder:text-faint focus:border-violet/50"
              />
              <div>
                <button
                  onClick={() => void run(text)}
                  disabled={busy || !text.trim()}
                  className="rounded-lg bg-violet px-4 py-1.5 text-[13px] font-medium text-white transition hover:brightness-110 disabled:opacity-50"
                >
                  {busy ? "Checking…" : "Verify"}
                </button>
              </div>
            </div>
          )}
          {text && !mine && <RequestSummary text={text} />}
          {err && <p className="mt-4 text-[13.5px] text-bad">{err}</p>}
          {verdict && (
            <div className="mt-5">
              <div className="mb-3 flex items-center gap-3">
                <Badge cls={verdict.accepted ? "text-ok bg-ok/10" : "text-bad bg-bad/10"}>
                  {verdict.accepted ? "Accepted" : "Rejected"}
                </Badge>
                <Provenance kind="live" />
              </div>
              <p className="mb-2 text-[14px] text-dim">
                {verdict.accepted
                  ? "Every check passed, so this request would be sent to the chain."
                  : `Not sent. ${verdict.checks.find((c) => !c.passed)?.detail ?? ""}.`}
              </p>
              <ul className="divide-y divide-line text-[13px]">
                {verdict.checks.map((c) => (
                  <li key={c.name} className="grid grid-cols-[44px_1fr] gap-3 py-2">
                    <span className={c.passed ? "text-ok" : "text-bad"}>{c.passed ? "pass" : "fail"}</span>
                    <span>
                      <span className="font-mono text-[12px] text-fg">{c.name}</span>
                      <span className="block text-dim">{c.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
              {verdict.advisories.map((a, i) => (
                <p key={i} className="mt-3 text-[12.5px] text-warn">
                  {a}
                </p>
              ))}
            </div>
          )}
        </div>
      </Reveal>
    </section>
  );
}

/* ---------- how it works ---------- */
function How() {
  const steps = [
    [
      "1",
      "Link",
      "The owner signs once, with the post-quantum key, to link an agent key under chain-enforced rules: what it may do, how much per payment, how much per UTC day, and when it expires.",
    ],
    [
      "2",
      "Ask",
      "The agent holds no money and no limits of its own. It signs a payment request and a small gas wallet submits it. Nothing in our code checks an amount.",
    ],
    [
      "3",
      "Prove",
      "The chain accepts or refuses inside the block and records why. QoreTrail reads the transaction back and seals the decision as evidence you can verify offline.",
    ],
  ] as const;
  return (
    <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
      <SectionHead
        fig="How it works"
        title="Three steps, all on chain."
        sub="QoreTrail reads the same state the chain enforces, so the worst case it shows is the one an attacker would face."
      />
      <div className="grid gap-4 md:grid-cols-3">
        {steps.map(([n, t, d], i) => (
          <Reveal key={n} delay={i * 0.06}>
            <div className="edge glass h-full rounded-2xl p-6">
              <div className="font-mono text-[12px] text-violet">{n}</div>
              <div className="mt-3 text-[17px] font-medium">{t}</div>
              <p className="mt-2 text-[14px] leading-relaxed text-dim">{d}</p>
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

/* ---------- app ---------- */
export default function App() {
  const [height, setHeight] = useState<string | null>(null);
  useEffect(() => {
    // Warm the analyzer in the background so the first analysis is fast.
    const warm = () => void import("./lib/live.ts");
    const id = window.setTimeout(warm, 1500);
    return () => window.clearTimeout(id);
  }, []);
  useEffect(() => {
    let live = true;
    const tick = () =>
      latestHeight()
        .then((h) => live && setHeight(h))
        .catch(() => live && setHeight(null));
    tick();
    const id = setInterval(tick, 15_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);
  return (
    <>
      <div className="backdrop" />
      <Nav height={height} />
      <main className="overflow-x-clip">
        <Analyzer />
        <Why />
        <Planner />
        <Proof />
        <VerifyRequest />
        <How />
      </main>
      <footer className="mx-auto mt-6 max-w-6xl border-t border-line px-4 py-10 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4 text-[12.5px] text-faint">
          <div className="flex items-center gap-2.5">
            <Mark className="size-5 text-violet" />
            <span className="text-dim">QoreTrail</span>
            <span>Analysis never signs. Signing commands run on the testnet only.</span>
          </div>
          <span>
            Live reads come from {REST.replace("https://", "")} in your browser. The proof run is recorded.
          </span>
        </div>
      </footer>
    </>
  );
}
