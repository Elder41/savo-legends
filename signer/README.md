# SAVO Lucky Wheel – automatic prize payouts

Status: **deployed by the owner on 2026-12-09** (Worker `savo-rewards-signer`, connected to the game
Worker by a service binding). Payouts are on only for the test wallets while the wheel is in test mode
(see `wrangler.toml` of the game Worker). Every further step needs the owner's written authorization.

## Architecture

```
 Phone ──spin──▶ Game Worker (savo-legends-chat) ──service binding──▶ Reward signer Worker ──▶ Klever node
                 decides the prize (server only)                     holds the rewards-wallet key
                 budgets in D1 (atomic)                              its own limits, one tx at a time
                 queue of payouts, history                           never pays a payout twice
```

* **Game Worker** (`worker.js`): one free spin per wallet per UTC day (and per 24 hours). The prize
  is drawn on the server with `crypto.getRandomValues`; the request body is ignored. The spin, its
  budget check, the payout row and any game reward are written in **one atomic D1 batch** with
  guards, so the daily pools (1,000 SAVO; KLV and NFTs separate) can never be exceeded, even with many
  players at once. On-chain prizes become a row in `wheel_payouts` (id = spin id: one payout per
  prize). A payout runner (cron every minute, and right after a winning spin) sends them to the
  signer, oldest first, under a D1 lease (one runner at a time). It never holds any private key.
* **Reward signer** (`signer/`): a separate Worker with **no public address** (`workers_dev = false`,
  no routes), reachable only through the service binding plus a shared token. Payout requests use
  `SIGNER_SHARED_SECRET`; operational `/status` and `/resume` requests additionally require a
  separate `SIGNER_ADMIN_SECRET` that must exist only on the signer Worker. The game Worker must
  never receive this admin secret. The only copy of the
  **rewards wallet** key lives here as an encrypted Cloudflare secret. A single Durable Object handles
  one request at a time and enforces, independently of the game:
  * only SAVO-3EX7, KLV and allow-listed NFT collections; a maximum per payout; a daily cap per class;
    a daily cap per recipient; valid `klv1` recipients only, never the rewards wallet itself;
  * **no double payment**: a payout's signed transaction is stored before it is sent; retries resend
    the same bytes (same hash and nonce); a new transaction is signed only after the chain shows the
    previous one **failed**; if the nonce moved but the transaction is not visible yet it waits, and
    after one hour it goes to manual review; only one transaction is in flight at a time;
  * emergency stops: `SIGNER_PAUSED = "true"`, and an automatic halt on any unexpected answer.
* **Transactions are built and signed in code** (protobuf + BLAKE2b-256 + Ed25519). The node is only
  asked for the current fees. The test suite checks the encoding against a real mainnet transaction
  (hash `371adba2…9d4e`, the shop test payment) and verifies its signature.
* The game double-checks every confirmed payout on the Klever API (sender, recipient, amount, asset)
  before marking it paid; a mismatch pauses all payouts for 24 hours.

## Prizes and odds (defaults)

| Slice | Chance (all slices shown) | Notes |
|---|---|---|
| 5 crystals | 20% | |
| 10 SAVO | 18% | crystals if today's SAVO pool is used up |
| Common chest | 14% | |
| 25 stone | 16% | |
| 25 SAVO | 10% | |
| KLV | 4% | only shown when KLV prizes are configured |
| 3 pickaxes | 8% | |
| Rare chest | 6% | |
| NFT | 2% | only shown when a verified NFT is available |
| 100 SAVO | 2% | |

When the KLV or NFT slice is hidden, the published odds are recomputed from the visible slices
(exactly what the server draws). SAVO, KLV and NFT prizes unlock after 50 mining actions
(`WHEEL_MIN_MINE_ACTIONS`) on at least 3 verified UTC days (`WHEEL_MIN_MINE_DAYS`; a day counts after 10 active mining actions,
`MINING_DAY_MIN_ACTIONS`), against farming
with many new wallets. Average SAVO per spin: 6.3 (6.7 while the KLV and NFT slices are hidden).

## NFTs

The owner adds NFT prizes as rows in `wheel_nft_items` (status `unverified`). The cron marks an item
`available` only when the Klever API shows the rewards wallet holds it, and hides it again if not.
Only available items are offered; winning one reserves it in the same atomic write, so two players
can never win the same NFT. Delivery is a normal transfer from the rewards wallet (amount 1), off
until `SIGNER_NFT_*` is set. Minting new NFTs is **not** part of this phase.

## Setup (each step needs the owner's authorization)

1. **Back up D1 and apply** `worker/migrations/0004_lucky_wheel.sql` (additive only: new tables).
2. **Create a NEW wallet** in Klever Wallet only for prizes. Never use the personal or project wallet.
   Write down its public `klv1…` address.
3. **Deploy the signer** as its own Worker from the `signer/` folder.
4. In the Cloudflare dashboard → the signer Worker → *Settings → Variables and Secrets* → add as
   **Secrets** (encrypted): `REWARD_WALLET_PRIVATE_KEY` (the private key of the NEW wallet only),
   `SIGNER_SHARED_SECRET` (a long random value shared with the game Worker), and a distinct
   `SIGNER_ADMIN_SECRET` (a different long random value, stored ONLY on the signer Worker). Set the
   variable `REWARD_WALLET_ADDRESS`. Never add `SIGNER_ADMIN_SECRET` to the game Worker.
   **Never paste the key in a chat, an email, a file or GitHub.** The signer refuses to work if the
   key does not belong to `REWARD_WALLET_ADDRESS`.
5. In `wrangler.toml` of the game Worker, uncomment the `[[services]]` binding and the cron; add the
   same `SIGNER_SHARED_SECRET` as a secret of the game Worker; set `WHEEL_REWARDS_WALLET`.
6. **Fund** the rewards wallet with a small amount of SAVO and KLV (KLV pays the ~3.3 KLV network fee
   per payout). Keep the balance limited; refill when needed.
7. **Test** with `WHEEL_TEST_WALLETS` (only those wallets see the wheel) and `WHEEL_PAYOUTS_ENABLED`.
   The first real payout checks the node formats on mainnet; on any surprise the signer halts itself.
8. Open to everyone with `WHEEL_ENABLED = "true"`.

## Emergency stop

Any of these stops payouts at once (spins and prizes keep being recorded and are paid later):
`SIGNER_PAUSED = "true"` on the signer, or `WHEEL_PAYOUTS_ENABLED = "false"` on the game Worker.
`WHEEL_ENABLED` unset closes the wheel.

## Automatic pause (any payout in review)

Any payout that goes to `review`, whatever the cause (the signer refused it, its transaction failed
3 times, it executed but was not visible after one hour, or the on-chain check did not match), pauses
**all** payouts for 24 hours. The reason is stored in D1 (`wheel_state` row `breaker`, and one
`pause_log:<time>:<id>` row per pause). Payouts are checked against the pause before every single
payout, so nothing is sent while it is active.

After 24 hours payouts stay paused **as long as any payout is still in `review`**. Nothing resumes on
its own: a person must look at each one and decide.

### Resolving a pause (owner, in the D1 console)

1. See what is paused and why:
   ```sql
   SELECT key, value, expires_at FROM wheel_state WHERE key = 'breaker' OR key LIKE 'pause_log:%' ORDER BY key;
   SELECT id, wallet, asset_id, units, tx_hash, last_error FROM wheel_payouts WHERE status = 'review';
   ```
2. For each payout in review, check its wallet and `tx_hash` on kleverscan.org.
   * Already paid on chain, or paid by hand from the rewards wallet: record it as paid.
     ```sql
     UPDATE wheel_payouts SET status = 'paid', tx_hash = '<hash>', last_error = 'resolved manually: <note>' WHERE id = '<id>';
     ```
   * Putting it back to `queued` does **not** pay it again: the signer keeps that payout id in review,
     and the payout returns to review with a new 24-hour pause.
3. When no payout is left in review, payouts resume once the last 24-hour pause has ended.

## Checking the production schema (read only)

Before step 1, run this in the D1 console and keep the result:

```sql
SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY name;
```

No existing table is named `wheel_*`; the migration only adds these new tables.

## Tests

```
node --test signer/tests/signer.test.mjs worker/tests/wheel.test.mjs
```
