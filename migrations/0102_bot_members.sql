-- Who's who in the server: Discord account -> real name, plus light-hearted tidbits the bot can tease people with.
-- Member data lives only here (and in the admin's private Google Sheet), never in the repo.

CREATE TABLE bot_members (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL UNIQUE,     -- Discord user id
  username      TEXT,                     -- Discord username (the durable one)
  display_name  TEXT,                     -- name shown in the server, last seen
  real_name     TEXT,
  real_name_source TEXT,                  -- discord (from brackets) | sheet | admin | self; the sheet never overwrites self
  forgotten     INTEGER NOT NULL DEFAULT 0, -- 1 after a wipe (/roster forget; once /forget-me): nothing is kept or added until the member adds it themselves
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE bot_member_tidbits (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id     INTEGER NOT NULL REFERENCES bot_members (id) ON DELETE CASCADE,
  text          TEXT NOT NULL,
  source        TEXT NOT NULL CHECK (source IN ('admin', 'self', 'learned')), -- who it came from
  added_by      TEXT,                     -- Discord user id of whoever added it; NULL for the sheet or learning
  source_ref    TEXT,                     -- 'sheet' for tidbits from the admin's Google Sheet; the message id for learned ones
  created_at    TEXT NOT NULL
);
CREATE INDEX bot_member_tidbits_member ON bot_member_tidbits (member_id);

-- Tidbits removed with /me remove, /roster remove or a wipe, so the admin's sheet can't bring them back.
-- Only a fingerprint is kept (tidbitKey in src/members.ts), never the text.
CREATE TABLE bot_member_tidbit_removals (
  member_id     INTEGER NOT NULL REFERENCES bot_members (id) ON DELETE CASCADE,
  text_key      TEXT NOT NULL,
  removed_at    TEXT NOT NULL,
  PRIMARY KEY (member_id, text_key)
);

-- What the Worker last registered as slash commands, so the scheduled sync only calls Discord when commands.ts changes.
CREATE TABLE bot_command_registrations (
  guild_id      TEXT PRIMARY KEY,
  hash          TEXT NOT NULL,            -- SHA-256 of the registered commands JSON
  registered_at TEXT NOT NULL
);
