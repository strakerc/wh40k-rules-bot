-- Shorthand members taught the bot with /glossary add (the built-in dictionary is in workers/bot/src/glossaryData.ts).
-- Moderators verify or reject each one from the card the bot posts; only verified terms are used to read questions.
-- /glossary reject withdraws a term later, verified or not.
CREATE TABLE bot_glossary_terms (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  term          TEXT NOT NULL,            -- as the member wrote it, e.g. "PB"
  term_key      TEXT NOT NULL,            -- lower-cased, single-spaced: the same term however it is typed
  meaning       TEXT NOT NULL,            -- e.g. "Plaguebearers"
  meaning_key   TEXT NOT NULL,            -- lower-cased, punctuation dropped
  faction       TEXT NOT NULL DEFAULT '', -- faction key from glossaryData.ts, '' for every army
  author_id     TEXT NOT NULL,            -- 'forgotten' once its author was wiped (/roster forget)
  author_name   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active', -- active | verified | rejected
  reviewed_by   TEXT,
  reviewed_at   TEXT,
  created_at    TEXT NOT NULL
);
-- The same meaning can't be added twice for an army (and the insert refuses a meaning rejected for any army).
CREATE UNIQUE INDEX bot_glossary_terms_unique ON bot_glossary_terms (term_key, meaning_key, faction);
CREATE INDEX bot_glossary_terms_author ON bot_glossary_terms (author_id, created_at);
