# Fixtures

Recorded from the **public, read-only** QoreChain REST endpoints (https://api-testnet.qore.host, https://api.qore.host)
on 2026-12-01 (UTC). They contain public chain parameters only. Block fixtures were trimmed to `chain_id`, `height`, `time`.
Failure-case scenarios (inactive precompile, disabled module, pin mismatch, queue statuses, …) are built in code and are labelled SYNTHETIC in the Test Lab output; they are **not** chain observations.
Recorded values describe network state at the time of observation; governance can change them at any time.

`official/IQoreCrossVM.{json,sol}` are verbatim copies from github.com/qorechain/qorechain-core
(commit dbd55d11c125de066cd6958bd57c76023bd5bd93, `contracts/abi/` and `contracts/interfaces/`, Apache-2.0).

Real testnet transaction used as the reference case (public data, observed 2026-12-01 ~04:50 UTC):
EVM tx `0xabdf72563709521d791b6448e96352d88e3074a3b632e7e377babc3f41eb756b` (block 0xa8d274 = 11063924),
Cosmos tx `AD4A611208D7FABD1516917457628C71564C9D8F95C3BD7C34739DC5673D8CD3`. Files: `testnet/evm-tx-crossvm.json`,
`testnet/evm-receipt-crossvm.json`, `testnet/cosmos-tx-evm-crossvm.json` (events trimmed to ethereum_tx/crossvm_*/message/tx).
