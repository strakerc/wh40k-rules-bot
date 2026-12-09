-- What changed in each rules update, so the bot can answer "what are the biggest changes in the dataslate?" and
-- "what changed for Orks?". Written by indexing/changelog.ts and indexing/updateArticles.ts (the rules indexing
-- workflow), read by the bot's /rules. Searched as text, never embedded, so it uses none of the Workers AI allowance.

-- The text of every official GW document version, kept after re-indexing deletes the old version's chunks, so a new
-- version can be compared with the one before it. Copied from chunks once a version is fully indexed.
CREATE TABLE IF NOT EXISTS chunk_archive (
  chunk_id    TEXT PRIMARY KEY,
  doc_id      TEXT NOT NULL,
  doc_version TEXT NOT NULL,                -- the PDF filename, as chunks.doc_version
  page        INTEGER NOT NULL,
  heading     TEXT,
  text        TEXT NOT NULL,
  archived_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chunk_archive_doc ON chunk_archive (doc_id, doc_version);

-- One row per archived document version once it has been compared with the version before it.
CREATE TABLE IF NOT EXISTS doc_releases (
  doc_id           TEXT NOT NULL,
  doc_version      TEXT NOT NULL,
  title            TEXT NOT NULL,
  released         TEXT NOT NULL,           -- the feed's last-updated date (YYYY-MM-DD), else the day it was compared
  previous_version TEXT,                    -- the version it was compared with; null for a new document or a baseline
  status           TEXT NOT NULL,           -- baseline (held before changes were tracked) | new-document | compared
  changes          INTEGER NOT NULL DEFAULT 0,
  compared_at      TEXT NOT NULL,
  PRIMARY KEY (doc_id, doc_version)
);

-- The changes themselves: one row per section of a document version that changed (text added and removed), or per
-- section of a Warhammer Community article about an update.
CREATE TABLE IF NOT EXISTS rule_changes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source      TEXT NOT NULL,                -- document | article
  ref         TEXT NOT NULL,                -- documents.object_id, or the article's URL
  version     TEXT NOT NULL,                -- the document version (PDF filename), or the article's content hash
  title       TEXT NOT NULL,                -- document or article title
  url         TEXT NOT NULL,                -- official PDF link, or the article page
  released    TEXT NOT NULL,                -- YYYY-MM-DD
  faction     TEXT,                         -- glossary faction key (e.g. space-wolves); null for core and general rules
  heading     TEXT,
  page        INTEGER,                      -- PDF page; null for articles
  added       TEXT NOT NULL DEFAULT '',     -- new or reworded text (for an article, the section's text)
  removed     TEXT NOT NULL DEFAULT '',     -- text the new version no longer has
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rule_changes_released ON rule_changes (released);
CREATE INDEX IF NOT EXISTS rule_changes_ref ON rule_changes (ref, version);

-- Warhammer Community articles about rules updates, so each is re-read only when it may have changed.
CREATE TABLE IF NOT EXISTS update_articles (
  url         TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  published   TEXT,                         -- YYYY-MM-DD
  hash        TEXT NOT NULL,
  fetched_at  TEXT NOT NULL
);
