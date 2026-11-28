-- The armies each member plays, for the bot's jokes ("the Ork player rolled ones again").
-- One comma-separated list per member (normalizeArmies in workers/bot/src/members.ts).

ALTER TABLE bot_members ADD COLUMN armies TEXT;
-- sheet | admin | self. Like real names: the sheet only replaces what the sheet set, and nothing replaces 'self'.
-- 'self' with no armies means the member cleared them (/me armies with nothing, or /forget-me).
ALTER TABLE bot_members ADD COLUMN armies_source TEXT;
