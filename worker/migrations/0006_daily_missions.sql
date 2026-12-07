-- SAVO LEGENDS migration 0006: daily missions (Stage 2).
--
-- ADDITIVE ONLY: one new table. No existing table, column or row is changed (the prototype `missions`
-- table in production is left untouched; daily missions are defined by the server code).
-- NOT APPLIED. Apply only with the owner's written authorization.
-- The Worker never creates this table by itself: until this migration runs, daily missions stay off.

-- One row per wallet, UTC day and mission: a mission can be claimed only once a day.
CREATE TABLE IF NOT EXISTS daily_mission_claims (
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,
  mission_key TEXT NOT NULL,
  reward_json TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, day, mission_key)
);
