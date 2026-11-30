-- Community strategy articles (Goonhammer, Tabletop Battles) on how the Force Dispositions match up. Opinion, never
-- rules: /matchup answers from them and /rules never reads them, so they are kept apart from documents and chunks
-- and are not embedded (no Workers AI allowance used). Written by indexing/community.ts, read by the bot's /matchup.

CREATE TABLE IF NOT EXISTS community_articles (
  url         TEXT PRIMARY KEY,           -- the article's own page, linked in answers
  source      TEXT NOT NULL,              -- e.g. goonhammer, tabletop-battles (indexing/community.ts SOURCES)
  source_name TEXT NOT NULL,              -- shown in answers, e.g. Goonhammer
  title       TEXT NOT NULL,
  published   TEXT,                       -- ISO date the site gives, when it gives one
  hash        TEXT NOT NULL,              -- sha256 of the parsed text; sections are rewritten only when it changes
  fetched_at  TEXT NOT NULL,
  removed_at  TEXT                        -- set when the article is no longer listed by its source
);

-- Each article split at its headings, for full-text search. bm25() ranks matches; porter stemming lets
-- "matchups" find "matchup".
CREATE VIRTUAL TABLE IF NOT EXISTS community_sections USING fts5(
  url UNINDEXED,
  n UNINDEXED,
  title,
  heading,
  body,
  tokenize = 'porter unicode61'
);

-- When each source was last checked, so the index workflow (every 6 hours) checks each at most daily.
CREATE TABLE IF NOT EXISTS community_checks (
  source      TEXT PRIMARY KEY,
  checked_at  TEXT NOT NULL,
  articles    INTEGER NOT NULL DEFAULT 0,
  error       TEXT
);
