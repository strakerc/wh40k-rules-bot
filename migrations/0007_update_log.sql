-- Games Workshop's official rules update log (40k-rules.warhammer-community.com/en/update-log): the errata and FAQs
-- each rules version made, by army and publication. Written by indexing/updateLog.ts into rule_changes (source
-- 'official-log', one row per army, publication and Errata/FAQs part); this table records each version read, so it is
-- rewritten only when GW edits it.
CREATE TABLE IF NOT EXISTS update_log_versions (
  version     TEXT PRIMARY KEY,           -- e.g. v1.7
  released    TEXT NOT NULL,              -- YYYY-MM-DD, from the log's own heading
  hash        TEXT NOT NULL,
  fetched_at  TEXT NOT NULL
);
