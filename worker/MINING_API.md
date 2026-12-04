# SAVO LEGENDS — Server-side mining API

This feature is developed on `feature/server-marketplace-backend`. It is not deployed to production.

## Purpose

Mining rewards and pickaxe upgrades are calculated and stored by the Cloudflare Worker, not trusted from browser-provided inventory values. This is the prerequisite for a shared Trade Hall: marketplace listings must reserve materials from an authoritative player inventory.

## Prerequisites

- Review and merge the Klever wallet sign-message authentication feature before production use.
- Configure `PLAYER_SESSION_SECRET` as a Cloudflare Worker secret (at least 32 random characters). Never put it in GitHub, `wrangler.toml`, client-side code, or chat.
- Apply the five D1 migrations in numeric order: `0001_initial.sql`, `0002_chat.sql`, `0003_player_profiles_progress.sql`, `0004_mining_inventory.sql`, then `0005_player_mining_state.sql`.
- The migration filenames were resequenced on this feature branch to remove the duplicate `0002` prefix. Do not apply these renamed files to any database that may already have the older migration names recorded; inspect `d1_migrations` first and reconcile its history before proceeding.
- Back up the D1 database before applying migrations.
- Use a separate D1 database for preview testing. Never point a preview Worker at the production database.

Apply pending migrations from a trusted development environment only after confirming the target database and migration history:

```sh
npx wrangler d1 migrations list savo-legends-test-db --remote
npx wrangler d1 migrations apply savo-legends-test-db --remote
```

Do not run this against production until the migration history, backup, authentication configuration, and preview tests are confirmed.

## Endpoints

All player endpoints require `Authorization: Bearer <verified-player-session>`.

### Read mining state

`GET /api/player/mining`

Returns server-side ore balances, pickaxe level, and mining achievement counters.

### Mine

`POST /api/player/mining/mine`

The Worker selects rewards using server-side randomness, applies a two-second cooldown, and stores ore and achievement counters in D1. The browser cannot submit the reward amounts.

### Upgrade pickaxe

`POST /api/player/mining/upgrade`

The Worker checks and deducts the exact server-side material recipe and increments the pickaxe level atomically in one conditional database update.

## Current limitations

- The existing browser-only mining state is not automatically imported into D1. Do not trust a client-submitted balance as proof of earned materials.
- Runtime testing requires a configured preview Worker, a separate preview D1 database, the migration sequence, and a successful Klever wallet signature login.
- No SAVO/KLV transfer, token payout, NFT mint, or marketplace purchase is implemented by this feature.

## Test checklist

- [ ] Unauthenticated GET, mine, and upgrade requests return 401.
- [ ] Authenticated GET returns the player's server inventory.
- [ ] Mine increments only server-calculated rewards and rejects requests inside the cooldown.
- [ ] Upgrade rejects insufficient materials and maximum-level pickaxes.
- [ ] Successful upgrades deduct the correct recipe exactly once.
- [ ] Separate wallet accounts cannot read or change each other's inventory.

## Browser integration

The SAVO MINERS **Mine** and **Craft / Upgrade Pickaxe** controls are wired to call the authenticated Worker endpoints after a successful Klever Wallet sign-in. The browser sends the Bearer session from session storage and renders the inventory returned by the server. A saved session is used to reload the server mining state when the page is reopened in the same browser session.

If no verified session exists, the prototype's original local-only controls remain available and are not authoritative. A failed server request must not be treated as a successful server reward. The browser does not submit ore amounts or pickaxe costs as trusted values.

This UI integration still needs an end-to-end test in the Klever Wallet in-app browser against a separately configured preview Worker and preview D1 database.
