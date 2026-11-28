-- Chat callbacks: the bot reads the server's public channels and saves members' funniest moments as tidbits
-- (bot_member_tidbits, source 'learned', source_ref = the Discord message id). See workers/bot/src/callbacks.ts.

-- How far each public channel or thread has been read for callbacks. Separate from bot_channel_cursors, which tracks
-- replies to the bot's answers.
CREATE TABLE bot_chat_cursors (
  channel_id      TEXT PRIMARY KEY,
  last_message_id TEXT NOT NULL,          -- the last message read (or the starting point before the first read)
  paused_until    TEXT,                   -- set when the bot can't read the channel, so it isn't retried every run
  failures        INTEGER NOT NULL DEFAULT 0, -- failed attempts to sort what was read since last_message_id
  updated_at      TEXT NOT NULL           -- when it was last read; the channel read longest ago goes first
);

-- Finding recent chat callbacks for announcements, and the one-a-day limit per member.
CREATE INDEX bot_member_tidbits_learned ON bot_member_tidbits (source, created_at);
