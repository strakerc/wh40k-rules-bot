-- Searchable pieces of each document. Written by the ingest Worker, read by the bot.
-- Vectorize (index wh40k-rules, 768 dims, cosine, @cf/baai/bge-base-en-v1.5) uses chunks.id
-- as the vector id, with metadata {doc_id, page}. When a document changes, its old chunks
-- and vectors are deleted and the new ones inserted.
CREATE TABLE chunks (
  id            TEXT PRIMARY KEY,         -- "<doc_id>:<page>:<n>"
  doc_id        TEXT NOT NULL REFERENCES documents (object_id),
  page          INTEGER NOT NULL,         -- 1-based PDF page
  heading       TEXT,                     -- rule or section name, when detected
  text          TEXT NOT NULL,
  doc_version   TEXT NOT NULL             -- the PDF filename this chunk came from
);
CREATE INDEX chunks_doc_id ON chunks (doc_id);
