# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub's **Report a vulnerability** form on this repository's Security tab. Do not open a public issue for security problems. We will acknowledge the report, reproduce it, and publish a fix and advisory once a fix is available.

## Design guarantees

- **Read-only.** QoreTrail sends `GET` requests and a fixed allowlist of read-only JSON-RPC methods. Transaction-sending and signing methods are blocked in code before any request is made.
- **No secrets.** There are no key, mnemonic or signer options. Logs, reports and evidence are redacted for credentials, and URLs are stripped of embedded credentials.
- **Untrusted input.** Every response is validated against a schema, bounded in size and time, and rendered with escaping. HTML output contains no scripts and ships a restrictive content-security policy. Redirects are not followed.
- **SSRF guard.** With `QORETRAIL_HOSTED=true`, custom endpoint URLs that point at loopback, private, link-local or metadata addresses are refused.
- **No hidden state.** Nothing is cached between runs; the optional history file stores summary counts only.
