# SAVO LEGENDS Cloudflare API

The Worker provides the Campfire API and the draft Klever Wallet player-authentication endpoints. It is not connected to live token rewards or payouts.

## Components

- Cloudflare Worker: `worker.js`
- D1 migrations: `worker/migrations/`
- Wrangler configuration: `wrangler.toml`
- Klever signature verification: `worker/auth-crypto.js`

## Database setup

The production D1 database is configured as `savo-legends-db`. Preview deployments use the isolated `savo-legends-test-db` database. Keep these bindings separate.

The existing migrations include the initial player/inventory/reward schema, chat tables, and player profile/progression fields. Apply migrations to the preview database first and verify the result before considering any production migration.

For the preview database:

```sh
npx wrangler d1 migrations apply savo-legends-test-db --remote --env preview
```

Use the matching Wrangler environment and verify the configured D1 binding before running commands. Never apply preview migrations to `savo-legends-db`.

## Authentication setup

See [AUTHENTICATION.md](./AUTHENTICATION.md). The Worker requires a Cloudflare secret named `PLAYER_SESSION_SECRET` containing at least 32 cryptographically random characters. Configure it directly in Cloudflare; never commit it to GitHub or put it in client-side code.

## Safety

- Never request or store seed phrases or private keys.
- Wallet sign-in signs a one-time plain-text challenge; it does not submit a blockchain transaction.
- No KLV/SAVO transfers, NFT minting, or token payouts are implemented.
- Game rewards remain prototype/test data until server-side validation, idempotency, treasury controls, and a security review are complete.
