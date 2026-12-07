-- SAVO LEGENDS migration 0005: SAVO MINERS automatic mining cycles (Stage 1).
--
-- ADDITIVE ONLY: one new table and its indexes. No existing table, column or row is changed.
-- NOT APPLIED. Apply only with the owner's written authorization, after a D1 backup:
--   npx wrangler d1 migrations apply savo-legends-db --remote
-- (or paste this file into the D1 console of the Cloudflare dashboard).
-- The Worker never creates this table by itself: until this migration runs, cycles stay off.

CREATE TABLE IF NOT EXISTS mining_cycles (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  pickaxe INTEGER NOT NULL CHECK (pickaxe BETWEEN 1 AND 4),
  yield_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'collected')),
  collected_at INTEGER
);
-- At most ONE running cycle per wallet, whatever happens (two taps, two tabs, two phones).
CREATE UNIQUE INDEX IF NOT EXISTS ux_mining_cycles_running ON mining_cycles(wallet) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_mining_cycles_wallet ON mining_cycles(wallet, started_at);
