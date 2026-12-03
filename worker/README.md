# SAVO LEGENDS Cloudflare API

The Worker provides the Campfire API and the draft Klever Wallet player-authentication endpoints. It is not connected to live token rewards or payouts.

## Components

- Cloudflare Worker: `worker.js`
- D1 migrations: `worker/migrations/`
- Wrangler configuration: `wrangler.toml`
- Klever signature verification: `worker/auth-crypto.js`

## Database setup

The production D1 database is configured as `savo-legends-db`.

Apply any pending migrations before testing authenticated player profiles:

```sh
npx wrangler d1 migrations apply savo-legends-db --remote
```

Migration `0002_player_profile_fields.sql` adds the profile fields read and updated by `/api/player/profile`.

**Preview safety:** Preview deployments must use a separate D1 database. Do not copy the production database ID into a `previews.d1_databases` binding. The preview D1 binding is intentionally omitted from this repository until a dedicated preview database has been created and its ID configured.

## Authentication setup

See [AUTHENTICATION.md](./AUTHENTICATION.md). The Worker requires a Cloudflare secret named `PLAYER_SESSION_SECRET` containing at least 32 cryptographically random characters. Configure it directly in Cloudflare; never commit it to GitHub or put it in client-side code.

## Safety

- Never request or store seed phrases or private keys.
- Wallet sign-in signs a one-time plain-text challenge; it does not submit a blockchain transaction.
- No KLV/SAVO transfers, NFT minting, or token payouts are implemented.
- Game rewards remain prototype/test data until server-side validation, idempotency, treasury controls, and a security review are complete.
