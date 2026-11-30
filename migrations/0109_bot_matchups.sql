-- /matchup replies already posted, so a queue message delivered twice doesn't ask Claude again and overwrite the
-- reply. Rows older than a day are useless (interaction tokens last 15 minutes) and are pruned as new ones are added.
-- See workers/bot/src/matchup.ts.

CREATE TABLE bot_matchups (
  interaction_id TEXT PRIMARY KEY,
  posted_at      TEXT NOT NULL
);
