# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub's **Report a vulnerability** form on this repository's Security tab. Do not open a public issue for security problems. We will acknowledge the report, reproduce it, and publish a fix and advisory once a fix is available.

## Design guarantees

- **Analysis is read-only.** `agent inspect` and the website send `GET` requests only and never sign.
- **Signing is testnet-only.** Signing commands refuse any chain other than the QoreChain testnet, and use throwaway keys read from a private file (mode 0600). Keys are never printed, logged, sealed into evidence or committed.
- **Untrusted input.** Responses are parsed defensively, bounded in size and time, and rendered with escaping. Redirects are not followed.
- **No silent success.** A failed read is an error. Only an HTTP 404 on the rules and key routes means "nothing stored"; it is never reported as "no limits".
- **Tamper evidence.** Evidence records are content-addressed and each run carries a manifest hash that `evidence verify` checks offline.

The full threat model is in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).
