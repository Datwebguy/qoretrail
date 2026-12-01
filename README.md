# QoreTrail

[![CI](https://github.com/Datwebguy/qoretrail/actions/workflows/ci.yml/badge.svg)](https://github.com/Datwebguy/qoretrail/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**CrossVM preflight, test automation and execution diagnostics for QoreChain.**

QoreTrail tells you whether an EVM → QoreChain Native (CosmWasm) integration can run on the network *right now*, tests it repeatably, and explains what happened to a transaction — using only what the public network exposes. It is a CLI and a TypeScript library, with machine-readable reports for CI.

<p align="center"><img src="docs/assets/dashboard-transaction.png" alt="QoreTrail dashboard: transaction view" width="780"></p>

## Features

- **Network preflight** — verifies chain identity, then reads the live CrossVM state: precompile `0x…0901` activation, module flag, circuit breaker, target allowlist and governance pins, plus the caller's EVM authorisation window.
- **Calldata and dry-run** — canonical `executeCrossVMCall(uint8,string,bytes)` encoding and an explicit `eth_call` simulation, with revert reasons decoded and classified. A dry-run is a simulation: it never proves that state was changed or persisted.
- **Transaction inspection** — EVM receipt and logs, the matching Cosmos transaction and its CrossVM events, message-record lookup, and correlations that rest on exact evidence only. Synchronous and queued execution are reported separately.
- **Live diagnostics** — opt-in, read-only checks against the testnet: chain identity, readiness, governance-pin integrity, bridge refusal of a made-up target, trace availability and the message route. They are diagnostics, not CrossVM integration tests. An offline fixture suite is also included for development and CI; its results come from recorded or synthetic fixtures, not the network.
- **CI-ready output** — versioned JSON report ([schema](docs/report.schema.v1.json)) and stable exit codes.
- **Dashboard** — a single-file, script-free HTML view of readiness, targets, test runs, a transaction and the evidence behind every result.

Every finding carries an evidence id: the endpoint, route or method, observation time and outcome that produced it.

## Quick start

Requires Node.js 20 or newer.

```bash
git clone https://github.com/Datwebguy/qoretrail.git
cd qoretrail
npm ci
npm run build

node dist/cli/main.js status                       # live testnet readiness
node dist/cli/main.js check --contract <qor1…>     # readiness for one target
node dist/cli/main.js test                         # offline Test Lab
```

The commands below use the built binary as `qoretrail` (`node dist/cli/main.js`, or `npm link` to put it on your path).

## Commands

| Command | Purpose |
|---|---|
| `qoretrail status` | Network identity and CrossVM readiness |
| `qoretrail targets [--verify-pins]` | Live allowlist and governance pins |
| `qoretrail check --contract <qor1…> [--caller <addr>] [--via-contract <0x…>]` | Readiness for a specific target and caller |
| `qoretrail encode --contract <qor1…> --payload '<json>'` | `executeCrossVMCall` calldata (nothing is sent) |
| `qoretrail dry-run --from <0x…> --contract <qor1…> --payload '<json>'` | Read-only `eth_call` simulation |
| `qoretrail inspect <hash> [--replay]` | EVM or Cosmos transaction view with CrossVM events |
| `qoretrail test [--live-read-only]` | Live read-only diagnostics (`--live-read-only`), or the offline fixture suite |
| `qoretrail report --format json\|html [--out file]` | Export a report |
| `qoretrail dashboard --out dashboard.html [--tx <hash>] [--with-tests]` | Single-file HTML dashboard |

Global options: `--network testnet|mainnet`, `--json`, `--timeout <ms>`, `--retries <n>`, `--strict`, `--history <file.jsonl>`, `--rest`, `--rpc`, `--evm-rpc`, `--node 2`. Full reference: [docs/CLI.md](docs/CLI.md).

## Readiness states

| State | Meaning |
|---|---|
| `READY` | Every required check passed and nothing is left unchecked |
| `WARNING` | The path looks usable but something relevant was not checked (for example the caller window) |
| `BLOCKED` | A required check definitively failed |
| `NOT_SUPPORTED` | The path is not available on this network (for example mainnet today) |
| `UNKNOWN` | An endpoint or response could not be read; the result is never guessed |

## Exit codes

`0` ok · `1` a check failed · `2` invalid input · `3` indeterminate (a required check could not be read) · `4` internal error. Warnings exit `0` unless `--strict` is set.

## Configuration

Public endpoints work without any configuration. To override them, set environment variables (for example with `node --env-file=.env …`) or use the matching flags; see [.env.example](.env.example). QoreTrail has no key, mnemonic or signer settings.

## Safety model

QoreTrail is read-only. It issues `GET` requests and a short allowlist of read-only JSON-RPC methods; transaction-sending methods are blocked in code before any request is made. It never asks for, stores or logs private keys, never opens or widens authorisation windows, and never broadcasts. Responses are validated against schemas, bounded in size and time, and rendered with escaping.

## Development

```bash
npm test               # offline unit, contract and CLI tests
npm run typecheck && npm run lint && npm run format:check
npm run test:integration   # opt-in, read-only, public testnet
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## Built with

- [`@qorechain/evm`](https://www.npmjs.com/package/@qorechain/evm) — official QoreChain EVM package (precompile addresses, EVM-window parsing, address conversion)
- [`viem`](https://viem.sh/) — ABI encoding and decoding
- [`zod`](https://zod.dev/) — response validation
- [`commander`](https://github.com/tj/commander.js) — CLI

The CrossVM ABI in `fixtures/official/` is copied verbatim from [qorechain-core](https://github.com/qorechain/qorechain-core) (Apache-2.0).

## License

[Apache-2.0](LICENSE)
