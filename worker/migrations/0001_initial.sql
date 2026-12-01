PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS players (
  wallet_address TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS player_inventory (
  wallet_address TEXT PRIMARY KEY,
  crystals INTEGER NOT NULL DEFAULT 0 CHECK (crystals >= 0),
  potions INTEGER NOT NULL DEFAULT 0 CHECK (potions >= 0),
  materials INTEGER NOT NULL DEFAULT 0 CHECK (materials >= 0),
  hero_shards INTEGER NOT NULL DEFAULT 0 CHECK (hero_shards >= 0),
  relics INTEGER NOT NULL DEFAULT 0 CHECK (relics >= 0),
  common_chests INTEGER NOT NULL DEFAULT 0 CHECK (common_chests >= 0),
  rare_chests INTEGER NOT NULL DEFAULT 0 CHECK (rare_chests >= 0),
  epic_chests INTEGER NOT NULL DEFAULT 0 CHECK (epic_chests >= 0),
  legendary_chests INTEGER NOT NULL DEFAULT 0 CHECK (legendary_chests >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (wallet_address) REFERENCES players(wallet_address) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS auth_challenges (
  nonce TEXT PRIMARY KEY,
  wallet_address TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_auth_challenges_wallet ON auth_challenges(wallet_address);
CREATE INDEX IF NOT EXISTS idx_auth_challenges_expiry ON auth_challenges(expires_at);

CREATE TABLE IF NOT EXISTS reward_events (
  id TEXT PRIMARY KEY,
  wallet_address TEXT NOT NULL,
  event_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  reward_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (wallet_address) REFERENCES players(wallet_address) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reward_events_wallet ON reward_events(wallet_address, created_at);
