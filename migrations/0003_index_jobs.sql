-- Progress of turning each document's PDF into chunks and vectors. Written by indexing/ (GitHub Actions).
-- A long PDF is indexed a range of pages at a time; next_page says where the next job starts.
CREATE TABLE index_jobs (
  object_id     TEXT PRIMARY KEY REFERENCES documents (object_id),
  file          TEXT NOT NULL,            -- the version being (or last) indexed
  status        TEXT NOT NULL,            -- pending | paused | done | failed | skipped
  next_page     INTEGER NOT NULL DEFAULT 1,
  num_pages     INTEGER,
  body_size     REAL,                     -- typical body font size, fixed on the first range
  last_heading  TEXT,                     -- heading in force at the end of the last indexed page
  chunks        INTEGER NOT NULL DEFAULT 0,
  attempts      INTEGER NOT NULL DEFAULT 0,
  error         TEXT,
  updated_at    TEXT NOT NULL
);
