// The indexer's dependencies over the Cloudflare REST API, for the GitHub Actions run.
// SQL mirrors what the queue consumer used to run inside the Worker.

import { createHash } from "node:crypto";
import type { Chunk } from "../workers/ingest/src/chunk";
import { openPdf, type PdfHandle } from "../workers/ingest/src/extract";
import { EMBEDDING_MODEL, MAX_ATTEMPTS, type IndexDeps, type IndexDoc, type PlanAction, type PlanRow } from "../workers/ingest/src/indexer";
import type { Cloudflare } from "./cloudflare";
import { CATEGORY as FP_CATEGORY, keptWhole } from "./factionPacks";
import { CATEGORY as RI_CATEGORY, objectIdFor as riObjectId, versionFor as riVersion, type CardStore } from "./rapidIngress";

const now = () => new Date().toISOString();

/** D1 allows at most 100 bound parameters per statement. */
const ROWS_PER_INSERT = 16; // 6 columns each
const IDS_PER_DELETE = 100;

export function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function isPdf(data: Uint8Array): boolean {
  return new TextDecoder().decode(data.subarray(0, 5)) === "%PDF-";
}

export interface PdfSource {
  fetch?: typeof fetch;
  /** Called once per version (and again if its bytes change), to archive them and record the hash. */
  archive(doc: IndexDoc, data: Uint8Array<ArrayBuffer>, hash: string): Promise<void>;
  warn?(line: string): void;
}

/**
 * Downloads the exact version a document row describes from the official site,
 * checks it is a PDF and archives it unless the same bytes are already on record.
 * The bytes are kept for the rest of the run, so later ranges don't download again.
 */
export function pdfLoader(source: PdfSource): (doc: IndexDoc) => Promise<PdfHandle> {
  const cache = new Map<string, Uint8Array<ArrayBuffer>>();
  const get = source.fetch ?? fetch;
  return async (doc) => {
    const key = `${doc.objectId}\n${doc.file}`;
    let data = cache.get(key);
    if (!data) {
      const res = await get(doc.url);
      if (!res.ok) throw new Error(`PDF download returned HTTP ${res.status}`);
      data = new Uint8Array(await res.arrayBuffer());
      if (!isPdf(data)) throw new Error("Downloaded file is not a PDF");
      const hash = sha256(data);
      if (doc.sha256 !== hash) {
        // Unexpected (GW gives each upload a new name), but the official file is the truth.
        if (doc.sha256) source.warn?.(`${doc.title}: the official PDF changed without a new filename; archiving it again`);
        await source.archive(doc, data, hash);
      }
      cache.clear(); // one document at a time; don't hold every faction pack in memory
      cache.set(key, data);
    }
    // pdf.js takes ownership of the buffer it is given, so hand it a copy.
    return openPdf(data.slice());
  };
}

/**
 * Archives a version in the private R2 bucket and records its hash, so it is only done
 * once. The archive is a nice-to-have (for later diffs), so a failed upload is reported
 * but doesn't stop indexing; without a hash on record it is tried again next time.
 */
export function r2Archive(cf: Cloudflare, warn: (line: string) => void): PdfSource["archive"] {
  return async (doc, data, hash) => {
    try {
      await cf.putObject(doc.r2Key, data, "application/pdf");
    } catch (err) {
      warn(`Could not archive ${doc.title} in R2: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    await cf.query("UPDATE documents SET sha256 = ?1 WHERE object_id = ?2 AND file = ?3", [hash, doc.objectId, doc.file]);
    await cf.query("UPDATE document_versions SET sha256 = ?1 WHERE object_id = ?2 AND file = ?3", [hash, doc.objectId, doc.file]);
  };
}

export function restDeps(cf: Cloudflare, open: (doc: IndexDoc) => Promise<PdfHandle>): Omit<IndexDeps, "enqueue"> {
  return {
    async getDocument(objectId) {
      const [r] = await cf.query<{ object_id: string; title: string; category: string; file: string; r2_key: string; url: string; sha256: string; removed_at: string | null }>(
        "SELECT object_id, title, category, file, r2_key, url, sha256, removed_at FROM documents WHERE object_id = ?1",
        [objectId],
      );
      return r
        ? { objectId: r.object_id, title: r.title, category: r.category, file: r.file, r2Key: r.r2_key, url: r.url, sha256: r.sha256, removedAt: r.removed_at }
        : null;
    },

    async getJob(objectId) {
      const [r] = await cf.query<{ file: string; status: string; next_page: number; body_size: number | null; last_heading: string | null; chunks: number }>(
        "SELECT file, status, next_page, body_size, last_heading, chunks FROM index_jobs WHERE object_id = ?1",
        [objectId],
      );
      return r ? { file: r.file, status: r.status, nextPage: r.next_page, bodySize: r.body_size, lastHeading: r.last_heading, chunks: r.chunks } : null;
    },

    openPdf: open,

    embed: (texts) => cf.embed(EMBEDDING_MODEL, texts),

    upsertVectors: (vectors) => cf.upsertVectors(vectors),

    async saveChunks(chunks: Chunk[]) {
      for (let i = 0; i < chunks.length; i += ROWS_PER_INSERT) {
        const rows = chunks.slice(i, i + ROWS_PER_INSERT);
        const values = rows.map((_, j) => `(${[1, 2, 3, 4, 5, 6].map((k) => `?${j * 6 + k}`).join(", ")})`).join(", ");
        await cf.query(
          `INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES ${values}
           ON CONFLICT (id) DO UPDATE SET doc_id = excluded.doc_id, page = excluded.page, heading = excluded.heading,
             text = excluded.text, doc_version = excluded.doc_version`,
          rows.flatMap((c) => [c.id, c.docId, c.page, c.heading, c.text, c.docVersion]),
        );
      }
    },

    async otherVersionIds(objectId, keepFile) {
      const rows = await cf.query<{ id: string }>("SELECT id FROM chunks WHERE doc_id = ?1 AND doc_version != ?2", [objectId, keepFile]);
      return rows.map((r) => r.id);
    },

    async versionIds(objectId, file) {
      const rows = await cf.query<{ id: string }>("SELECT id FROM chunks WHERE doc_id = ?1 AND doc_version = ?2", [objectId, file]);
      return rows.map((r) => r.id);
    },

    async deleteChunks(ids) {
      for (let i = 0; i < ids.length; i += IDS_PER_DELETE) {
        const batch = ids.slice(i, i + IDS_PER_DELETE);
        await cf.query(`DELETE FROM chunks WHERE id IN (${batch.map((_, j) => `?${j + 1}`).join(", ")})`, batch);
      }
    },

    deleteVectors: (ids) => cf.deleteVectors(ids),

    async saveProgress(objectId, u) {
      await cf.query(
        `INSERT INTO index_jobs (object_id, file, status, next_page, num_pages, body_size, last_heading, chunks, error, updated_at)
         VALUES (?1, ?2, ?3, COALESCE(?4, 1), ?5, ?6, ?7, COALESCE(?8, 0), ?9, ?10)
         ON CONFLICT (object_id) DO UPDATE SET
           file = excluded.file, status = excluded.status,
           next_page = COALESCE(?4, index_jobs.next_page), num_pages = COALESCE(?5, index_jobs.num_pages),
           body_size = COALESCE(?6, index_jobs.body_size), last_heading = ?7,
           chunks = COALESCE(?8, index_jobs.chunks), error = ?9, updated_at = ?10
         WHERE index_jobs.file = excluded.file`, // progress for an old version can't overwrite the new one
        [objectId, u.file ?? "", u.status ?? "pending", u.nextPage ?? null, u.numPages ?? null, u.bodySize ?? null,
          u.lastHeading ?? null, u.chunks ?? null, u.error ?? null, now()],
      );
    },
  };
}

/** Job bookkeeping the run does around indexRange. */
export interface JobStore {
  /** Forgets past progress: "all", one object id, or "faction-packs" (see purgeFactionPacks). */
  forget(force: string): Promise<void>;
  planRows(): Promise<PlanRow[]>;
  giveUp(action: Extract<PlanAction, { kind: "give-up" }>): Promise<void>;
  /** Marks a job as running from msg.fromPage, resetting or counting attempts. */
  start(action: Extract<PlanAction, { kind: "queue" }>): Promise<void>;
  /** The run stopped on its budget; the next run resumes here without counting an attempt. */
  pause(objectId: string, file: string, fromPage: number): Promise<void>;
  fail(objectId: string, file: string, error: string): Promise<void>;
  titles(): Promise<Map<string, string>>;
}

/**
 * Which documents a run works on: one category only, or everything but it. Wahapedia's
 * documents are indexed by their own workflow in the private data repository, which has
 * their text; the rules PDF workflow leaves them alone, and the other way round.
 */
export interface JobScope {
  category: string;
  only: boolean;
  /** A document this run can't index (its page couldn't be read): its job is left exactly as it is, FORCE or not. */
  except?: string;
}

export function restJobStore(cf: Cloudflare, scope?: JobScope): JobStore {
  const inScope = scope ? `d.category ${scope.only ? "=" : "!="} ?1${scope.except ? " AND d.object_id != ?2" : ""}` : "1 = 1";
  const scopeArgs = scope ? [scope.category, ...(scope.except ? [scope.except] : [])] : [];
  return {
    async forget(force) {
      if (force === "faction-packs") await purgeFactionPacks(cf);
      else if (force === "all" && scope) {
        await cf.query(`DELETE FROM index_jobs WHERE object_id IN (SELECT d.object_id FROM documents d WHERE ${inScope})`, scopeArgs);
      } else if (force === "all") await cf.query("DELETE FROM index_jobs");
      else if (force !== scope?.except) await cf.query("DELETE FROM index_jobs WHERE object_id = ?1", [force]);
    },

    async planRows() {
      const rows = await cf.query<{ object_id: string; file: string; job_file: string | null; status: string | null; attempts: number; next_page: number; updated_at: string | null }>(
        `SELECT d.object_id, d.file, j.file AS job_file, j.status, COALESCE(j.attempts, 0) AS attempts,
                COALESCE(j.next_page, 1) AS next_page, j.updated_at
         FROM documents d LEFT JOIN index_jobs j ON j.object_id = d.object_id
         WHERE d.removed_at IS NULL AND ${inScope}
         -- What members ask about most goes first: Core Rules and the key downloads, then faction
         -- packs, then missions, then legends, event companions and the rest. planIndexing keeps this order.
         ORDER BY CASE d.category WHEN 'core-rules-and-key-downloads' THEN 0 WHEN 'faction-packs' THEN 1
                  WHEN 'rapid-ingress' THEN 2 ELSE 3 END, d.object_id`,
        scopeArgs,
      );
      return rows.map((r) => ({ objectId: r.object_id, file: r.file, jobFile: r.job_file, status: r.status, attempts: r.attempts, nextPage: r.next_page, updatedAt: r.updated_at }));
    },

    async giveUp(a) {
      await cf.query(
        "UPDATE index_jobs SET status = 'failed', attempts = ?1, error = ?2, updated_at = ?3 WHERE object_id = ?4 AND file = ?5",
        [MAX_ATTEMPTS, a.error, now(), a.objectId, a.file],
      );
    },

    async start({ msg, resetAttempts, countAttempt }) {
      await cf.query(
        `INSERT INTO index_jobs (object_id, file, status, next_page, attempts, chunks, updated_at) VALUES (?1, ?2, 'pending', ?3, 0, 0, ?4)
         ON CONFLICT (object_id) DO UPDATE SET file = ?2, status = 'pending', next_page = ?3, updated_at = ?4, error = NULL,
           attempts = CASE WHEN ?5 THEN 0 WHEN ?6 THEN index_jobs.attempts + 1 ELSE index_jobs.attempts END,
           chunks = CASE WHEN ?5 THEN 0 ELSE index_jobs.chunks END,
           last_heading = CASE WHEN ?5 THEN NULL ELSE index_jobs.last_heading END,
           body_size = CASE WHEN ?5 THEN NULL ELSE index_jobs.body_size END`,
        [msg.objectId, msg.file, msg.fromPage, now(), resetAttempts ? 1 : 0, countAttempt ? 1 : 0],
      );
    },

    async pause(objectId, file, fromPage) {
      await cf.query(
        "UPDATE index_jobs SET status = 'paused', next_page = ?1, updated_at = ?2 WHERE object_id = ?3 AND file = ?4",
        [fromPage, now(), objectId, file],
      );
    },

    async fail(objectId, file, error) {
      await cf.query(
        `UPDATE index_jobs SET status = 'failed', attempts = attempts + 1, error = ?1, updated_at = ?2
         WHERE object_id = ?3 AND file = ?4`,
        [error.slice(0, 1000), now(), objectId, file],
      );
    },

    async titles() {
      const rows = await cf.query<{ object_id: string; title: string }>("SELECT object_id, title FROM documents");
      return new Map(rows.map((r) => [r.object_id, r.title]));
    },
  };
}

/**
 * Removes everything indexed for the faction packs that are now indexed for their Rules Updates and
 * FAQs only (all but the packs kept whole), and forgets their progress so they are indexed
 * again from the start. Vectors go before their D1 rows, since the rows are how they're found.
 */
export async function purgeFactionPacks(cf: Pick<Cloudflare, "query" | "deleteVectors">): Promise<number> {
  const docs = await cf.query<{ object_id: string; title: string }>("SELECT object_id, title FROM documents WHERE category = ?1", [FP_CATEGORY]);
  let removed = 0;
  for (const d of docs.filter((d) => !keptWhole(d.title))) {
    const ids = (await cf.query<{ id: string }>("SELECT id FROM chunks WHERE doc_id = ?1", [d.object_id])).map((r) => r.id);
    for (let i = 0; i < ids.length; i += IDS_PER_DELETE) {
      const batch = ids.slice(i, i + IDS_PER_DELETE);
      await cf.deleteVectors(batch);
      await cf.query(`DELETE FROM chunks WHERE id IN (${batch.map((_, j) => `?${j + 1}`).join(", ")})`, batch);
    }
    await cf.query("DELETE FROM index_jobs WHERE object_id = ?1", [d.object_id]);
    removed += ids.length;
  }
  return removed;
}

/** Document rows for Rapid Ingress mission cards (see rapidIngress.ts). */
export function restCardStore(cf: Cloudflare): CardStore {
  return {
    async lastChecked() {
      const [r] = await cf.query<{ at: string | null }>("SELECT MAX(fetched_at) AS at FROM documents WHERE category = ?1", [RI_CATEGORY]);
      return r?.at ?? null;
    },

    async save(card, at) {
      const id = riObjectId(card.slug);
      const file = riVersion(card);
      const [prev] = await cf.query<{ file: string; removed_at: string | null }>("SELECT file, removed_at FROM documents WHERE object_id = ?1", [id]);
      await cf.query(
        `INSERT INTO documents (object_id, title, slug, category, file, url, file_size, created_at, last_updated, r2_key, sha256, fetched_at, removed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?7, '', ?8, ?9, NULL)
         ON CONFLICT (object_id) DO UPDATE SET title = excluded.title, slug = excluded.slug, category = excluded.category,
           url = excluded.url, sha256 = excluded.sha256, fetched_at = excluded.fetched_at, removed_at = NULL,
           last_updated = CASE WHEN documents.file = excluded.file THEN documents.last_updated ELSE excluded.last_updated END,
           file = excluded.file`,
        [id, card.title, card.slug, RI_CATEGORY, file, card.url, at.slice(0, 10), card.hash, at],
      );
      return !prev || prev.file !== file || prev.removed_at !== null;
    },

    async removeOthers(keep, at, maxShare) {
      const live = await cf.query<{ object_id: string }>("SELECT object_id FROM documents WHERE category = ?1 AND removed_at IS NULL", [RI_CATEGORY]);
      const gone = live.map((r) => r.object_id).filter((id) => !keep.includes(id));
      if (gone.length > Math.max(3, live.length * maxShare)) throw new Error(`Rapid Ingress check would remove ${gone.length} of ${live.length} cards; not removing any`);
      for (const id of gone) await cf.query("UPDATE documents SET removed_at = ?1 WHERE object_id = ?2", [at, id]);
      return gone.length;
    },
  };
}
