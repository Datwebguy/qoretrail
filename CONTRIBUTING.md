# Contributing

Thanks for helping improve QoreTrail.

1. Fork and branch from the default branch.
2. `npm ci`, then make your change with tests. Every analyzer rule, decoder and schema change needs a test.
3. Run the full check before opening a pull request:

   ```bash
   npm run check && npm run web:build
   ```

4. Keep analysis read-only. Signing code lives in `src/agent/tx.ts`, is testnet-only, and must never print, store or commit a key.
5. Every claim about the chain needs evidence: a recorded observation, or a clearly labelled test fixture. Never present a fixture as live.
6. Never commit `.env` files, credentials, private keys or seed phrases.

Pull requests should describe the change, how it was tested, and any chain evidence it relies on.
