# SAVO LEGENDS Cloudflare API foundation

This folder is the first backend scaffold for SAVO LEGENDS. It is deliberately **not connected to live rewards or token payouts**.

## Components

- Cloudflare Worker: `worker/src/index.js`
- Cloudflare D1 schema: `worker/migrations/0001_initial.sql`
- Wrangler configuration: `wrangler.toml`

## Current API

- `GET /health` returns a basic service health response.
- `/api/*` intentionally returns HTTP 501 until wallet authentication is implemented and tested.

## Cloudflare setup (account owner action required)

1. Create a Cloudflare D1 database named `savo-legends-db`.
2. Replace the placeholder `database_id` in `wrangler.toml` with the real D1 database ID.
3. Apply the migration with Wrangler: `npx wrangler d1 migrations apply savo-legends-db --remote`.
4. Deploy the Worker with `npx wrangler deploy`.
5. Set the production `APP_ORIGIN` to the exact game origin.

## Required security work before player data is enabled

1. Implement one-time, short-lived wallet challenges.
2. Verify Klever signed messages on the server against the claimed wallet address using the official Klever-compatible verification flow.
3. Consume each nonce exactly once and issue short-lived authenticated sessions.
4. Derive the player identity only from the verified signature, never from a client-supplied wallet address alone.
5. Validate battle outcomes and chest/reward rules on the server; use idempotency keys to prevent duplicate claims.
6. Add rate limits, input validation, audit logging, and abuse monitoring.

## Safety

- Never request or store seed phrases or private keys.
- Do not put signing keys in the browser or this repository.
- No KLV/SAVO transfers are implemented.
- Do not enable token payouts until reward verification, treasury controls, and a full testnet audit are complete.
