-- Corrections are screened before they count: Claude sorts each one made with the Correct this button, and jokes,
-- trolling, opinions and anything else that isn't a serious rules claim are saved as rejected (reviewed_by 'screen')
-- and never used in answers. A serious one is saved rejected with reviewed_by 'pending' until its review card is up,
-- then made active. See correctionJob in workers/bot/src/handlers.ts.

-- How Claude sorted it: correction | joke | disagree | agree | question | other | refused. Null for corrections made before
-- screening, and for corrections to private answers (never used in answers, so not screened).
ALTER TABLE bot_corrections ADD COLUMN screen TEXT;

-- The Discord interaction (the Correct this form) it came from, so a job delivered twice saves it once.
ALTER TABLE bot_corrections ADD COLUMN interaction_id TEXT;
CREATE UNIQUE INDEX bot_corrections_interaction_id ON bot_corrections (interaction_id);
