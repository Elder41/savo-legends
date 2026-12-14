-- SAVO LEGENDS migration 0008: SAVO Genesis VIP discounts (Phase 1).
--
-- ADDITIVE ONLY: one new table and its indexes. No existing table, column or row is changed.
-- NOT APPLIED. Apply only with the owner's written authorization, after checking the database.
-- The Worker never creates this table by itself: until this migration runs, VIP discounts stay off
-- (every order is charged its normal price).

-- One row per order that received a Genesis VIP discount: who, with which card (nonce 1..24) and
-- rarity, the normal and the discounted price. It is also the lock that stops two wallets from using
-- the same card at the same time (see GENESIS_VIP_LOCK_SECONDS in worker.js).
CREATE TABLE IF NOT EXISTS genesis_vip_uses (
  order_id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  nonce INTEGER NOT NULL CHECK (nonce BETWEEN 1 AND 24),
  rarity INTEGER NOT NULL CHECK (rarity BETWEEN 0 AND 3),
  bps INTEGER NOT NULL CHECK (bps BETWEEN 1 AND 2000),
  list_units INTEGER NOT NULL CHECK (list_units > 0),
  price_units INTEGER NOT NULL CHECK (price_units > 0 AND price_units < list_units),
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_genesis_vip_uses_nonce ON genesis_vip_uses(nonce, created_at);
CREATE INDEX IF NOT EXISTS idx_genesis_vip_uses_wallet ON genesis_vip_uses(wallet, created_at);
