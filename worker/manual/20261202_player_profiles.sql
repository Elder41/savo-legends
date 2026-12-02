-- SAVO LEGENDS: player profile fields for the EXISTING production schema.
-- MANUAL D1 CONSOLE SCRIPT. Do NOT run via Wrangler migrations.
-- Before running: export/backup the D1 database and confirm these columns do not already exist.
-- Apply once only.

ALTER TABLE players
  ADD COLUMN selected_hero TEXT NOT NULL DEFAULT 'Zarion';

ALTER TABLE players
  ADD COLUMN wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0);

CREATE TABLE IF NOT EXISTS player_mission_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_id INTEGER NOT NULL,
  mission_id INTEGER NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0),
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed')),
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME,
  UNIQUE (player_id, mission_id),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE,
  FOREIGN KEY (mission_id) REFERENCES missions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_player_mission_progress_player
  ON player_mission_progress(player_id, status);
