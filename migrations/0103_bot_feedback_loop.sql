-- Feedback beyond the buttons, and release announcements. Owned by the Discord bot (workers/bot).

-- Emoji reactions on an answer's message, as the current count per emoji. Rewritten on every check.
CREATE TABLE bot_reactions (
  answer_id     TEXT NOT NULL REFERENCES bot_answers (id),
  emoji         TEXT NOT NULL,            -- unicode emoji, or name:id for a custom one
  count         INTEGER NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (answer_id, emoji)
);

-- Replies members wrote to an answer (Discord "reply"), read every 15 minutes.
CREATE TABLE bot_replies (
  message_id    TEXT PRIMARY KEY,         -- Discord message id of the reply
  answer_id     TEXT NOT NULL REFERENCES bot_answers (id),
  channel_id    TEXT NOT NULL,
  author_id     TEXT NOT NULL,
  author_name   TEXT NOT NULL,
  content       TEXT NOT NULL,            -- empty when the Message Content intent is off
  kind          TEXT,                     -- correction | correction_unshown (card not posted yet) | agree | disagree | question | other | unreadable; null until sorted
  correction_id INTEGER REFERENCES bot_corrections (id), -- the note made from it, if it was a correction
  sort_attempts INTEGER NOT NULL DEFAULT 0, -- failed attempts to sort it (given up as 'other' after 3) or to show its card
  created_at    TEXT NOT NULL,
  classified_at TEXT
);
CREATE INDEX bot_replies_answer_id ON bot_replies (answer_id);
CREATE INDEX bot_replies_author_id ON bot_replies (author_id);
CREATE INDEX bot_replies_unclassified ON bot_replies (classified_at);

-- How far each channel has been read for replies.
CREATE TABLE bot_channel_cursors (
  channel_id    TEXT PRIMARY KEY,
  last_message_id TEXT NOT NULL,
  paused_until  TEXT,                     -- set when the bot can't read the channel, so it isn't retried every run
  updated_at    TEXT NOT NULL
);

-- When an answer's reactions were last read (null = never).
ALTER TABLE bot_answers ADD COLUMN feedback_checked_at TEXT;

-- Where a correction came from: the Correct this button/command, or a reply the bot sorted as a correction.
-- The scheduled job looks at the last week of answers every 15 minutes.
CREATE INDEX bot_answers_created_at ON bot_answers (created_at);

ALTER TABLE bot_corrections ADD COLUMN source TEXT NOT NULL DEFAULT 'button';

-- Every merged change the bot has announced (or decided not to), by pull request number.
CREATE TABLE bot_releases (
  pr_number     INTEGER PRIMARY KEY,
  status        TEXT NOT NULL,            -- posting | announced | dry_run | failed | given_up | silent (nothing to announce)
  attempts      INTEGER NOT NULL DEFAULT 0, -- failed attempts
  title         TEXT,                     -- achievement title of the post, so later posts don't reuse it
  opening       TEXT,                     -- first sentence of the post, same reason
  message_id    TEXT,
  updated_at    TEXT NOT NULL
);

-- Keeps two scheduled runs from overlapping (and double posting).
CREATE TABLE bot_locks (
  name          TEXT PRIMARY KEY,
  expires_at    INTEGER NOT NULL          -- ms since epoch
);
