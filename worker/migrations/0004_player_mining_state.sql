-- SAVO LEGENDS migration 0004
-- Adds authoritative server-side mining cooldowns and achievement counters.
-- Requires migrations 0001, 0002, and 0003 to be applied first.
-- This migration does not transfer tokens or enable marketplace payments.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS player_mining_state (
  wallet_address TEXT PRIMARY KEY,
  actions INTEGER NOT NULL DEFAULT 0 CHECK (actions >= 0),
  total INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),
  last_mined_at INTEGER NOT NULL DEFAULT 0 CHECK (last_mined_at >= 0),
  FOREIGN KEY (wallet_address) REFERENCES players(wallet_address) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_player_mining_state_last_mined
  ON player_mining_state(last_mined_at);
