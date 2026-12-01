# Contributing

Thanks for helping improve QoreTrail.

1. Fork and branch from the default branch.
2. `npm ci`, then make your change with tests. Every classifier, encoder and schema change needs a test.
3. Run the full check before opening a pull request:
   ```bash
   npm run typecheck && npm run lint && npm run format:check && npm test && npm run build
   ```
4. Keep the tool read-only: no signing, no broadcasting, no key handling, and no hardcoded network state (allowlists, pins and parameters are always read live).
5. Network-derived claims need evidence: record a dated, sanitised fixture or add a clearly labelled synthetic one.
6. Never commit `.env` files, credentials, private keys or seed phrases.

Pull requests should describe the change, how it was tested, and any network evidence it relies on.
