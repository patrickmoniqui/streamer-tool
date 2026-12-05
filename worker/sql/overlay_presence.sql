-- One row per open overlay (browser source). Refreshed by a heartbeat every
-- 60 seconds; rows older than a few minutes are treated as gone and pruned.
CREATE TABLE IF NOT EXISTS overlay_presence (
  instance_id TEXT PRIMARY KEY NOT NULL,
  overlay TEXT NOT NULL,
  owner_key TEXT NOT NULL,
  channel TEXT,
  install_id TEXT,
  started_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_overlay_presence_last_seen
  ON overlay_presence(last_seen);
