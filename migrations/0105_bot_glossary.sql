-- Shorthand members taught the bot with /glossary add (the built-in dictionary is in workers/bot/src/glossaryData.ts).
-- Used to read questions right away; moderators verify or reject each one from the card the bot posts.
CREATE TABLE bot_glossary_terms (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  term          TEXT NOT NULL,            -- as the member wrote it, e.g. "PB"
  term_key      TEXT NOT NULL,            -- lower-cased, single-spaced: the same term however it is typed
  meaning       TEXT NOT NULL,            -- e.g. "Plaguebearers"
  meaning_key   TEXT NOT NULL,
  faction       TEXT NOT NULL DEFAULT '', -- faction key from glossaryData.ts, '' for every army
  author_id     TEXT NOT NULL,            -- 'forgotten' once its author used /forget-me
  author_name   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active', -- active | verified | rejected
  reviewed_by   TEXT,
  reviewed_at   TEXT,
  created_at    TEXT NOT NULL
);
-- The same meaning can't be added twice, and a rejected one can't be added again.
CREATE UNIQUE INDEX bot_glossary_terms_unique ON bot_glossary_terms (term_key, meaning_key, faction);
CREATE INDEX bot_glossary_terms_author ON bot_glossary_terms (author_id, created_at);
