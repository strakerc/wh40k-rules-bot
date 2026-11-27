-- Tables owned by the Discord bot (workers/bot). The ingest Worker never writes these.

-- Every answer the bot has given, so a correction can point back at what was wrong.
CREATE TABLE bot_answers (
  id            TEXT PRIMARY KEY,         -- Discord interaction id of the /rules call
  guild_id      TEXT,
  channel_id    TEXT,
  user_id       TEXT NOT NULL,
  question      TEXT NOT NULL,
  is_private    INTEGER NOT NULL DEFAULT 0, -- 1 when asked with private:true (ephemeral reply)
  answer        TEXT,                     -- null until Claude has answered
  sources       TEXT NOT NULL DEFAULT '[]', -- JSON [{chunk_id, doc_id, doc_version, page}] that were cited
  note_ids      TEXT NOT NULL DEFAULT '[]', -- JSON [correction id] that were used
  confidence    TEXT,
  model         TEXT,
  message_id    TEXT,                     -- Discord message id of the reply, once posted
  created_at    TEXT NOT NULL
);
CREATE INDEX bot_answers_message_id ON bot_answers (message_id);

-- Corrections from members. They feed later answers as "community notes".
CREATE TABLE bot_corrections (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  answer_id     TEXT REFERENCES bot_answers (id),
  question      TEXT NOT NULL,            -- the question the correction is about
  correction    TEXT NOT NULL,            -- what the member says the right ruling is
  reference     TEXT,                     -- where they say it is written, e.g. "Core Rules p. 23"
  author_id     TEXT NOT NULL,
  author_name   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active', -- active | verified | rejected
  doc_versions  TEXT NOT NULL DEFAULT '{}', -- JSON {doc_id: file} of the cited documents when it was made
  reviewed_by   TEXT,
  reviewed_at   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX bot_corrections_answer_id ON bot_corrections (answer_id);

-- Thumbs up / down on answers. One vote per member per answer.
CREATE TABLE bot_feedback (
  answer_id     TEXT NOT NULL REFERENCES bot_answers (id),
  user_id       TEXT NOT NULL,
  vote          INTEGER NOT NULL,         -- 1 or -1
  created_at    TEXT NOT NULL,
  PRIMARY KEY (answer_id, user_id)
);
