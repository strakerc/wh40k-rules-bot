// D1, R2, Vectorize and Workers AI implementations of the indexer's dependencies.

import type { Chunk } from "./chunk";
import { openPdf } from "./extract";
import { EMBEDDING_MODEL, MAX_ATTEMPTS, planIndexing, type IndexDeps, type IndexMessage, type JobState, type PlanRow } from "./indexer";

export interface IndexEnv {
  DB: D1Database;
  PDFS: R2Bucket;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  INDEX_QUEUE: Queue<IndexMessage>;
}

const now = () => new Date().toISOString();

export function indexDeps(env: IndexEnv): IndexDeps {
  return {
    async getDocument(objectId) {
      const r = await env.DB.prepare(
        "SELECT object_id, title, category, file, r2_key, removed_at FROM documents WHERE object_id = ?1",
      )
        .bind(objectId)
        .first<{ object_id: string; title: string; category: string; file: string; r2_key: string; removed_at: string | null }>();
      return r && { objectId: r.object_id, title: r.title, category: r.category, file: r.file, r2Key: r.r2_key, removedAt: r.removed_at };
    },

    async getJob(objectId) {
      const r = await env.DB.prepare(
        "SELECT file, status, next_page, body_size, last_heading, chunks FROM index_jobs WHERE object_id = ?1",
      )
        .bind(objectId)
        .first<{ file: string; status: string; next_page: number; body_size: number | null; last_heading: string | null; chunks: number }>();
      return r && { file: r.file, status: r.status, nextPage: r.next_page, bodySize: r.body_size, lastHeading: r.last_heading, chunks: r.chunks };
    },

    async openPdf(r2Key) {
      const obj = await env.PDFS.get(r2Key);
      if (!obj) throw new Error(`PDF missing from R2: ${r2Key}`);
      return openPdf(new Uint8Array(await obj.arrayBuffer()));
    },

    async embed(texts) {
      const out = (await env.AI.run(EMBEDDING_MODEL, { text: texts })) as { data?: number[][] };
      if (!out.data) throw new Error("Embedding model returned no vectors");
      return out.data;
    },

    async upsertVectors(vectors) {
      if (vectors.length) await env.VECTORIZE.upsert(vectors);
    },

    async saveChunks(chunks: Chunk[]) {
      const stmt = env.DB.prepare(
        `INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (id) DO UPDATE SET doc_id = excluded.doc_id, page = excluded.page, heading = excluded.heading,
           text = excluded.text, doc_version = excluded.doc_version`,
      );
      for (let i = 0; i < chunks.length; i += 50) {
        await env.DB.batch(chunks.slice(i, i + 50).map((c) => stmt.bind(c.id, c.docId, c.page, c.heading, c.text, c.docVersion)));
      }
    },

    async otherVersionIds(objectId, keepFile) {
      const { results } = await env.DB.prepare("SELECT id FROM chunks WHERE doc_id = ?1 AND doc_version != ?2")
        .bind(objectId, keepFile)
        .all<{ id: string }>();
      return results.map((r) => r.id);
    },

    async versionIds(objectId, file) {
      const { results } = await env.DB.prepare("SELECT id FROM chunks WHERE doc_id = ?1 AND doc_version = ?2")
        .bind(objectId, file)
        .all<{ id: string }>();
      return results.map((r) => r.id);
    },

    async deleteChunks(ids) {
      const stmt = env.DB.prepare("DELETE FROM chunks WHERE id = ?1");
      for (let i = 0; i < ids.length; i += 100) await env.DB.batch(ids.slice(i, i + 100).map((id) => stmt.bind(id)));
    },

    async deleteVectors(ids) {
      if (ids.length) await env.VECTORIZE.deleteByIds(ids);
    },

    async saveProgress(objectId, u) {
      await env.DB.prepare(
        `INSERT INTO index_jobs (object_id, file, status, next_page, num_pages, body_size, last_heading, chunks, error, updated_at)
         VALUES (?1, ?2, ?3, COALESCE(?4, 1), ?5, ?6, ?7, COALESCE(?8, 0), ?9, ?10)
         ON CONFLICT (object_id) DO UPDATE SET
           file = excluded.file, status = excluded.status,
           next_page = COALESCE(?4, index_jobs.next_page), num_pages = COALESCE(?5, index_jobs.num_pages),
           body_size = COALESCE(?6, index_jobs.body_size), last_heading = ?7,
           chunks = COALESCE(?8, index_jobs.chunks), error = ?9, updated_at = ?10
         WHERE index_jobs.file = excluded.file`, // a late job for an old version can't overwrite the new one
      )
        .bind(objectId, u.file ?? "", u.status ?? "pending", u.nextPage ?? null, u.numPages ?? null, u.bodySize ?? null,
          u.lastHeading ?? null, u.chunks ?? null, u.error ?? null, now())
        .run();
    },

    async enqueue(msg) {
      await env.INDEX_QUEUE.send(msg);
    },
  };
}

export async function markFailed(db: D1Database, objectId: string, file: string, error: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO index_jobs (object_id, file, status, attempts, error, updated_at) VALUES (?1, ?2, 'failed', 1, ?3, ?4)
       ON CONFLICT (object_id) DO UPDATE SET status = 'failed', attempts = index_jobs.attempts + 1, error = ?3, updated_at = ?4
       WHERE index_jobs.file = ?2`,
    )
    .bind(objectId, file, error.slice(0, 1000), now())
    .run();
}

/**
 * Queues indexing for every live document that needs it. `force` ("all" or one
 * object id) first forgets past progress, to rebuild after a parser change or
 * to retry a document that ran out of attempts. Returns how many were queued.
 */
export async function scheduleIndexing(env: IndexEnv, opts: { limit?: number; force?: string } = {}): Promise<number> {
  const limit = opts.limit ?? 50;
  if (opts.force === "all") {
    await env.DB.prepare("DELETE FROM index_jobs").run();
  } else if (opts.force) {
    await env.DB.prepare("DELETE FROM index_jobs WHERE object_id = ?1").bind(opts.force).run();
  }
  const { results } = await env.DB.prepare(
    `SELECT d.object_id, d.file, j.file AS job_file, j.status, COALESCE(j.attempts, 0) AS attempts,
            COALESCE(j.next_page, 1) AS next_page, j.updated_at
     FROM documents d LEFT JOIN index_jobs j ON j.object_id = d.object_id
     WHERE d.removed_at IS NULL ORDER BY d.object_id`,
  ).all<{ object_id: string; file: string; job_file: string | null; status: string | null; attempts: number; next_page: number; updated_at: string | null }>();
  const rows: PlanRow[] = results.map((r) => ({
    objectId: r.object_id, file: r.file, jobFile: r.job_file, status: r.status, attempts: r.attempts, nextPage: r.next_page, updatedAt: r.updated_at,
  }));

  const queued: IndexMessage[] = [];
  for (const action of planIndexing(rows, Date.now(), limit)) {
    if (action.kind === "give-up") {
      await env.DB.prepare(
        "UPDATE index_jobs SET status = 'failed', attempts = ?1, error = ?2, updated_at = ?3 WHERE object_id = ?4 AND file = ?5",
      )
        .bind(MAX_ATTEMPTS, action.error, now(), action.objectId, action.file)
        .run();
      continue;
    }
    const { msg, resetAttempts, countAttempt } = action;
    await env.DB.prepare(
      `INSERT INTO index_jobs (object_id, file, status, next_page, attempts, chunks, updated_at) VALUES (?1, ?2, 'pending', ?3, 0, 0, ?4)
       ON CONFLICT (object_id) DO UPDATE SET file = ?2, status = 'pending', next_page = ?3, updated_at = ?4, error = NULL,
         attempts = CASE WHEN ?5 THEN 0 WHEN ?6 THEN index_jobs.attempts + 1 ELSE index_jobs.attempts END,
         chunks = CASE WHEN ?5 THEN 0 ELSE index_jobs.chunks END,
         last_heading = CASE WHEN ?5 THEN NULL ELSE index_jobs.last_heading END,
         body_size = CASE WHEN ?5 THEN NULL ELSE index_jobs.body_size END`,
    )
      .bind(msg.objectId, msg.file, msg.fromPage, now(), resetAttempts ? 1 : 0, countAttempt ? 1 : 0)
      .run();
    queued.push(msg);
  }
  if (queued.length) await env.INDEX_QUEUE.sendBatch(queued.map((body) => ({ body })));
  return queued.length;
}

export type { JobState };
