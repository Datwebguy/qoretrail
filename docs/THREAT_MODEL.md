# Threat model

QoreTrail helps you give an AI agent a QoreChain spending key and stay in control of what that key can do. This document says what it protects, who it protects against, and which control stops each attack. Every control named here exists in the repository and has a test or a recorded run behind it.

## What is protected

- The funds in the owner account that an agent key can spend.
- The correctness of what you are told about an agent's permissions.
- The integrity of the evidence that shows what the chain decided.

## Actors and keys

| Actor | Holds | Trusted to |
| --- | --- | --- |
| Owner | Hybrid key: secp256k1 plus ML-DSA-87 | Link and revoke agent keys, set spending rules, open and close the EVM window |
| Agent | A linked ed25519 key | Ask to pay, within the rules |
| Relayer (gas wallet) | Its own hybrid key | Submit the agent's signed requests and pay fees; it holds no spending authority over the owner account |
| Chain | Consensus | Enforce the rules, in the block, for every payment |
| Attacker | Any of: the agent key, the owner's classical key, a captured request, a malicious recipient | Nothing |

## Threats and controls

| # | Threat | What stops it | Where to see it |
| --- | --- | --- | --- |
| 1 | The agent key is stolen or the agent is hijacked | Chain-enforced spending rules: per payment, per UTC day, allowed tokens, allowed EVM calls and an expiry. The worst case is computed in advance and shown per key | `agent inspect`, `agent plan`; refusals in `evidence/diana-2026-12-01` |
| 2 | The hijacked agent asks for more than the limits | The chain refuses inside the block and records why. QoreTrail reads the refusal back from the included transaction | Recorded 5 QOR and over-daily-cap refusals |
| 3 | The hijacked agent pays an attacker's address | A recipient allowlist enforced before signing; the chain's own rules limit the amount | `agent intent verify`, `agent run`, `agent autopilot` with `allowedRecipients` |
| 4 | The agent key makes EVM calls to get around a window | A linked key's EVM calls are bounded by its spending rules, observed on the testnet: a 0.5 QOR call passed while a 0.05 QOR window stayed unused, and a 2 QOR call was refused by the per-payment rule. Set the rule, not only the window | Recorded EVM-lane runs |
| 5 | A payment request is forged | Requests are ed25519-signed text. Verification checks the signature, that the key is linked to the account and active, and that the chain and account match | `agent intent verify`, the website's verify section |
| 6 | A captured request is replayed, or used after it should have expired | A 128-bit one-time nonce, consumed only when every other check passes, and a lifetime of at most ten minutes | Intent tests |
| 7 | A rule is loosened or replaced after you set it | `agent check` compares the live chain with your written policy and exits 1 on any violation; the autopilot re-reads the chain before every payment | `agent check`, `agent autopilot` |
| 8 | The owner's classical ECDSA key leaks | Owner transactions are hybrid: a classical and a post-quantum ML-DSA-87 signature are both required. The agent key cannot open or renew the EVM window, and only the owner links, revokes or re-links keys | Every owner transaction in the evidence set |
| 9 | A failed or partial network read is mistaken for "no limits" | Only an HTTP 404 on the rules and key routes means nothing is stored. Any other failure is an error | `src/agent/chain.ts` and its tests |
| 10 | Evidence is altered after the fact | Records are content-addressed (RFC 8785 canonical JSON, SHA-256). Each run has a manifest hash. `evidence verify` checks everything offline | `evidence verify evidence/diana-2026-12-01` |
| 11 | Secrets end up in logs, evidence or the repository | Keys are read from a mode-0600 file and never printed or sealed; responses and URLs are redacted; signing refuses any chain other than the testnet | `src/agent/tx.ts`, `SECURITY.md` |
| 12 | The tool is pointed at hostile input | Every response is parsed defensively, bounded in size and time, and rendered with escaping; redirects are not followed | `src/evidence/transport.ts`, `src/core/*` |

## Trust boundaries

- **Read side.** Analysis, the website and the MCP server only read the public REST API and never sign. They trust the node they query; the evidence records which endpoint answered, with the raw bytes and their hash.
- **Write side.** Signing commands exist for the testnet only, read throwaway keys from a private file, and are the only code that can broadcast.
- **The chain is the arbiter.** QoreTrail never enforces an amount. Its own checks (allowlist, request freshness, policy) run before a request is sent, and the spending rules decide every payment.

## How the post-quantum design is used

- The owner's authority uses the hybrid secp256k1 + ML-DSA-87 signature through the official SDK, so leaking the classical key alone does not let an attacker link keys, change rules or open a window.
- The agent's delegated authority is deliberately narrow and short-lived: an expiry of at most 30 days, spending rules that bound every value permission, and revocation by the owner at any time.

## Reviewing a claim

Each row above names where it was shown. The recorded runs verify with `node dist/cli/main.js evidence verify evidence/diana-2026-12-01`, and the tests run with `npm test`.
