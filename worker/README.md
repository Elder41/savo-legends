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

## Anti-abuse protections (bots and multi-wallet farms)

All of these are decided and counted by the server. Nothing the page or the phone sends can change them.

| Protection | Rule | Setting (server only) |
| --- | --- | --- |
| Starter items | What a new wallet brings on its first upload (materials, crystals, chests) can be used in the game but never offered, used to pay, or sold for KLV. Crystals from a starter chest are starter items too. Game spending (training, forge) uses starter items first. | — |
| Verified mining days to trade | Creating or accepting an offer, and creating or reserving a KLV offer, needs 3 verified mining days (a UTC day counts after 10 active mining actions). Cancelling your own offer always works. Wallets that already played before this change (30+ mining actions) keep access. | `MARKET_MIN_MINE_DAYS` (default 3) |
| Daily mining limit | 500 active mining actions per wallet per UTC day. Per wallet, not per device. | `ACTIVE_MINING_DAILY_LIMIT` (default 500) |
| Daily battle rewards | 50 rewarded wins per wallet per UTC day; later wins count, without crystals, chests or XP. | `BATTLE_REWARD_DAILY_LIMIT` (default 50) |
| Risk log | `risk_events` (migration 0007): new wallets, limits reached, refused market moves, lopsided trades (value ratio 10× or more). Only a hash of the IP is stored. Logging never blocks a player. | — |

### Reviewing the risk log (D1 console, read only)

```sql
-- Networks that created many wallets in the last 7 days
SELECT ip_hash, COUNT(*) AS wallets FROM risk_events
WHERE kind = 'new_wallet' AND created_at > strftime('%s','now') - 7*86400
GROUP BY ip_hash HAVING wallets >= 3 ORDER BY wallets DESC;

-- Wallets that hit the mining or battle limit on many days
SELECT wallet, kind, COUNT(*) AS days FROM risk_events
WHERE kind IN ('mining_daily_limit', 'battle_reward_limit')
GROUP BY wallet, kind ORDER BY days DESC LIMIT 50;

-- Lopsided trades (possible transfers between wallets of one person)
SELECT wallet AS buyer, detail, datetime(created_at, 'unixepoch') AS at FROM risk_events
WHERE kind = 'lopsided_trade' ORDER BY created_at DESC LIMIT 100;

-- Attempts to move starter items or to trade without verified days
SELECT wallet, kind, COUNT(*) AS n FROM risk_events
WHERE kind IN ('starter_items_blocked', 'market_not_eligible')
GROUP BY wallet, kind ORDER BY n DESC LIMIT 50;
```

## Pixel Arena prizes

Game items only (XP, crystals, common chests), never SAVO or KLV. Each rival gives its prize once per wallet per UTC day:
Gorrak 20 XP + 3 crystals, Mordak 30 XP + 5 crystals, Vorgath 50 XP + 10 crystals + 1 common chest.

- `POST /api/player/arena/start` `{hero, rival}`: opens a fight and returns its random seed.
- `POST /api/player/arena/finish` `{moves}`: the server replays the moves with that seed; only a real win pays.
- `GET /api/arena/status`: tells the page whether prizes are open to everyone.
- The fight rules (`arenaFight`) are identical in `worker.js` and `assets/fighting/pixel-arena.html`; change both together.
- Open to everyone since 2026-12-26 (`ARENA_REWARDS_ENABLED = "true"`). Without it, only `ARENA_TEST_WALLETS` can win. No migration needed.
- Rivals 4 and 5: Sylvara (venom; 60 XP + 12 crystals + 1 common chest) and Pyrax (80 XP + 15 crystals + 1 common chest). Open to everyone since 2026-12-26 (`ARENA_NEW_RIVALS_ENABLED = "true"`); remove it to go back to `ARENA_TEST_WALLETS` only.
- Weekly ranking (`GET /api/rankings/arena`): first win of the day per rival = 100 points x rival number + 1 to 100 for the health left; first clear of each Adventure level = 20, boss 100, world boss 300 (levels cleared before this change do not count); resets on Monday 00:00 UTC. No prizes. Open to everyone since 2026-12-26 (`ARENA_RANKING_ENABLED = "true"`); without it, only `ARENA_TEST_WALLETS` see it.
- Outfits: `GET /api/arena/status` answers `outfits: true` only to `ARENA_TEST_WALLETS`, and the page then shows the dressing room. Looks only: fights, health and prizes do not change.
- Adventure (`arena/adventure-start`, `arena/adventure-finish`): 500 levels in 10 worlds, a boss every 10. Rules come from `arenaStage(level)` in the shared block. Each level pays once: 5 XP + 1 crystal; boss 25 XP + 5 crystals; world end 60 XP + 15 crystals + 1 common chest; level 500 300 XP + 100 crystals + 5 common chests. Open to everyone since 2026-12-27 (`ARENA_ADVENTURE_ENABLED = "true"`); without it, only `ARENA_TEST_WALLETS`.
- Adventure rivals: world 1 (levels 1 to 50) has the five arena rivals. From level 51 there are ten: Quelzar (heavy blow leaves 3 venom doses), Vespera (heals 40% of the damage it does), Frostgar (heavy blow empties energy, or takes 1 if blocked), Eidolor (normal attacks do half while it charges) and Volkarn (+25% damage below half health). Page and worker must be published together. Opened to everyone on 2026-12-27 with the owner's approval.
- Adventure difficulty (2026-12-27, second pass): each level expects some training (`arenaStageTraining`: one more level every 7 stages, Lv 10 from level 63) and rivals also answer to training above that (`ARENA_STAGE_EXTRA`), so replaying early levels with a Lv 10 hero is still a fight. `ARENA_STAGE_MATCH` evens out every hero against every rival, so no boss is impossible for a hero. Measured with a careful player and a Lv 10 Zarion: about 85% of normal levels and two thirds of bosses at 10-25, about 65% and 30% from 26 to 100, 43% and 13% at 451-500. Daily rivals and the KLV Cup do not use these numbers.
- Outfits for sale (`GET /api/shop/outfits`, `POST /api/player/outfits/order|confirm`): 24 outfits, looks only, KLV only, once per wallet, same payment checks as the weapon shop (`skin:<hero>_<c|r|e|l>` in `shop_orders`; a second payment for an owned outfit is kept as `refund_needed`). Prices: `ARENA_OUTFIT_PRICES`. Open to everyone since 2026-12-27 (`ARENA_OUTFITS_ENABLED = "true"`); without it, only `ARENA_TEST_WALLETS` can buy. Outfit sales also count for the KLV Cup prize.
- KLV Cup (`arena/cup-start`, `arena/cup-move`, `GET /api/rankings/cup`): weekly tournament, everyone plays the same hero of the day at level 1 (`cupHero`, rivals tuned per hero in `CUP_HARD`), as many runs a day as they want and only the best run of the day counts. The owner's review shows signs of a robot (`CUP_SIGNS`: runs and hours in one day, turn speed, other wallets on the same network), the server plays every turn and keeps the seed secret. Open to everyone with a real prize since 2026-12-27 (`ARENA_CUP_ENABLED = "true"`); without it, only `ARENA_TEST_WALLETS`. `ARENA_CUP_POOL = "10000,20"` sets the KLV prize: base and percent of the delivered shop orders of the week before, so the prize is fixed before the week starts, with no limit (without it the same numbers are shown as an example). It is split 30/20/14/10/8 percent and 3.6 percent each for places 6 to 10. A prize needs 5 days played that week and player level 3. Wallets in `ARENA_CUP_ADMIN_WALLETS` (or the test wallets) can play but never take a prize. **The Worker never sends KLV**: the owner reviews last week's list (full wallets, only for `ARENA_CUP_ADMIN_WALLETS`) and pays by hand.
- Hero training: each level above 1 gives +4% damage and health, and rivals +1.5%. Open to everyone since 2026-12-26 (`ARENA_TRAINING_ENABLED = "true"`); without it, only for `ARENA_TEST_WALLETS`.
- Tests: `node --test worker/tests/pixel-arena.test.mjs`

## Savore Caves (mine map)
`POST /api/player/mine` takes `{ "cave": 0..3 }` (default 0). The server checks the requirement: Blue Stone Mine (always open), Ruby Depths (level 5), Amethyst Cavern (level 10 and the Gold pickaxe), Gold Temple (level 20 and the Diamond pickaxe). Caves only swap part of the stone for copper or iron, one for one (`MINE_CAVES`); crystals, rare finds, XP, limits and the 30-minute mining cycles are the same everywhere.

## Prize Supporters (KLV Cup)
Thanks for shop purchases: a badge in the cup table, a top 5 list with how many KLV each buyer added to next week's prize, a gold frame for the first of the list, and one game chest per delivered purchase since 2026-12-28 (common from 150 KLV, rare from 400, epic from 1,000; `POST /api/player/shop/supporter-chests`, counted from `shop_orders`, each once). It never gives cup points or KLV. Open to everyone since 2026-12-27 (`SUPPORTERS_ENABLED = "true"`); without it, only `ARENA_TEST_WALLETS`.
