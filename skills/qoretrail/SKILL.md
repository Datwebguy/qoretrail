---
name: qoretrail
description: Check what an AI agent can do with its QoreChain spending key before you fund it, compare a live account with a written policy, plan safe limits, and verify an agent's signed payment request. Use when the user mentions a qor1 address, agent spending limits, agent keys, spending rules, the scoped EVM window, or asks whether an agent's permissions are safe.
---

# QoreTrail

QoreTrail reads an account's agent keys, spending rules and EVM window from the QoreChain chain and works out the real worst case. It is read-only: it never signs.

## Tools (through the QoreTrail MCP server)

- `qoretrail_inspect`: the worst an agent holding this account's keys can do, per key: most per payment, per UTC day and until expiry, what it can reach, and findings.
- `qoretrail_plan`: the worst case of limits being considered, before linking a key. Nothing is read from the chain.
- `qoretrail_check_policy`: compare a live account with a policy (maxPerPaymentQor, maxPerDayQor, maxWorstCaseQor, maxExpiryDays, allowedPermissions, forbidUnbounded, requireActiveKey) and list violations.
- `qoretrail_verify_request`: check a signed payment request against the account's linked keys: signature, key linked and active, expiry, one-time nonce, optional recipient allowlist.

## How to use

1. When the user gives a `qor1...` address, call `qoretrail_inspect` first and report the worst case in plain words, including every high or medium finding.
2. Before the user links a key, call `qoretrail_plan` with their intended limits and show the worst case.
3. When the user states what they intend (limits, expiry), call `qoretrail_check_policy` and report each violation.
4. Before sending an agent's payment request anywhere, call `qoretrail_verify_request`. Only an `accepted` verdict means every check passed.

Report only what the tools return. Amounts are in QOR (6 decimals). A zero limit means no limit. Native sends have no recipient restriction in the chain's spending rules, so recipients must be checked with an allowlist before signing.

## Setup

The MCP server ships with QoreTrail (`qoretrail mcp`, stdio). See the README for the Claude Code and Codex commands.
