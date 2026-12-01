import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useInView, useScroll, useTransform } from "motion/react";
import Lenis from "lenis";
import snap from "./snapshot.json";

/* ---------- data (all from the live snapshot; nothing invented) ---------- */
type Check = { name: string; passed: boolean | null; detail: string };
type Rec = (typeof snap.records)[number];
const status = snap.status;
const tx = snap.tx.transactions[0]!;
const fmt = (n: string | number) => Number(n).toLocaleString("en-US");
const short = (h: string, a = 8, b = 6) => (h.length > a + b + 1 ? `${h.slice(0, a)}…${h.slice(-b)}` : h);
const height = status.network.blockHeight ?? "";
const verifiedCount = snap.records.filter((r) => r.status === "verified").length;
const captured = snap.capturedAt.replace("T", " ").slice(0, 16) + " UTC";
const allowCount = status.findings.find((f) => f.code === "ALLOWLIST_COUNT");
const param = (k: string) => allowCount?.detail.match(new RegExp(`${k} (\\d+)`))?.[1];

const TITLE: Record<string, string> = {
  NETWORK_IDENTITY: "Connected to the expected network",
  PRECOMPILE_ACTIVE: "CrossVM bridge is active",
  MODULE_ENABLED: "CrossVM is switched on",
  CROSSVM_MESSAGE_ENABLED: "CrossVM calls are not paused",
  ALLOWLIST_STATE: "Targets are configured",
  ALLOWLIST_COUNT: "Target breakdown",
  TRANSACTION: "Transaction succeeded",
  EXECUTION_MODEL: "Ran inside the same transaction",
  MESSAGE_RECORD: "No stored message record",
  GAP: "Internal call is not traceable",
  TRACE_METHOD_UNAVAILABLE: "This node does not offer call tracing",
};
const CLASS: Record<string, [string, string]> = {
  live_observation: ["Live read", "var(--color-live)"],
  historical_observation: ["On-chain record", "var(--color-hist)"],
  simulation: ["Simulation", "var(--color-sim)"],
  source_documented: ["Documented", "var(--color-dim)"],
  inference: ["Inferred", "#ff9f6b"],
  unknown: ["Unknown", "var(--color-faint)"],
  test_fixture: ["Test data", "#e879b9"],
};
const STATUS: Record<string, [string, string]> = {
  verified: ["Verified", "text-ok bg-ok/10"],
  failed: ["Failed", "text-bad bg-bad/10"],
  unverified: ["Not verified", "text-dim bg-white/5"],
  inconclusive: ["Inconclusive", "text-warn bg-warn/10"],
};

/* ---------- small pieces ---------- */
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
      initial={{ opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={{ duration: 0.7, ease, delay }}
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
function Icon({ d, className = "size-4" }: { d: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={d} />
    </svg>
  );
}
const I = {
  ok: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM6.6 10.2l2.3 2.3 4.5-4.9",
  warn: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM10 6v5M10 13.9v.1",
  bad: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM7.3 7.3l5.4 5.4M12.7 7.3l-5.4 5.4",
  dash: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM6.5 10h7",
  chev: "M7.5 4.5 13 10l-5.5 5.5",
  copy: "M7 7h9v9H7zM4 13V4h9",
  search: "M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM17 17l-3.8-3.8",
  x: "M5 5l10 10M15 5 5 15",
  arrow: "M4 10h12M11 5l5 5-5 5",
};
function Chip({ cls }: { cls: string }) {
  const [label, color] = CLASS[cls] ?? [cls, "var(--color-dim)"];
  return (
    <span className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border border-line-2 px-2.5 text-[11.5px] text-dim">
      <i className="size-1.5 rounded-[2px]" style={{ background: color }} />
      {label}
    </span>
  );
}
function Status({ s }: { s: string }) {
  const [label, cls] = STATUS[s] ?? [s, "text-dim bg-white/5"];
  return (
    <span
      className={`inline-flex h-6 items-center whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium ${cls}`}
    >
      {label}
    </span>
  );
}
function Copy({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      aria-label="Copy"
      className={`rounded p-1 transition-colors hover:bg-white/5 ${done ? "text-ok" : "text-faint hover:text-fg"}`}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 900);
      }}
    >
      <Icon d={done ? "M5 10.5l3 3 7-7.5" : I.copy} className="size-3.5" />
    </button>
  );
}
function FindingIcon({ s }: { s: string }) {
  return s === "pass" ? (
    <Icon d={I.ok} className="size-[18px] text-ok" />
  ) : s === "fail" ? (
    <Icon d={I.bad} className="size-[18px] text-bad" />
  ) : (
    <Icon d={I.warn} className="size-[18px] text-warn" />
  );
}
function SectionHead({
  fig,
  title,
  sub,
  aside,
}: {
  fig: string;
  title: ReactNode;
  sub: string;
  aside?: ReactNode;
}) {
  return (
    <Reveal className="mb-8 flex flex-wrap items-end justify-between gap-6">
      <div className="max-w-2xl">
        <div className="fig mb-4">{fig}</div>
        <h2 className="text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] text-fg sm:text-[34px]">
          {title}
        </h2>
        <p className="mt-3 text-[15px] leading-relaxed text-dim">{sub}</p>
      </div>
      {aside}
    </Reveal>
  );
}

/* ---------- smooth scroll ---------- */
let lenis: Lenis | undefined;
const goTo = (id: string) =>
  lenis ? lenis.scrollTo(`#${id}`, { offset: -72 }) : document.getElementById(id)?.scrollIntoView();

/* ---------- nav ---------- */
const NAV = [
  ["readiness", "Readiness"],
  ["transaction", "Transaction"],
  ["targets", "Targets"],
  ["evidence", "Evidence"],
] as const;
function Nav() {
  const [active, setActive] = useState<string>("");
  useEffect(() => {
    const io = new IntersectionObserver(
      (es) => es.forEach((e) => e.isIntersecting && setActive(e.target.id)),
      { rootMargin: "-45% 0px -50% 0px" },
    );
    NAV.forEach(([id]) => document.getElementById(id) && io.observe(document.getElementById(id)!));
    return () => io.disconnect();
  }, []);
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-[#120e2c]/55 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <button
          onClick={() => (lenis ? lenis.scrollTo(0) : scrollTo(0, 0))}
          className="flex items-center gap-2.5"
          aria-label="QoreTrail home"
        >
          <Mark className="size-6 text-violet" />
          <span className="text-[15px] font-semibold tracking-[-0.01em]">QoreTrail</span>
        </button>
        <nav className="ml-4 hidden items-center gap-1 md:flex" aria-label="Sections">
          {NAV.map(([id, label]) => (
            <button
              key={id}
              onClick={() => goTo(id)}
              className={`relative rounded-md px-3 py-1.5 text-[13.5px] transition-colors ${active === id ? "text-fg" : "text-dim hover:text-fg"}`}
            >
              {active === id && (
                <motion.span
                  layoutId="nav-pill"
                  className="absolute inset-0 rounded-md bg-white/[0.06]"
                  transition={{ type: "spring", stiffness: 380, damping: 32 }}
                />
              )}
              <span className="relative">{label}</span>
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2 rounded-full border border-line-2 bg-panel/60 py-1.5 pl-2.5 pr-3 text-[12.5px]">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok/60" />
            <span className="relative inline-flex size-2 rounded-full bg-ok" />
          </span>
          <span className="hidden text-dim sm:inline">Diana testnet</span>
          <span className="font-mono text-fg">{fmt(height)}</span>
        </div>
      </div>
      <div className="no-scrollbar flex gap-1 overflow-x-auto border-t border-line px-4 py-2 md:hidden">
        {NAV.map(([id, label]) => (
          <button
            key={id}
            onClick={() => goTo(id)}
            className={`shrink-0 rounded-full px-3 py-1 text-[13px] ${active === id ? "bg-white/[0.08] text-fg" : "text-dim"}`}
          >
            {label}
          </button>
        ))}
      </div>
    </header>
  );
}

/* ---------- hero ---------- */
function TrailArt() {
  const ref = useRef<SVGSVGElement>(null);
  const inView = useInView(ref, { once: true });
  const planes = [
    { y: 40, label: "EVM", sub: "0x…0901" },
    { y: 150, label: "Cosmos", sub: "MsgEthereumTx" },
    { y: 260, label: "CosmWasm", sub: "execute" },
  ];
  const iso = (y: number) => `M200 ${y} L330 ${y + 52} L200 ${y + 104} L70 ${y + 52} Z`;
  return (
    <svg ref={ref} viewBox="0 0 480 400" className="w-full max-w-[480px]" aria-hidden>
      <defs>
        <linearGradient id="g-line" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#a99bff" />
          <stop offset="1" stopColor="#6cc7ff" />
        </linearGradient>
        <radialGradient id="g-glow">
          <stop offset="0" stopColor="#a99bff" stopOpacity=".9" />
          <stop offset="1" stopColor="#a99bff" stopOpacity="0" />
        </radialGradient>
      </defs>
      {planes.map((p, i) => (
        <motion.g
          key={p.label}
          initial={{ opacity: 0, y: 14 }}
          animate={inView ? { opacity: 1, y: 0 } : {}}
          transition={{ duration: 0.8, ease, delay: 0.15 + i * 0.15 }}
        >
          <path d={iso(p.y)} fill="rgba(124,108,242,0.06)" stroke="rgba(169,155,255,0.35)" strokeWidth="1" />
          <path d={iso(p.y + 8)} fill="none" stroke="rgba(169,155,255,0.12)" strokeWidth="1" />
          <text
            x="345"
            y={p.y + 50}
            fill="#ecebf5"
            fontSize="12"
            fontFamily="Geist, sans-serif"
            fontWeight="500"
          >
            {p.label}
          </text>
          <text x="345" y={p.y + 66} fill="#6c6a88" fontSize="10" fontFamily="Geist Mono, monospace">
            {p.sub}
          </text>
        </motion.g>
      ))}
      <motion.path
        d="M200 92 L200 202 L200 312"
        stroke="url(#g-line)"
        strokeWidth="1.6"
        fill="none"
        strokeDasharray="1 0"
        initial={{ pathLength: 0 }}
        animate={inView ? { pathLength: 1 } : {}}
        transition={{ duration: 1.4, ease, delay: 0.7 }}
      />
      {[92, 202, 312].map((y, i) => (
        <motion.g
          key={y}
          initial={{ scale: 0, opacity: 0 }}
          animate={inView ? { scale: 1, opacity: 1 } : {}}
          transition={{ duration: 0.5, delay: 0.8 + i * 0.4 }}
          style={{ transformOrigin: `200px ${y}px` }}
        >
          <circle cx="200" cy={y} r="16" fill="url(#g-glow)" opacity=".5" />
          <circle cx="200" cy={y} r="4.5" fill="#0b0a14" stroke="#a99bff" strokeWidth="1.6" />
        </motion.g>
      ))}
      <motion.circle
        r="3"
        fill="#ecebf5"
        initial={{ cx: 200, cy: 92, opacity: 0 }}
        animate={inView ? { cy: [92, 312], opacity: [0, 1, 1, 0] } : {}}
        transition={{ duration: 2.4, ease: "easeInOut", repeat: Infinity, repeatDelay: 1.2, delay: 2.2 }}
      />
    </svg>
  );
}
function Hero() {
  const [q, setQ] = useState("");
  const { scrollY } = useScroll();
  const y = useTransform(scrollY, [0, 500], [0, -40]);
  const stats: [string, ReactNode][] = [
    [
      "Readiness",
      <span className="text-ok">{status.readiness === "READY" ? "Ready" : status.readiness}</span>,
    ],
    ["Block height", fmt(height)],
    ["Allowed targets", String(snap.targets.rows.length)],
    ["Evidence verified", `${verifiedCount} / ${snap.records.length}`],
  ];
  return (
    <section className="relative mx-auto max-w-6xl px-4 pb-20 pt-16 sm:px-6 sm:pt-24">
      <div className="grid items-center gap-12 lg:grid-cols-[1.25fr_1fr]">
        <div>
          <Reveal>
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-line-2 bg-panel/50 px-3 py-1 text-[12.5px] text-dim">
              <span className="size-1.5 rounded-full bg-violet" />
              Read only. Every answer comes with its evidence.
            </div>
          </Reveal>
          <Reveal delay={0.05}>
            <h1 className="text-[40px] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-[58px]">
              Follow every CrossVM call.{" "}
              <span className="bg-gradient-to-b from-[#c9c1ff] to-[#7d78a6] bg-clip-text text-transparent">
                Check it before you send it, trace it after.
              </span>
            </h1>
          </Reveal>
          <Reveal delay={0.1}>
            <p className="mt-6 max-w-xl text-[16px] leading-relaxed text-dim">
              QoreTrail reads QoreChain directly, follows a call from EVM to CosmWasm, and keeps the response
              behind every result, so you can prove what happened.
            </p>
          </Reveal>
          <Reveal delay={0.15}>
            <form
              className="edge glass mt-8 flex max-w-xl items-center gap-3 rounded-xl px-4 py-3 transition-shadow focus-within:shadow-[0_0_0_4px_rgba(169,155,255,.12)]"
              onSubmit={(e) => {
                e.preventDefault();
                goTo("transaction");
              }}
            >
              <Icon d={I.search} className="size-4 text-faint" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Paste a transaction hash"
                className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
                aria-label="Transaction hash"
                spellCheck={false}
              />
              <button className="inline-flex items-center gap-1.5 rounded-lg bg-violet px-3.5 py-1.5 text-[13px] font-medium text-[#120f2a] transition hover:brightness-110">
                Inspect <Icon d={I.arrow} className="size-3.5" />
              </button>
            </form>
            <p className="mt-2.5 text-[12px] text-faint">
              Showing a recent testnet transaction captured {captured}.
            </p>
          </Reveal>
        </div>
        <motion.div style={{ y }} className="relative flex justify-center lg:justify-end">
          <div
            aria-hidden
            className="pointer-events-none absolute left-1/2 top-1/2 size-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(124,108,242,.42),rgba(90,120,255,.12)_45%,transparent_70%)] blur-2xl lg:left-auto lg:right-0 lg:translate-x-0"
          />
          <TrailArt />
        </motion.div>
      </div>
      <Reveal delay={0.2}>
        <dl className="edge glass mt-16 grid grid-cols-2 overflow-hidden rounded-2xl md:grid-cols-4">
          {stats.map(([k, v], i) => (
            <div
              key={k}
              className={`px-5 py-5 sm:px-6 ${i % 2 ? "border-l border-line" : ""} ${i > 1 ? "border-t border-line md:border-t-0" : ""} ${i === 2 ? "md:border-l" : ""}`}
            >
              <dt className="text-[12.5px] text-faint">{k}</dt>
              <dd className="mt-1.5 font-mono text-[20px] tracking-[-0.02em] text-fg sm:text-[22px]">{v}</dd>
            </div>
          ))}
        </dl>
      </Reveal>
    </section>
  );
}

/* ---------- readiness ---------- */
function CheckRow({
  f,
  i,
}: {
  f: { code: string; status: string; title: string; detail: string };
  i: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <motion.li
      initial={{ opacity: 0, x: -8 }}
      whileInView={{ opacity: 1, x: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.45, ease, delay: 0.05 * i }}
      className="border-b border-line last:border-0"
    >
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="grid w-full grid-cols-[20px_1fr_14px] items-center gap-3.5 px-5 py-4 text-left transition-colors hover:bg-white/[0.025]"
      >
        <FindingIcon s={f.status} />
        <span className="text-[14px] text-fg">{TITLE[f.code] ?? f.title}</span>
        <motion.span animate={{ rotate: open ? 90 : 0 }} className="text-faint">
          <Icon d={I.chev} className="size-3.5" />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease }}
            className="overflow-hidden"
          >
            <p className="px-5 pb-4 pl-[54px] text-[13.5px] leading-relaxed text-dim">{f.detail}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}
function Readiness() {
  const pass = status.findings.filter((f) => f.status === "pass").length;
  const total = status.findings.length;
  const ref = useRef(null);
  const inView = useInView(ref, { once: true });
  const kv: [string, string][] = [
    ["Network", status.network.cosmosChainId],
    ["EVM chain", String(status.network.evmChainId)],
    ["Max message", param("max_message_size") ? `${fmt(param("max_message_size")!)} bytes` : "Unknown"],
    ["Queue timeout", param("queue_timeout_blocks") ? `${param("queue_timeout_blocks")} blocks` : "Unknown"],
    [
      "Record retention",
      param("record_retention_blocks") ? `${fmt(param("record_retention_blocks")!)} blocks` : "Unknown",
    ],
  ];
  return (
    <section id="readiness" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6">
      <SectionHead
        fig="01 / Readiness"
        title="Can a CrossVM call go through right now?"
        sub="Six checks against the live network. Each one points to the exact response it was based on."
      />
      <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
        <Reveal>
          <div ref={ref} className="edge glass h-full rounded-2xl p-6">
            <div className="flex items-center gap-4">
              <svg viewBox="0 0 64 64" className="size-16 -rotate-90">
                <circle cx="32" cy="32" r="27" fill="none" stroke="rgba(171,160,255,.12)" strokeWidth="4" />
                <motion.circle
                  cx="32"
                  cy="32"
                  r="27"
                  fill="none"
                  stroke="var(--color-ok)"
                  strokeWidth="4"
                  strokeLinecap="round"
                  initial={{ pathLength: 0 }}
                  animate={inView ? { pathLength: pass / total } : {}}
                  transition={{ duration: 1.2, ease, delay: 0.2 }}
                />
              </svg>
              <div>
                <div className="text-[30px] font-semibold leading-none tracking-[-0.03em] text-ok">
                  {status.readiness === "READY" ? "Ready" : "Not ready"}
                </div>
                <div className="mt-1.5 text-[13px] text-dim">
                  {pass} of {total} checks passed
                </div>
              </div>
            </div>
            <dl className="mt-7 grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 border-t border-line pt-6 text-[13px]">
              {kv.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-faint">{k}</dt>
                  <dd className="text-right font-mono text-[12.5px] text-fg">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Reveal>
        <Reveal delay={0.08}>
          <div className="edge glass overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
              <span className="text-[13.5px] font-medium">Checks</span>
              <span className="font-mono text-[12px] text-faint">
                {pass}/{total}
              </span>
            </div>
            <ul>
              {status.findings.map((f, i) => (
                <CheckRow key={f.code} f={f} i={i} />
              ))}
            </ul>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

/* ---------- transaction ---------- */
function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  id,
}: {
  tabs: readonly [T, string][];
  value: T;
  onChange: (t: T) => void;
  id: string;
}) {
  return (
    <div className="no-scrollbar flex gap-1 overflow-x-auto border-b border-line px-3" role="tablist">
      {tabs.map(([k, label]) => (
        <button
          key={k}
          role="tab"
          aria-selected={value === k}
          onClick={() => onChange(k)}
          className={`relative shrink-0 px-3 py-3 text-[13.5px] transition-colors ${value === k ? "text-fg" : "text-dim hover:text-fg"}`}
        >
          {label}
          {value === k && (
            <motion.span
              layoutId={`tab-${id}`}
              className="absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-violet"
              transition={{ type: "spring", stiffness: 420, damping: 34 }}
            />
          )}
        </button>
      ))}
    </div>
  );
}
function Transaction() {
  const [tab, setTab] = useState<"trail" | "events" | "findings">("trail");
  const req = tx.crossvmEvents.find((e) => e.type === "crossvm_request")!;
  const res = tx.crossvmEvents.find((e) => e.type === "crossvm_response")!;
  const meta: [string, ReactNode][] = [
    ["Status", <span className="text-ok">Success</span>],
    ["EVM block", fmt(parseInt(tx.evm.blockNumber!, 16))],
    ["Cosmos height", fmt(tx.cosmos.height)],
    ["Gas used", fmt(parseInt(tx.evm.gasUsed!, 16))],
    ["Time", tx.cosmos.timestamp.replace("T", " ").replace("Z", " UTC")],
    [
      "From",
      <span className="inline-flex items-center gap-1">
        {short(tx.evm.from!, 8, 6)}
        <Copy value={tx.evm.from!} />
      </span>,
    ],
    [
      "To",
      <span className="inline-flex items-center gap-1">
        {short(tx.evm.to!, 8, 6)}
        <Copy value={tx.evm.to!} />
      </span>,
    ],
  ];
  const steps = [
    { tone: "ok", title: "EVM transaction", tag: <Status s="verified" />, lines: [["Hash", tx.evm.hash]] },
    {
      tone: "ok",
      title: "Cosmos transaction",
      tag: <span className="text-[12px] text-dim">Exact hash match</span>,
      lines: [["Hash", tx.cosmos.hash]],
    },
    {
      tone: "ok",
      title: "Request sent to CosmWasm",
      tag: <span className="text-[12px] text-dim">EVM to CosmWasm</span>,
      lines: [
        ["Contract", req.attributes.target_contract!],
        ["Message", req.attributes.message_id!],
      ],
    },
    {
      tone: "ok",
      title: "Response",
      tag: (
        <span className="inline-flex h-6 items-center rounded-md bg-ok/10 px-2 text-[11.5px] font-medium text-ok">
          Executed
        </span>
      ),
      lines: [["Message", res.attributes.message_id!]],
    },
    {
      tone: "warn",
      title: "Stored message record",
      tag: <Status s="inconclusive" />,
      note: "Calls that finish in the same transaction leave events but no stored record. Older records are also pruned.",
    },
  ] as const;
  return (
    <section id="transaction" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6">
      <SectionHead
        fig="02 / Transaction"
        title="One call, followed end to end."
        sub="The EVM transaction, the Cosmos transaction that carried it, and the CrossVM request and response, linked by exact identifiers."
      />
      <Reveal>
        <div className="edge glass overflow-hidden rounded-2xl">
          <div className="border-b border-line px-5 py-5 sm:px-6">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[13px] text-faint">Transaction</span>
              <span className="min-w-0 break-all font-mono text-[13px] text-fg">{tx.evm.hash}</span>
              <Copy value={tx.evm.hash} />
            </div>
            <dl className="mt-4 flex flex-wrap gap-x-7 gap-y-3">
              {meta.map(([k, v]) => (
                <div key={k} className="flex items-baseline gap-2 text-[13px]">
                  <dt className="text-faint">{k}</dt>
                  <dd className="font-mono text-[12.5px] text-fg">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <Tabs
            id="tx"
            value={tab}
            onChange={setTab}
            tabs={
              [
                ["trail", "Trail"],
                ["events", "CrossVM events"],
                ["findings", `Findings ${snap.tx.findings.length}`],
              ] as const
            }
          />
          <AnimatePresence mode="wait">
            <motion.div
              key={tab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, ease }}
            >
              {tab === "trail" && (
                <ol className="px-5 py-6 sm:px-6">
                  {steps.map((s, i) => (
                    <motion.li
                      key={s.title}
                      initial={{ opacity: 0, x: -10 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.45, ease, delay: 0.08 * i }}
                      className="relative grid grid-cols-[28px_1fr] gap-4 pb-7 last:pb-0"
                    >
                      {i < steps.length - 1 && (
                        <motion.span
                          initial={{ scaleY: 0 }}
                          animate={{ scaleY: 1 }}
                          transition={{ duration: 0.5, delay: 0.1 + 0.08 * i }}
                          className="absolute left-[13.5px] top-8 bottom-1 w-px origin-top bg-gradient-to-b from-violet/50 to-line-2"
                        />
                      )}
                      <span
                        className={`relative z-10 grid size-7 place-items-center rounded-full border ${s.tone === "ok" ? "border-ok/40 bg-ok/10 text-ok" : "border-warn/40 bg-warn/10 text-warn"}`}
                      >
                        <Icon
                          d={s.tone === "ok" ? "M6.6 10.2l2.3 2.3 4.5-4.9" : "M10 6v5M10 13.9v.1"}
                          className="size-3.5"
                        />
                      </span>
                      <div className="min-w-0 pt-0.5">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="text-[14px] font-medium">{s.title}</span>
                          {s.tag}
                        </div>
                        {"lines" in s &&
                          s.lines.map(([k, v]) => (
                            <div
                              key={k}
                              className="mt-1.5 flex min-w-0 items-center gap-2 font-mono text-[12.5px]"
                            >
                              <span className="text-faint">{k}</span>
                              <span className="truncate text-dim">{v}</span>
                              <Copy value={v} />
                            </div>
                          ))}
                        {"note" in s && <p className="mt-1.5 text-[13px] text-dim">{s.note}</p>}
                      </div>
                    </motion.li>
                  ))}
                </ol>
              )}
              {tab === "events" && (
                <div className="grid gap-px bg-line sm:grid-cols-2">
                  {tx.crossvmEvents.map((e) => (
                    <div key={e.type} className="bg-panel/80 p-5 sm:p-6">
                      <div className="mb-4 flex items-center gap-2">
                        <span className="font-mono text-[12.5px] text-violet">{e.type}</span>
                        <span className="text-[12px] text-faint">message {e.msgIndex}</span>
                      </div>
                      <dl className="grid gap-2.5">
                        {e.raw.map((a) => (
                          <div key={a.key} className="grid grid-cols-[120px_1fr] gap-3 text-[12.5px]">
                            <dt className="text-faint">{a.key}</dt>
                            <dd className="truncate font-mono text-fg" title={a.value}>
                              {a.value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  ))}
                </div>
              )}
              {tab === "findings" && (
                <ul>
                  {snap.tx.findings.map((f, i) => (
                    <CheckRow key={f.code} f={f} i={i} />
                  ))}
                </ul>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </Reveal>
    </section>
  );
}

/* ---------- targets ---------- */
function Targets() {
  const [vm, setVm] = useState<"all" | "cosmwasm" | "svm">("all");
  const rows = snap.targets.rows.filter((r) => vm === "all" || r.vm === vm);
  return (
    <section id="targets" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6">
      <SectionHead
        fig="03 / Targets"
        title="Contracts EVM code is allowed to call."
        sub="Read from the chain's CrossVM settings. Each pinned contract is checked against its live code."
        aside={
          <div
            className="inline-flex rounded-lg border border-line-2 bg-panel/60 p-1"
            role="group"
            aria-label="Filter by VM"
          >
            {(["all", "cosmwasm", "svm"] as const).map((k) => (
              <button
                key={k}
                onClick={() => setVm(k)}
                className={`relative rounded-md px-3 py-1.5 text-[12.5px] transition-colors ${vm === k ? "text-fg" : "text-dim"}`}
              >
                {vm === k && (
                  <motion.span
                    layoutId="vm-seg"
                    className="absolute inset-0 rounded-md bg-white/[0.08]"
                    transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  />
                )}
                <span className="relative">{k === "all" ? "All" : k === "svm" ? "SVM" : "CosmWasm"}</span>
              </button>
            ))}
          </div>
        }
      />
      <Reveal>
        <div className="edge glass overflow-hidden rounded-2xl">
          <div className="hidden grid-cols-[1fr_110px_90px_150px] gap-4 border-b border-line px-6 py-3 text-[12px] text-faint md:grid">
            <span>Contract</span>
            <span>VM</span>
            <span className="text-right">Code</span>
            <span className="text-right">Pin</span>
          </div>
          <motion.ul layout>
            <AnimatePresence initial={false}>
              {rows.map((r) => (
                <motion.li
                  key={r.entry}
                  layout
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 border-b border-line px-5 py-4 transition-colors last:border-0 hover:bg-white/[0.025] md:grid-cols-[1fr_110px_90px_150px] md:px-6"
                >
                  <span className="flex min-w-0 items-center gap-1.5 font-mono text-[12.5px] text-fg">
                    <span className="truncate">{r.address}</span>
                    <Copy value={r.address} />
                  </span>
                  <span className="text-[13px] text-dim md:order-none">
                    {r.vm === "svm" ? "SVM" : "CosmWasm"}
                  </span>
                  <span className="font-mono text-[12.5px] text-dim md:text-right">
                    {r.pin?.code_id ?? "—"}
                  </span>
                  <span className="text-right">
                    {r.vm !== "cosmwasm" ? (
                      <span className="text-[12px] text-faint">Not checked</span>
                    ) : r.pinMatches === true ? (
                      <span className="inline-flex h-6 items-center rounded-md bg-ok/10 px-2 text-[11.5px] font-medium text-ok">
                        Matches live code
                      </span>
                    ) : r.pinMatches === false ? (
                      <span className="inline-flex h-6 items-center rounded-md bg-bad/10 px-2 text-[11.5px] font-medium text-bad">
                        Mismatch
                      </span>
                    ) : (
                      <span className="text-[12px] text-faint">Unknown</span>
                    )}
                  </span>
                </motion.li>
              ))}
            </AnimatePresence>
          </motion.ul>
        </div>
      </Reveal>
    </section>
  );
}

/* ---------- evidence ---------- */
const opLabel = (r: Rec) => {
  if (r.kind === "evm-jsonrpc") return r.method;
  const m = r.method.split("?")[0]!.match(/^\/(?:cosmos|qorechain|cosmwasm)\/(.+)$/);
  return m ? m[1]!.replace(/\/v1(beta1)?\//, " / ") : r.method;
};
function Drawer({ rec, onClose }: { rec: Rec | null; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    if (rec) lenis?.stop();
    else lenis?.start();
    return () => window.removeEventListener("keydown", k);
  }, [rec, onClose]);
  const answer: Record<string, string> = {
    ok: "Answered",
    not_found: "Not found",
    unsupported: "Not offered by this node",
    unavailable: "Unavailable",
    rejected_input: "Rejected",
  };
  return (
    <AnimatePresence>
      {rec && (
        <div className="fixed inset-0 z-50">
          <motion.div
            className="absolute inset-0 bg-[#06050d]/70 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label="Evidence record"
            className="absolute inset-y-0 right-0 flex w-full max-w-[520px] flex-col border-l border-line-2 bg-ink-2"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 36 }}
          >
            <div className="flex items-center justify-between border-b border-line px-6 py-4">
              <span className="text-[14px] font-medium">Evidence record</span>
              <button
                onClick={onClose}
                aria-label="Close"
                className="rounded p-1 text-faint hover:bg-white/5 hover:text-fg"
              >
                <Icon d={I.x} />
              </button>
            </div>
            <div className="grid gap-6 overflow-y-auto overscroll-contain px-6 py-6" data-lenis-prevent>
              <div className="flex flex-wrap gap-2">
                <Chip cls={rec.class} />
                <Status s={rec.status} />
              </div>
              <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-3 text-[13px]">
                {(
                  [
                    ["Request", opLabel(rec)],
                    ["Host", new URL(rec.endpoint).host],
                    ["Answer", answer[rec.availability] ?? rec.availability],
                    ...(rec.error ? [["Error", rec.error.message] as [string, string]] : []),
                    ["Observed", rec.observedAt.replace("T", " ").replace("Z", " UTC")],
                    ...(rec.height ? [["Node height", fmt(rec.height)] as [string, string]] : []),
                    ...(rec.bytes != null
                      ? [["Response", `${fmt(rec.bytes)} bytes`] as [string, string]]
                      : []),
                    ...(rec.sha256 ? [["SHA-256", rec.sha256] as [string, string]] : []),
                    ["Record id", rec.id],
                  ] as [string, string][]
                ).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-faint">{k}</dt>
                    <dd className="break-all font-mono text-[12.5px] text-fg">{v}</dd>
                  </div>
                ))}
              </dl>
              <div>
                <div className="fig mb-3">Checks</div>
                <ul className="grid gap-3">
                  {(rec.checks as Check[]).map((c) => (
                    <li key={c.name} className="grid grid-cols-[18px_1fr] gap-3 text-[13px]">
                      <Icon
                        d={c.passed === true ? I.ok : c.passed === false ? I.bad : I.dash}
                        className={`mt-0.5 size-[18px] ${c.passed === true ? "text-ok" : c.passed === false ? "text-bad" : "text-faint"}`}
                      />
                      <span>
                        <span className="text-fg">{c.name.replace(/_/g, " ")}</span>
                        <span className="block text-dim">{c.detail}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
function Evidence() {
  const [f, setF] = useState<"all" | "verified" | "issues">("all");
  const [open, setOpen] = useState<Rec | null>(null);
  const rows = useMemo(
    () =>
      snap.records.filter((r) =>
        f === "all" ? true : f === "verified" ? r.status === "verified" : r.status !== "verified",
      ),
    [f],
  );
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    snap.records.forEach((r) => (c[r.class] = (c[r.class] ?? 0) + 1));
    return Object.entries(c);
  }, []);
  return (
    <section id="evidence" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6">
      <SectionHead
        fig="04 / Evidence"
        title="Every answer, with the response behind it."
        sub="Each request is sealed with its source, time, response hash and checks. A simulation never counts as an on-chain record."
        aside={
          <div
            className="inline-flex rounded-lg border border-line-2 bg-panel/60 p-1"
            role="group"
            aria-label="Filter evidence"
          >
            {(
              [
                ["all", "All"],
                ["verified", "Verified"],
                ["issues", "Issues"],
              ] as const
            ).map(([k, l]) => (
              <button
                key={k}
                onClick={() => setF(k)}
                className={`relative rounded-md px-3 py-1.5 text-[12.5px] transition-colors ${f === k ? "text-fg" : "text-dim"}`}
              >
                {f === k && (
                  <motion.span
                    layoutId="ev-seg"
                    className="absolute inset-0 rounded-md bg-white/[0.08]"
                    transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  />
                )}
                <span className="relative">{l}</span>
              </button>
            ))}
          </div>
        }
      />
      <Reveal>
        <div className="mb-4 flex flex-wrap gap-2">
          {counts.map(([c, n]) => (
            <span key={c} className="inline-flex items-center gap-2">
              <Chip cls={c} />
              <span className="font-mono text-[12px] text-faint">{n}</span>
            </span>
          ))}
        </div>
        <div className="edge glass overflow-hidden rounded-2xl">
          <div className="hidden grid-cols-[1fr_150px_120px_90px] gap-4 border-b border-line px-6 py-3 text-[12px] text-faint md:grid">
            <span>Request</span>
            <span>Type</span>
            <span>Result</span>
            <span className="text-right">Size</span>
          </div>
          <motion.ul layout>
            <AnimatePresence initial={false}>
              {rows.map((r) => (
                <motion.li
                  key={r.id}
                  layout
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                >
                  <button
                    onClick={() => setOpen(r)}
                    className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3.5 text-left transition-colors hover:bg-white/[0.03] md:grid-cols-[1fr_150px_120px_90px] md:px-6"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[13.5px] text-fg">{opLabel(r)}</span>
                      <span className="block truncate font-mono text-[11.5px] text-faint">
                        {short(r.id, 12, 6)}
                      </span>
                    </span>
                    <span className="justify-self-end md:justify-self-start">
                      <Chip cls={r.class} />
                    </span>
                    <span className="md:order-none">
                      <Status s={r.status} />
                    </span>
                    <span className="justify-self-end font-mono text-[12px] text-faint">
                      {r.bytes != null ? `${fmt(r.bytes)} B` : "—"}
                    </span>
                  </button>
                </motion.li>
              ))}
            </AnimatePresence>
          </motion.ul>
        </div>
      </Reveal>
      <Drawer rec={open} onClose={() => setOpen(null)} />
    </section>
  );
}

/* ---------- app ---------- */
export default function App() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    lenis = new Lenis({ duration: 1.1, smoothWheel: true });
    let id = 0;
    const raf = (t: number) => {
      lenis?.raf(t);
      id = requestAnimationFrame(raf);
    };
    id = requestAnimationFrame(raf);
    return () => {
      cancelAnimationFrame(id);
      lenis?.destroy();
      lenis = undefined;
    };
  }, []);
  return (
    <>
      <div className="backdrop" />
      <Nav />
      <main className="overflow-x-clip">
        <Hero />
        <Readiness />
        <Transaction />
        <Targets />
        <Evidence />
      </main>
      <footer className="mx-auto mt-10 max-w-6xl border-t border-line px-4 py-10 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4 text-[12.5px] text-faint">
          <div className="flex items-center gap-2.5">
            <Mark className="size-5 text-violet" />
            <span className="text-dim">QoreTrail</span>
            <span>Read only. Never signs or sends transactions.</span>
          </div>
          <span>
            Data read from QoreChain Diana testnet at {captured}. Version {snap.tool}.
          </span>
        </div>
      </footer>
    </>
  );
}
