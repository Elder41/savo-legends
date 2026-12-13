-- SAVO LEGENDS migration 0007: anti-abuse log.
--
-- ADDITIVE ONLY: one new table and its indexes. No existing table, column or row is changed.
-- APPLIED by the owner in the D1 console on 2026-12-13, after a read-only schema check and a Time
--   Travel bookmark (000001a6-00000111-00005140-7c44b891574b1fabe92dd29ac9e65475).
-- Until it runs, the Worker simply logs nothing: every protection still works without it.
--
-- One row per signal for the owner to review: a daily limit reached, starter items refused on a
-- market, a market move by a wallet without enough verified mining days, a lopsided trade, a new
-- wallet. Only a SHA-256 hash of the IP is stored.
CREATE TABLE IF NOT EXISTS risk_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT,
  kind TEXT NOT NULL,
  detail TEXT,
  ip_hash TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_risk_events_wallet ON risk_events(wallet, created_at);
CREATE INDEX IF NOT EXISTS idx_risk_events_kind ON risk_events(kind, created_at);
CREATE INDEX IF NOT EXISTS idx_risk_events_ip ON risk_events(ip_hash, created_at);
