-- Current state of every file on the 40k downloads page.
CREATE TABLE documents (
  object_id     TEXT PRIMARY KEY,         -- stable id from the downloads feed
  title         TEXT NOT NULL,
  slug          TEXT NOT NULL,
  category      TEXT NOT NULL,            -- e.g. faction-packs, core-rules-and-key-downloads
  file          TEXT NOT NULL,            -- PDF filename; changes on every update
  url           TEXT NOT NULL,            -- official download link on assets.warhammer-community.com
  file_size     TEXT,
  created_at    TEXT,                     -- ISO date (YYYY-MM-DD) from the feed
  last_updated  TEXT,                     -- ISO date (YYYY-MM-DD) from the feed
  r2_key        TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,            -- when we stored this version
  removed_at    TEXT                      -- set when the file disappears from the feed
);

-- Every version we have ever stored, so we can diff and roll back.
CREATE TABLE document_versions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  object_id     TEXT NOT NULL,
  file          TEXT NOT NULL,
  last_updated  TEXT,
  r2_key        TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  UNIQUE (object_id, file)
);

-- One row per daily check.
CREATE TABLE sync_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  feed_count    INTEGER,
  added         INTEGER DEFAULT 0,
  changed       INTEGER DEFAULT 0,
  removed       INTEGER DEFAULT 0,
  errors        TEXT,                     -- JSON array of {objectId, title, error} for files that failed
  error         TEXT,                     -- set when the whole run failed
  messages      TEXT,                     -- JSON array of Discord messages for this run
  messages_sent INTEGER NOT NULL DEFAULT 0,
  notified_at   TEXT                      -- when every message was delivered (or nothing to send)
);
