# SAVO LEGENDS — Klever Wallet Authentication

This feature is developed on the `feature/klever-signmessage-auth` branch. It is not deployed to the public game until reviewed, configured, and tested.

## Flow

1. The game connects to Klever Wallet and reads the public wallet address.
2. The browser requests `POST /api/auth/challenge` with that address.
3. The Worker creates a random, single-use nonce with a five-minute expiry and returns the exact plain-text message to sign.
4. The browser calls the Klever Support-provided injected method `window.kleverWeb.signMessage(messageText)`, with the method bound to the wallet object.
5. The browser posts the address, nonce, and returned signature to `POST /api/auth/verify`.
6. The Worker decodes the Klever Bech32 address, derives the 32-byte Ed25519 public key, normalizes the three signature encodings documented by Klever Support, computes the Klever-prefixed Keccak-256 digest, and verifies Ed25519.
7. The Worker atomically consumes the nonce and issues a one-hour HS256 player session.

The sign-in message binds the wallet address, nonce, issue time, expiry, Klever chain ID 38, and the exact request origin. Only the production game origin and the two explicit Cloudflare Pages preview origins are allowed by the Worker. No private key or seed phrase is requested or handled by the game.

## Required database setup

Apply pending production migrations before testing the profile endpoint:

```sh
npx wrangler d1 migrations apply savo-legends-db --remote
```

Migration `0002_player_profile_fields.sql` adds `display_name`, `selected_hero`, `level`, `xp`, and `wins` to `players`, which are required by `/api/player/profile`.

**Never point a preview Worker at the production D1 database.** The preview D1 binding has deliberately been removed from `wrangler.toml`. Before preview authentication can be tested, create a separate D1 database and configure the preview binding to that new database ID.

## Required Cloudflare secret

Before the verify endpoint can issue sessions, configure this Worker secret:

- Name: `PLAYER_SESSION_SECRET`
- Value: a cryptographically random secret of at least 32 characters

Set it directly in Cloudflare Dashboard → Workers & Pages → `savo-legends-chat` → Settings → Variables and Secrets → Add → Secret. Configure an independent secret for the preview deployment if the preview environment supports it.

Do not put this value in GitHub, `wrangler.toml`, client-side code, screenshots, or chat messages. Never send the secret to anyone.

## Test checklist

- Use the official Klever Wallet in-app browser.
- Connect the wallet and verify the displayed address.
- Press **Sign in with Klever Wallet** and inspect the exact plain-text message in the wallet prompt.
- Approve the message; verify the API returns a Bearer session.
- Confirm an expired nonce is rejected.
- Confirm a nonce cannot be reused.
- Confirm an altered message or signature is rejected.
- Confirm the authenticated `GET /api/player/profile` works.
- Confirm the existing public balance lookup still works.
- Confirm no transaction, token transfer, or NFT mint is triggered by sign-in.

## Cryptographic implementation note

Klever's message-signing scheme uses Keccak-256 (not SHA3-256) over the prefixed message, followed by Ed25519 verification. The Worker helper supports the three signature encodings documented by Klever Support. Runtime verification in the Cloudflare Worker and an end-to-end signature test in the Klever Wallet in-app browser are still required before production use.
