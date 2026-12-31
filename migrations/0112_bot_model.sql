-- The Claude model the bot answers with. Once a day the cron looks up the newest Opus and, when it is newer than the
-- one in use, moves to it after it passes a test answer. One row; none until the first check, and `model` stays null
-- until the bot has moved off the default in the code. See workers/bot/src/model.ts.

CREATE TABLE bot_model (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  model       TEXT,          -- the model id in use, e.g. claude-opus-5-6
  switched_at TEXT,          -- when it moved to that model (ISO)
  checked_at  TEXT NOT NULL, -- when the last check started (ISO); claims the check, so two cron runs can't both do it
  result      TEXT           -- how the last check ended, for whoever looks into it
);
