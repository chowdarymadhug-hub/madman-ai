CREATE TABLE IF NOT EXISTS backup_status (
  name TEXT PRIMARY KEY,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at TEXT NOT NULL,
  integrity TEXT NOT NULL CHECK (integrity IN ('ok','failed'))
);
