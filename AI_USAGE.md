# AI usage

This file documents how AI was used to build QoreTrail: the workflow, what the AI generated, and what the human contributed. It is written to be checked against the repository, not to impress.

## Summary

- **Most of the source code, tests, website and documentation was written by an AI coding agent**, Claude Code (Anthropic), working in a cloud session on the human's instructions.
- **The human set the product direction, the constraints and the acceptance bar**, chose the hackathon track, authorised every action on the testnet, and rejected several earlier directions.
- **Commits in this repository carry the human's name** (`DATWEBGUY`) because the human asked for that. This does not mean the human typed the code. This file is the accurate record.

## Workflow

1. **Direction (human).** The human chose the Post-Quantum AI Agents track, and after several pivots approved the final product: an analyzer that shows the worst an agent can do under its on-chain permissions, plus a recorded proof that the chain enforces them.
2. **Research (AI, steered by the human).** The agent read the hackathon pages, the QoreChain SDK documentation and type definitions, past winners and the entrants in the track, and queried the live testnet REST API to confirm how spending rules, linked keys and the EVM window behave. Findings that drove design (for example, that a zero limit means no limit, and that native sends have no recipient restriction) were checked against live responses, not taken from memory.
3. **Implementation (AI).** The agent wrote the analyzer, the evidence layer, the CLI, the signing flow for testnet runs, the website and the documentation, in small steps with tests.
4. **Verification (AI and human).** Every step ran typecheck, lint, formatting and the test suite. Chain behaviour was verified by real testnet transactions, whose results are sealed in `evidence/` and can be checked offline. The human reviewed the site and the results, and corrected the course when work did not match the product (for example, removing an earlier unrelated inspector and its UI).
5. **Corrections (human).** The human's rules shaped the code: no mock or hardcoded results in product paths, honest labelling of live versus recorded data, no mainnet signing, no secrets in the repository, and removal of anything the new product does not need.

## What the AI generated

| Area | Files | Notes |
| --- | --- | --- |
| Analyzer | `src/agent/analyze.ts`, `model.ts`, `render.ts` | Pure function over a plain snapshot; rule semantics taken from the SDK documentation and checked against live reads |
| Chain reads | `src/agent/chain.ts` | Records every request (including failures) as evidence; only HTTP 404 means "nothing stored" |
| Signing (testnet only) | `src/agent/tx.ts` | Based on the official QoreChain workshop example (Apache-2.0), adapted |
| Payments and evidence | `src/agent/payments.ts`, `evidence.ts`, `src/evidence/*` | Content-addressed records, run directories, offline verification |
| Policy and intents | `src/agent/policy.ts`, `intent.ts` | Policy check, signed requests with expiry, nonce and recipient allowlist |
| CLI | `src/cli/program.ts` | Commands listed in the README |
| Website | `web/src/*` | Reads the testnet directly in the browser |
| Tests | `tests/*` | Includes recorded real chain responses |
| Docs | `README.md`, `SECURITY.md`, `CONTRIBUTING.md` | |

## What the human contributed

- Chose the track and the use case, and decided which earlier directions to drop.
- Set the product rules listed above and the standard for honest evidence.
- Authorised testnet actions, including creating throwaway testnet keys and signing testnet transactions.
- Reviewed the website and results and directed fixes.
- Owns the submission decisions: the repository, the video and the submission page.

## Where AI output was checked, and where it was not

- **Checked:** chain semantics against live testnet responses and the SDK's own documentation; payment decisions against the included transactions; constants mirrored from the SDK against the installed SDK in tests.
- **Not independently audited:** the code has not had a human security audit. Signing code is restricted to the testnet and reads throwaway keys from a private file. Do not use it with keys that hold real value.

## Tools

- Claude Code (Anthropic), in a cloud session, for research, implementation, testing and documentation.
- QoreChain SDK, the public testnet REST API and the explorer, for chain behaviour and verification.
- A separate AI session was used by the human for early product-direction research. Its output was treated as input to the human's decisions, not as code.
