# SAVO LEGENDS — Klever Wallet Authentication

This feature is developed on the `feature/klever-signmessage-auth` branch. It is not deployed to the public game until reviewed and merged.

## Flow

1. The game connects to Klever Wallet and reads the public wallet address.
2. The browser requests `POST /api/auth/challenge` with that address.
3. The Worker creates a random, single-use nonce with a five-minute expiry and returns the exact plain-text message to sign.
4. The browser calls the injected `window.kleverWeb.signMessage` method, bound to the wallet object.
5. The browser posts the address, nonce, and returned signature to `POST /api/auth/verify`.
6. The Worker decodes the Klever Bech32 address, derives the 32-byte Ed25519 public key, normalizes supported signature encodings, computes the Klever-prefixed Keccak-256 digest, and verifies Ed25519.
7. The Worker atomically consumes the nonce and issues a one-hour HS256 player session.

The sign-in message includes the wallet address, nonce, issue time, expiry, Klever chain ID 38, and SAVO LEGENDS origin. No private key or seed phrase is requested or handled by the game.

## Required Cloudflare secret

Before enabling the Worker endpoints in a deployed environment, configure this Worker secret:

- Name: `PLAYER_SESSION_SECRET`
- Value: a cryptographically random secret of at least 32 characters

Set it in Cloudflare Dashboard → Workers & Pages → `savo-legends-chat` → Settings → Variables and Secrets → Add → Secret.

Do not put this value in GitHub, `wrangler.toml`, client-side code, screenshots, or chat messages.

The current public Worker does not receive this feature until the branch is reviewed, merged, and deployed. The player sign-in button is added to the test-branch page only.

## Test checklist

- Use the official Klever Wallet in-app browser.
- Connect the wallet and verify the displayed address.
- Press **Sign in with Klever Wallet** and inspect the exact message in the wallet prompt.
- Approve the message; verify the API returns a Bearer session.
- Confirm an expired nonce is rejected.
- Confirm a nonce cannot be reused.
- Confirm an altered message or signature is rejected.
- Confirm the existing public balance lookup still works.
- Confirm no transaction, token transfer, or NFT mint is triggered by sign-in.

## Important implementation note

Klever's message-signing scheme uses Keccak-256 (not SHA3-256) over the prefixed message, followed by Ed25519 verification. The Worker helper implements this scheme and supports the three signature encodings described by Klever Support. This code still requires runtime tests in the Cloudflare Worker environment before production use.
