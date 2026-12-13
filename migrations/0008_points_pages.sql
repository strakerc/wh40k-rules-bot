-- The Munitorum Field Manual's faction pages on GW's rules website (indexing/officialPoints.ts): when each was read,
-- its version, and a hash of the points changes it marks, so unchanged pages cost no writes.
CREATE TABLE IF NOT EXISTS points_pages (
  slug TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  hash TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
