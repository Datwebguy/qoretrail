<div align="center">

<img src="web/public/favicon.svg" alt="" width="56">

# QoreTrail

**Trace. Test. Verify.**

See the worst an AI agent can do on QoreChain before you give it money, then watch the chain prove it.

[![CI](https://github.com/Datwebguy/qoretrail/actions/workflows/ci.yml/badge.svg)](https://github.com/Datwebguy/qoretrail/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Node 22](https://img.shields.io/badge/node-22-339933.svg)
[![Built on QoreChain](https://build.qorechain.io/badge/qoretrail.svg)](https://build.qorechain.io/p/qoretrail)

[Live analyzer](https://qoretrail.vercel.app) · [Demo video](https://youtu.be/HoGFXvT-m74) · [Proof run](#proof-run) · [Quick start](#quick-start)

<img src="docs/assets/analyzer.png" alt="QoreTrail analyzing the demo agent account: one active key, 1 QOR per payment, 3 QOR per UTC day" width="820">

</div>

## Contents

- [Why](#why)
- [What it does](#what-it-does)
- [Built for the Post-Quantum AI Agents track](#built-for-the-post-quantum-ai-agents-track)
- [Use it from your AI agent](#use-it-from-your-ai-agent)
- [Who it is for](#who-it-is-for)
- [Architecture](#architecture)
- [Try it in 30 seconds](#try-it-in-30-seconds)
- [Quick start](#quick-start)
- [Proof run](#proof-run)
- [Authenticated messaging](#authenticated-messaging)
- [Autonomous agent](#autonomous-agent)
- [Recipient allowlist](#recipient-allowlist)
- [Testnet addresses](#testnet-addresses)
- [Evidence classes](#evidence-classes)
- [What is enforced where](#what-is-enforced-where)
- [Threat model](#threat-model)
- [Development](#development)
- [Credits](#credits)
- [License](#license)

## Why

QoreChain enforces agent permissions on chain: an owner links an agent key and attaches spending rules (per payment, per UTC day, allowed tokens, allowed EVM calls, expiry). The rules are strong, but they are easy to misread. A zero means no limit, a per-token entry replaces the rule-level limits, and the first enabled account rule governs any key without its own. QoreTrail reads that state and answers one question in plain language: if this key is hijacked, what is the most it can move?

## What it does

- **Analyze.** Reads an account's linked keys, spending rules, EVM window and the chain's own permission list, then computes per key the maximum per payment, per UTC day and until expiry, what the key can reach, and findings such as no daily limit, any token allowed, any recipient allowed, or a permission that spending rules do not bound.
- **Prove.** Sends payments with a linked agent key on the testnet and reads each included transaction back, so the decision shown (paid, or refused with the chain's reason) is the chain's, not ours.
- **Seal.** Every observation and decision is stored as a content-addressed evidence record with the raw response, in a run directory that anyone can verify offline.

The website performs the analysis in your browser against the public testnet REST API. The CLI does the same and can also run the signing steps (testnet only).

## Built for the Post-Quantum AI Agents track

QoreTrail is an autonomous agent with spending and access limits enforced on chain, plus the tooling to analyze, gate and prove those limits. Each requirement of the track maps to working, recorded behavior on the Diana testnet.

| Track requirement | In QoreTrail | Evidence |
| --- | --- | --- |
| Autonomous agent | `agent autopilot` pays on a schedule with no human in the loop, re-reading the chain before every payment | Three scheduled payments paid, one gated payment never sent |
| Scoped EVM window | `agent window open` and `close`; the analyzer reads the window and reports its remaining blocks, transactions, value and targets | A day-long native-only window opened and inspected |
| Transaction, value, duration and target limits | Window: blocks, transactions, value including fees, targets. Spending rules: per payment, per UTC day, expiry, allowed tokens and EVM targets | Payments paid inside and refused over each limit, with the chain's reasons |
| Smart-account spending rules | `agent link` attaches the rules; `agent plan`, `agent inspect` and `agent check` show the worst case and compare it with your policy | Native-lane and EVM-lane payments decided by the chain |
| Authenticated messaging | `agent intent sign` and `agent intent verify`: ed25519-signed requests with the chain, account, key, recipient, amount, nonce and expiry | Forged, expired and replayed requests rejected |
| Post-quantum signing | The owner signs with the hybrid secp256k1 and ML-DSA-87 scheme through the official QoreChain SDK | Every owner transaction in the recorded runs |

All recorded runs are in [`evidence/diana-2026-12-01`](evidence/diana-2026-12-01) and verify offline.

## Use it from your AI agent

QoreTrail ships a read-only tool server (Model Context Protocol) so Claude Code, Codex or any MCP client can ask the same questions. It holds no keys and never signs.

```bash
npm ci && npm run build

# Claude Code
claude mcp add qoretrail -- node "$(pwd)/dist/cli/main.js" mcp

# Codex
codex mcp add qoretrail -- node "$(pwd)/dist/cli/main.js" mcp
```

| Tool | Answers |
| --- | --- |
| `qoretrail_inspect` | The worst this account's agent keys can do, per key |
| `qoretrail_plan` | The worst case of limits you are considering, before you link |
| `qoretrail_check_policy` | Where the live account breaks your written policy |
| `qoretrail_verify_request` | Whether a signed payment request passes every check |

For Claude Code, [`skills/qoretrail/SKILL.md`](skills/qoretrail/SKILL.md) teaches the agent when to use these tools: copy the folder to `~/.claude/skills/`.

## Who it is for

- **Before funding an agent:** run its limits through `agent plan` or the website's planner and see the worst case in tokens, so a missing daily limit or a months-long expiry is fixed before it costs anything.
- **While an agent runs:** keep a `policy.json` next to your deployment and run `agent check` in CI or on a schedule. If a rule is replaced or loosened later, the check fails the same day.

  ```json
  { "maxPerPaymentQor": "1", "maxPerDayQor": "3", "maxExpiryDays": 7, "allowedPermissions": ["send"] }
  ```

- **When you have to show someone:** hand over sealed evidence of the chain's own accept and refuse decisions, verifiable offline.

## Architecture

```mermaid
flowchart LR
  A[Chain REST API] -->|rules, keys, window, permission list| B[Snapshot]
  B --> C[analyzeAgent: pure function]
  C --> D[Worst case, reach, findings]
  A -->|included transaction| E[Payment decision]
  D --> F[Sealed evidence records]
  E --> F
  F --> G[Run directory: records, raw bytes, manifest]
  G --> H[Offline verify]
```

The analyzer has no dependencies and no I/O, so the website and the CLI run the same code. Reads go through a recording layer that keeps the status, bytes and SHA-256 of every response, including failures. Only an HTTP 404 on the rules and key routes means "nothing stored"; any other failure is an error, never "no limits".

## Try it in 30 seconds

No install, no wallet:

1. Open [qoretrail.vercel.app](https://qoretrail.vercel.app) and press **Try the demo agent**. The page reads the testnet from your browser and shows the most the demo agent could move.
2. Scroll to **Verify a request** and press **Check a sample request** to see a forged request refused.
3. Run the offline check on the recorded evidence: `node dist/cli/main.js evidence verify evidence/diana-2026-12-01` (after `npm ci && npm run build`).

## Quick start

Requires Node.js 22.

```bash
git clone https://github.com/Datwebguy/qoretrail.git
cd qoretrail
npm ci
npm run build

node dist/cli/main.js agent inspect qor14kxn8utcs8g6dyz8tudksztp0q7y4fczh08jea
node dist/cli/main.js agent inspect <address> --json --evidence-dir ./evidence
node dist/cli/main.js evidence verify evidence/diana-2026-12-01
```

The address above is a throwaway testnet account used by our own runs.

| Command | Purpose |
| --- | --- |
| `agent inspect <address>` | Read and analyze an account (read-only) |
| `agent plan --per-tx --daily [--hours]` | Before linking: the worst case of proposed limits (computed locally, nothing sent) |
| `agent check <address> --policy <file>` | Compare the live account with your written policy; exits 1 on any violation, so it works as a CI gate |
| `agent keys` | Create the throwaway testnet keys in a private file |
| `agent register <owner\|gas>` | Register a post-quantum key (testnet) |
| `agent fund <qor>` | Fund the agent's account from the gas wallet (testnet) |
| `agent link --per-tx --daily [--hours]` | Link an agent key with spending rules (testnet) |
| `agent pay <to> <qor> [--evm]` | Attempt a payment as the agent, on the native lane or the EVM lane, and seal the decision (testnet) |
| `agent autopilot <schedule.json> [--policy <file>]` | An autonomous agent: pays on a schedule through every gate, re-reading the chain before each payment (testnet) |
| `agent intent sign <to> <qor>` | Sign a payment request with the agent key: chain, account, key, recipient, amount, nonce and expiry (testnet keys file) |
| `agent intent verify <file> [--nonces <file>]` | Accept a request only if the signature, linked key, expiry and nonce all check out (read-only) |
| `agent run <bills.json> [--policy <file>]` | Pay a list of bills once, each through the same gates (testnet) |
| `agent window open --blocks --txs --max-value [--native-only] [--target 0x...]` / `agent window close` | Open or close the owner's scoped EVM window, bounded by the chain in blocks, transactions, value (fees included) and targets (testnet) |
| `agent revoke` | Revoke the agent key (testnet) |
| `evidence list <dir>` / `evidence verify <dir>` | List and verify sealed runs offline |

Signing commands refuse mainnet and read keys only from a file with mode 0600 that is never printed or committed.

## Proof run

On 2026-12-01 the demo agent was linked with 1 QOR per payment and 3 QOR per UTC day and asked to pay five times. The chain's decisions, read back from the included transactions:

| Attempt | Outcome | Chain's reason |
| --- | --- | --- |
| 0.5 QOR | Paid | |
| 5 QOR | Refused | per-tx limit exceeded |
| 1 QOR | Paid | |
| 1 QOR | Paid | |
| 0.5 QOR | Refused | daily limit exceeded: spent 3000000, remaining 0 |

All runs in [`evidence/diana-2026-12-01`](evidence/diana-2026-12-01) verify offline with `evidence verify`. The transaction hashes are in each record and open in the [explorer](https://explore.qore.network).

## Authenticated messaging

An agent's payment request is a signed text, not a trusted message. `agent intent sign` produces an ed25519-signed intent that names the chain, the owner account, the agent key, the recipient, the amount, a random 128-bit nonce and an expiry (at most 10 minutes). `agent intent verify` reads the account's keys from the chain and accepts the intent only if the signature matches, the key is an active linked key of that account, the intent has not expired and its nonce was never seen. A rejected check never consumes the nonce. This keeps forged, stale and replayed requests away from the chain; the spending rules still decide every payment.

## Autonomous agent

`agent autopilot` is an agent that runs on its own. Given a schedule ([`examples/schedule.json`](examples/schedule.json)), it pays on time without a human. Before every payment it signs an intent, re-reads the account from the chain (so a key revoked or a rule changed a minute ago stops the next payment), verifies the intent and the recipient allowlist, and only then sends. The chain's spending rules then decide, and the agent seals the chain's decision as evidence.

```bash
node dist/cli/main.js agent autopilot examples/schedule.json --policy examples/policy.json
```

The recorded autopilot run paid three scheduled 0.5 QOR payments 20 seconds apart and never sent a fourth to a payee not on the allowlist.

## Recipient allowlist

The chain's spending rules limit amounts, not destinations: a native send can go to any address. QoreTrail closes that gap before signing. Put `allowedRecipients` in your policy file ([`examples/policy.json`](examples/policy.json)) and `agent intent verify` and `agent run` reject any request to another address, so it never reaches the chain. `agent check` reads the chain, which does not hold recipients, so recipients are enforced at the intent gate.

```bash
node dist/cli/main.js agent run examples/bills.json --policy examples/policy.json
```

In the recorded run of that command, the first bill (an allowed payee) reached the chain, which refused it because the key's daily limit was already spent, and the second bill (a payee not on the list) was never sent.

## Testnet addresses

All on the QoreChain Diana testnet (`qorechain-diana`):

| Role | Address |
| --- | --- |
| Owner account (holds the agent's rules) | `qor14kxn8utcs8g6dyz8tudksztp0q7y4fczh08jea` |
| Gas wallet and payment recipient | `qor1e6r43qcymdu0mksakklylt35n8k58ns2santd2` |
| Agent key (ed25519 public key) | `343061cb903159b8fc6dc88f229175cf5f392ff5e7b910b960b825ccda33f22f` |

These are throwaway testnet accounts.

## Evidence classes

Every record says what kind of evidence it is, and a result never claims more than its class allows.

| Class | Meaning |
| --- | --- |
| `live_observation` | Read from the network at the time shown |
| `historical_observation` | A committed transaction read back by hash |
| `source_documented` | Stated in the official documentation |
| `simulation` | Produced by a simulation, not by the chain |
| `inference` | Derived by us from other records |
| `test_fixture` | Test data, never presented as live |

Derived records (the analysis, the payment decision) list their premises and are only `verified` when every premise is.

## What is enforced where

Verified on the testnet; every row has sealed evidence in [`evidence/diana-2026-12-01`](evidence/diana-2026-12-01).

| Control | Enforced by | How it was shown |
| --- | --- | --- |
| Amount per payment, amount per UTC day, expiry, allowed tokens | The chain, through the account's spending rules, on both the native and the EVM lane | Payments paid inside the limits and refused over them, with the chain's own reason |
| EVM transactions signed by the owner: blocks, count, value including fees, targets | The chain, through the scoped EVM window (`agent window open`) | A window opened and read back |
| EVM calls made by a linked agent key | The chain, through the key's spending rules (a linked key's EVM call is not counted by the window) | A 0.5 QOR EVM call by the agent went through with a 0.05 QOR window open and unused, and a 2 QOR EVM call was refused by the per-payment rule |
| Who may receive a payment | QoreTrail, before signing (`allowedRecipients`) | A payment to an unlisted payee was never sent |
| That a request is genuine, fresh and used once | QoreTrail, through signed intents | Forged, expired and replayed intents rejected |
| That the live rules still match your intent | QoreTrail, through `agent check` | Exits 1 on any violation |

The until-expiry figure in the analysis counts each remaining UTC day at its full daily cap. The rules query does not report today's spending, so the figure is the most the key could move; a refused payment reports what was spent.

## Threat model

What QoreTrail protects, who it protects against, and which control stops each attack are in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Development

```bash
npm run check        # typecheck, lint, format, tests
npm run web:build    # build the website
```

The website lives in [`web`](web) and imports the shared analyzer from `src/agent`.

## Credits

Built on the [QoreChain SDK](https://www.npmjs.com/package/@qorechain/sdk) and its official workshop example (Apache-2.0), [CosmJS](https://github.com/cosmos/cosmjs), [noble-curves](https://github.com/paulmillr/noble-curves), [zod](https://zod.dev), [commander](https://github.com/tj/commander.js), [React](https://react.dev), [Vite](https://vite.dev), [Tailwind CSS](https://tailwindcss.com), [Motion](https://motion.dev) and [Lenis](https://lenis.darkroom.engineering).

## License

[Apache-2.0](LICENSE)
