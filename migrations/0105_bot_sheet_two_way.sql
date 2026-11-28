-- Two-way sync with the admin's Google Sheet (workers/bot/src/sheetSync.ts).

-- When a tidbit added in Discord (/me add, /roster add, learned) was copied into the sheet. Once it has been, deleting
-- it from the sheet deletes it from the bot; before that, a tidbit missing from the sheet is simply new.
ALTER TABLE bot_member_tidbits ADD COLUMN sheet_synced_at TEXT;

-- The real name and armies the sheet and the bot last agreed on, and when. The next sync compares both sides with
-- these to tell which side changed: a change on one side is copied to the other. Stored JSON-encoded ('"Alex"', or
-- 'null' for agreed-empty); NULL means never synced. sheet_synced_at is when. All three are cleared when a member is wiped.
ALTER TABLE bot_members ADD COLUMN sheet_real_name TEXT;
ALTER TABLE bot_members ADD COLUMN sheet_armies TEXT;
ALTER TABLE bot_members ADD COLUMN sheet_synced_at TEXT;
