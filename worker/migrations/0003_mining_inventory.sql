-- SAVO LEGENDS migration 0003
-- Adds server-side mining inventory fields for authenticated player accounts.
-- PREPARATION ONLY: back up the D1 database and verify the applied migration
-- history before applying this migration remotely.
-- This migration does not enable wallet authentication or token payouts.

PRAGMA foreign_keys = ON;

ALTER TABLE player_inventory
  ADD COLUMN mine_stone INTEGER NOT NULL DEFAULT 0 CHECK (mine_stone >= 0);

ALTER TABLE player_inventory
  ADD COLUMN mine_copper INTEGER NOT NULL DEFAULT 0 CHECK (mine_copper >= 0);

ALTER TABLE player_inventory
  ADD COLUMN mine_iron INTEGER NOT NULL DEFAULT 0 CHECK (mine_iron >= 0);

ALTER TABLE player_inventory
  ADD COLUMN mine_crystals INTEGER NOT NULL DEFAULT 0 CHECK (mine_crystals >= 0);

ALTER TABLE player_inventory
  ADD COLUMN pickaxe_level INTEGER NOT NULL DEFAULT 1
  CHECK (pickaxe_level >= 1 AND pickaxe_level <= 4);
