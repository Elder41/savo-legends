-- SAVO LEGENDS migration 0002
-- Adds persistent player profile/progression fields and mission progress.
-- Apply only after taking a D1 backup. This migration is not auto-applied by the Worker.

PRAGMA foreign_keys = ON;

ALTER TABLE players ADD COLUMN display_name TEXT NOT NULL DEFAULT 'Player';
ALTER TABLE players ADD COLUMN selected_hero TEXT NOT NULL DEFAULT 'Zarion';
ALTER TABLE players ADD COLUMN level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1);
ALTER TABLE players ADD COLUMN xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0);
ALTER TABLE players ADD COLUMN wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0);

CREATE TABLE IF NOT EXISTS player_mission_progress (
  wallet_address TEXT NOT NULL,
  mission_key TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0),
  target INTEGER NOT NULL CHECK (target > 0),
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT,
  PRIMARY KEY (wallet_address, mission_key),
  FOREIGN KEY (wallet_address) REFERENCES players(wallet_address) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_player_missions_wallet_status
  ON player_mission_progress(wallet_address, status);

CREATE INDEX IF NOT EXISTS idx_players_updated
  ON players(updated_at);
