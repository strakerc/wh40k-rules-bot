-- Follow-up answers: when members correct an answer, the bot answers the question again with their corrections and
-- posts the new ruling as a reply under the old one. Corrections that arrive within 5 minutes of the first are
-- answered together. See workers/bot/src/followups.ts.

CREATE TABLE bot_followups (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  answer_id     TEXT NOT NULL REFERENCES bot_answers (id), -- the answer that was corrected
  status        TEXT NOT NULL,            -- queued | posting | posted | failed | skipped | uncertain (may have posted: never retried)
  attempts      INTEGER NOT NULL DEFAULT 0, -- failed attempts
  new_answer_id TEXT,                     -- the follow-up's own row in bot_answers, so it can be corrected too
  message_id    TEXT,                     -- Discord message id of the follow-up, once posted
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX bot_followups_status ON bot_followups (status, updated_at);

-- The follow-up that answered a correction. 0 for corrections made before follow-ups existed: they never get one.
ALTER TABLE bot_corrections ADD COLUMN followup_id INTEGER;
UPDATE bot_corrections SET followup_id = 0;
CREATE INDEX bot_corrections_followup_id ON bot_corrections (followup_id, created_at);

-- Reply sorting now tries a reply up to 9 times (it was 3): replies already given up on stay given up on, so an old
-- correction card isn't put up again and an old correction doesn't get a follow-up.
UPDATE bot_replies SET sort_attempts = 9 WHERE kind = 'correction_unshown' AND sort_attempts >= 3;
