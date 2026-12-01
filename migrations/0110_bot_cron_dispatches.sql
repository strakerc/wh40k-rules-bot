-- Once-a-day jobs the bot's cron starts in another repository: the nightly Wahapedia refresh in
-- strakerc/wh40k-rules-data, whose own GitHub schedule never fires. A row claims a job for one UTC day, so two
-- overlapping cron runs can't both start it; a start GitHub refuses deletes its row so a later run tries again.
-- See workers/bot/src/dispatch.ts.

CREATE TABLE bot_cron_dispatches (
  name TEXT NOT NULL,
  day  TEXT NOT NULL, -- YYYY-MM-DD, UTC
  at   TEXT NOT NULL, -- when it was claimed (ISO)
  PRIMARY KEY (name, day)
);
