PRAGMA foreign_keys = ON;

-- Shared rooms are created once. Private rooms are created per two-player pair.
CREATE TABLE IF NOT EXISTS chat_rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_type TEXT NOT NULL CHECK (room_type IN ('global', 'campfire', 'private')),
  room_key TEXT NOT NULL UNIQUE,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (created_by) REFERENCES players(wallet_address) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS chat_room_members (
  room_id INTEGER NOT NULL,
  wallet_address TEXT NOT NULL,
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_read_at TEXT,
  PRIMARY KEY (room_id, wallet_address),
  FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
  FOREIGN KEY (wallet_address) REFERENCES players(wallet_address) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL,
  sender_wallet TEXT NOT NULL,
  message_text TEXT NOT NULL CHECK (length(trim(message_text)) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  edited_at TEXT,
  deleted_at TEXT,
  FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
  FOREIGN KEY (sender_wallet) REFERENCES players(wallet_address) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chat_blocks (
  blocker_wallet TEXT NOT NULL,
  blocked_wallet TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (blocker_wallet, blocked_wallet),
  CHECK (blocker_wallet <> blocked_wallet),
  FOREIGN KEY (blocker_wallet) REFERENCES players(wallet_address) ON DELETE CASCADE,
  FOREIGN KEY (blocked_wallet) REFERENCES players(wallet_address) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chat_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_wallet TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'dismissed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (reporter_wallet) REFERENCES players(wallet_address) ON DELETE CASCADE,
  FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_room_time
  ON chat_messages(room_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_sender
  ON chat_messages(sender_wallet, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_members_wallet
  ON chat_room_members(wallet_address, room_id);
CREATE INDEX IF NOT EXISTS idx_chat_reports_status
  ON chat_reports(status, created_at);

INSERT OR IGNORE INTO chat_rooms (room_type, room_key)
VALUES ('global', 'global-main');

INSERT OR IGNORE INTO chat_rooms (room_type, room_key)
VALUES ('campfire', 'campfire-main');
