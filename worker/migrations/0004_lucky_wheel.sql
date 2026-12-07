-- SAVO LEGENDS migration 0004: SAVO Lucky Wheel.
--
-- ADDITIVE ONLY: new tables and indexes. No existing table, column or row is changed.
-- NOT APPLIED. Apply only with the owner's written authorization, after a D1 backup:
--   npx wrangler d1 migrations apply savo-legends-db --remote
-- (or paste this file into the D1 console of the Cloudflare dashboard).
-- The Worker never creates these tables by itself: until this migration runs, the wheel stays off.

-- One row per spin. A wallet can spin once per UTC day AND once per 24 hours.
CREATE TABLE IF NOT EXISTS wheel_spins (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  prize_key TEXT NOT NULL,
  prize_kind TEXT NOT NULL CHECK (prize_kind IN ('game', 'savo', 'klv', 'nft')),
  asset_id TEXT,
  units INTEGER NOT NULL DEFAULT 0 CHECK (units >= 0),
  reward_json TEXT NOT NULL DEFAULT '{}',
  note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_wheel_spins_wallet_day ON wheel_spins(wallet, day);
CREATE INDEX IF NOT EXISTS idx_wheel_spins_wallet_time ON wheel_spins(wallet, created_at);
CREATE INDEX IF NOT EXISTS idx_wheel_spins_day_kind ON wheel_spins(day, prize_kind);

-- One payout per on-chain prize (SAVO, KLV or NFT). The id is the spin id, so a prize can never
-- have two payouts.
CREATE TABLE IF NOT EXISTS wheel_payouts (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('savo', 'klv', 'nft')),
  asset_id TEXT NOT NULL,
  units INTEGER NOT NULL CHECK (units > 0),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'waiting', 'paid', 'review')),
  tx_hash TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wheel_payouts_status ON wheel_payouts(status, created_at);
CREATE INDEX IF NOT EXISTS idx_wheel_payouts_wallet ON wheel_payouts(wallet, created_at);

-- Every transaction hash the signer produced for a payout, and what became of it.
CREATE TABLE IF NOT EXISTS wheel_payout_txs (
  tx_hash TEXT PRIMARY KEY,
  payout_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wheel_payout_txs_payout ON wheel_payout_txs(payout_id);

-- NFT prizes, using the four categories of the NFT Collection (Hero, Weapon, Pet, Item) and its
-- rarities. The owner adds rows (status 'unverified'); the server marks an item 'available' only
-- after it sees on the blockchain that the rewards wallet holds it. Only available items appear on
-- the wheel. 'reserved' = won, waiting for delivery; 'delivered' = sent on chain.
CREATE TABLE IF NOT EXISTS wheel_nft_items (
  asset_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('hero', 'weapon', 'pet', 'item')),
  rarity TEXT NOT NULL DEFAULT 'common' CHECK (rarity IN ('common', 'rare', 'epic', 'legendary')),
  image_url TEXT,
  status TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'available', 'reserved', 'delivered', 'disabled')),
  spin_id TEXT UNIQUE,
  verified_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_wheel_nft_items_status ON wheel_nft_items(status);

-- Small key/value state: the payout lease (one payout runner at a time) and the emergency breaker.
CREATE TABLE IF NOT EXISTS wheel_state (
  key TEXT PRIMARY KEY,
  value TEXT,
  expires_at INTEGER NOT NULL DEFAULT 0
);
