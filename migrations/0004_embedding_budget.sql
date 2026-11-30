-- Chunks embedded per UTC day, across every indexing job, so together they stay under Workers AI's
-- free daily allowance. Written by indexing/embeddingBudget.ts, which also creates this table if a
-- run gets there before the migration does.
CREATE TABLE IF NOT EXISTS embedding_budget (
  day        TEXT PRIMARY KEY,           -- UTC date, YYYY-MM-DD
  chunks     INTEGER NOT NULL DEFAULT 0, -- reserved before each embedding batch
  updated_at TEXT NOT NULL
);
