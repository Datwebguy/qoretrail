# CLI reference

All commands are read-only. `--json` prints the versioned report ([schema](report.schema.v1.json)); without it you get a readable summary.

## Global options

| Option | Description |
|---|---|
| `--network <testnet\|mainnet>` | Network preset (default `testnet`) |
| `--rest <url>`, `--rpc <url>`, `--evm-rpc <url>` | Override REST, consensus RPC and EVM JSON-RPC endpoints. Chain identity is verified against the selected network; a mismatch fails closed |
| `--node <1\|2>` | Testnet only: `2` selects the second public node |
| `--json` | Machine-readable output |
| `--timeout <ms>` | Per-request timeout (default 10000) |
| `--retries <0-5>` | Bounded retries for idempotent reads (default 2) |
| `--strict` | Treat warnings as failures |
| `--history <file.jsonl>` | Append a one-line run summary to a local history file (summary counts only) |
| `--evidence-dir <dir>` | Save this run under `<dir>/runs/<run id>/`: full raw responses, sealed evidence records (request records and finding records) and a SHA-256 manifest. Off by default; nothing is written without it. A run with no `run-end.json` was interrupted and is incomplete. |
| `--verbose` | Print every evidence record to stderr |
| `--allow-identity-override` | Downgrade a chain-identity mismatch to a warning (custom networks) |

## Commands

### `status`
Verifies chain identity and evaluates network-level CrossVM readiness: precompile `0x…0901`, module flag, `MsgCrossVMCall` circuit breaker and allowlist state. Allowlist size, message-size limit, queue timeout and retention are read live.

### `targets [--verify-pins]`
Lists the live allowlist (`cosmwasm:` and `svm:` entries) with governance pins. `--verify-pins` compares each pin with the contract's current code id.

### `check --contract <qor1…> [--caller <addr>] [--via-contract <0x…>] [--target-vm <n>]`
Evaluates one target: allowlist membership, pin match, and — with `--caller` — the caller's EVM authorisation window (live, scoped to the precompile, and to the helper contract when `--via-contract` is given). Target VM 1 (CosmWasm) is supported.

### `encode --contract <qor1…> (--payload <json> | --payload-file <path>)`
Produces `executeCrossVMCall(uint8,string,bytes)` calldata for target VM 1 and prints it as calldata only. The payload must be a JSON object; its size is checked against the live `max_message_size` when known.

### `dry-run --from <0x…> --contract <qor1…> --payload … [--block <tag>] [--skip-preflight]`
Runs preflight, then an explicit `eth_call`. Results are classified: success (decoded return bytes), empty return (ambiguous — an inactive precompile also returns empty data), revert (decoded reason and classification), or RPC error. A simulation does not prove a state change. Mainnet is refused.

### `inspect <hash> [--replay] [--message-id <id…>] [--no-trace-probe]`
Accepts an EVM (`0x…`) or Cosmos hash. Shows the EVM receipt and logs, the Cosmos transaction found through `ethereumTxHash`, CrossVM events (`crossvm_request`, `crossvm_response`, `crossvm_timeout`) with raw attributes, message-record lookups by exact id, the execution model (in-transaction or queued) and the correlations with their evidence. `--replay` re-simulates a reverted transaction one block earlier with `eth_call`. It is a simulation of current node behaviour and can differ from what the mined transaction did, so it is shown separately and never as the mined outcome. Trace and subscription methods are probed and reported as available or unavailable.

### `test [--live-read-only]`
With `--live-read-only`, runs read-only diagnostics against the testnet: identity, readiness, pin integrity, a refused dry-run to a made-up target, trace probe and message route. These are network diagnostics, not CrossVM integration tests. Without the flag it runs the offline fixture suite, which needs no network; its results come from recorded or synthetic fixtures (each scenario states which) and are not observations of the live network.

### `report [--format json|html] [--out <path>] [--contract <qor1…>] [--with-tests]`
Writes a report for `status` (or `check` when `--contract` is given), optionally with the offline Test Lab.

### `dashboard --out <file.html> [--tx <hash>] [--with-tests] [--no-pins]`
Writes a single self-contained HTML file with overview, targets, test runs (and history, when `--history` is set), a transaction view and an evidence table. The page contains no scripts and makes no network requests.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | All required checks passed (warnings allowed unless `--strict`) |
| `1` | A check failed, the path is not supported, or a transaction was not found |
| `2` | Invalid input or configuration |
| `3` | Indeterminate: a required endpoint or response could not be read |
| `4` | Internal error |

When a run mixes outcomes the precedence is `2` > `4` > `1` > `3` > `0`. Optional checks that cannot be read never change the exit code.

## Report format

`schemaVersion` `1.0.0`. Top-level fields: `generatedAt`, `tool`, `command`, `mode` (`live` or `fixture`), `network`, `readiness`, `summary`, `findings`, `transactions`, `messages`, `correlations`, `tests`, `evidence`, `limitations`. Each finding has a `status` (`pass`, `fail`, `warning`, `unknown`, `unsupported`), a `severity`, an optional `errorCode` and the `evidenceIds` that support it.
