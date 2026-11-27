// Turns a stored PDF into chunks (D1) and vectors (Vectorize), a range of pages per job.

import { bodySize, chunkPages, embeddingText, type Chunk } from "./chunk";
import type { PdfHandle, PageText } from "./extract";

export const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";

/** Categories that hold maps and diagrams, not rules text. */
export const SKIP_CATEGORIES = new Set(["terrain-area-footprints"]);

export interface IndexMessage {
  objectId: string;
  file: string;
  fromPage: number;
}

export interface IndexDoc {
  objectId: string;
  title: string;
  category: string;
  file: string;
  r2Key: string;
  removedAt: string | null;
}

export interface JobState {
  file: string;
  status: string;
  nextPage: number;
  bodySize: number | null;
  lastHeading: string | null;
  chunks: number;
}

export interface IndexDeps {
  getDocument(objectId: string): Promise<IndexDoc | null>;
  getJob(objectId: string): Promise<JobState | null>;
  openPdf(r2Key: string): Promise<PdfHandle>;
  embed(texts: string[]): Promise<number[][]>;
  upsertVectors(vectors: { id: string; values: number[]; metadata: { doc_id: string; page: number } }[]): Promise<void>;
  saveChunks(chunks: Chunk[]): Promise<void>;
  /** Deletes chunks of other versions of this document; returns their ids. */
  deleteOtherVersions(objectId: string, keepFile: string): Promise<string[]>;
  deleteVectors(ids: string[]): Promise<void>;
  saveProgress(objectId: string, update: Partial<JobState> & { numPages?: number; error?: string | null }): Promise<void>;
  enqueue(msg: IndexMessage): Promise<void>;
}

export interface IndexOptions {
  pagesPerJob: number;
  embedBatch: number;
  /** Pages sampled across the document to find the body-text size. */
  samplePages: number;
}

export const DEFAULT_INDEX_OPTIONS: IndexOptions = { pagesPerJob: 25, embedBatch: 50, samplePages: 12 };

export type IndexOutcome = "stale" | "skipped" | "continued" | "done";

function samplePageNumbers(numPages: number, count: number): number[] {
  if (numPages <= count) return Array.from({ length: numPages }, (_, i) => i + 1);
  const step = numPages / count;
  return [...new Set(Array.from({ length: count }, (_, i) => Math.min(numPages, Math.floor(i * step) + 1)))];
}

/**
 * Indexes one range of pages of one document version. A job for a version
 * that is no longer current is dropped. The last range removes the chunks and
 * vectors of older versions, which is when the new rules fully replace the old.
 */
export async function indexRange(deps: IndexDeps, msg: IndexMessage, opts: IndexOptions = DEFAULT_INDEX_OPTIONS): Promise<IndexOutcome> {
  const doc = await deps.getDocument(msg.objectId);
  if (!doc || doc.file !== msg.file) return "stale";
  if (SKIP_CATEGORIES.has(doc.category)) {
    await deps.saveProgress(doc.objectId, { file: doc.file, status: "skipped", error: null });
    return "skipped";
  }
  const job = await deps.getJob(doc.objectId);
  // A duplicate or out-of-order message for a range already done is ignored.
  if (job && job.file === msg.file && (job.status === "done" || job.nextPage > msg.fromPage)) return "stale";

  const pdf = await deps.openPdf(doc.r2Key);
  try {
    const firstRange = msg.fromPage === 1;
    let body = firstRange ? null : job?.bodySize ?? null;
    if (body === null) {
      const sample: PageText[] = [];
      for (const n of samplePageNumbers(pdf.numPages, opts.samplePages)) sample.push(await pdf.page(n));
      body = bodySize(sample);
    }

    const from = msg.fromPage;
    const to = Math.min(pdf.numPages, from + opts.pagesPerJob - 1);
    const pages: PageText[] = [];
    for (let n = from; n <= to; n++) pages.push(await pdf.page(n));

    const carry = firstRange ? null : job?.lastHeading ?? null;
    const { chunks, lastHeading } = chunkPages(doc.objectId, doc.file, pages, body, carry);

    for (let i = 0; i < chunks.length; i += opts.embedBatch) {
      const batch = chunks.slice(i, i + opts.embedBatch);
      const vectors = await deps.embed(batch.map((c) => embeddingText(doc.title, c)));
      if (vectors.length !== batch.length) throw new Error(`Embedding returned ${vectors.length} vectors for ${batch.length} chunks`);
      await deps.upsertVectors(batch.map((c, j) => ({ id: c.id, values: vectors[j]!, metadata: { doc_id: c.docId, page: c.page } })));
    }
    await deps.saveChunks(chunks);

    const total = (firstRange ? 0 : job?.chunks ?? 0) + chunks.length;
    if (to < pdf.numPages) {
      await deps.saveProgress(doc.objectId, {
        file: doc.file, status: "pending", nextPage: to + 1, numPages: pdf.numPages, bodySize: body, lastHeading, chunks: total, error: null,
      });
      await deps.enqueue({ objectId: doc.objectId, file: doc.file, fromPage: to + 1 });
      return "continued";
    }

    const old = await deps.deleteOtherVersions(doc.objectId, doc.file);
    for (let i = 0; i < old.length; i += 500) await deps.deleteVectors(old.slice(i, i + 500));
    await deps.saveProgress(doc.objectId, {
      file: doc.file, status: "done", nextPage: pdf.numPages + 1, numPages: pdf.numPages, bodySize: body, lastHeading, chunks: total, error: null,
    });
    return "done";
  } finally {
    await pdf.close();
  }
}

export interface PlanRow {
  objectId: string;
  file: string;
  jobFile: string | null;
  status: string | null;
  attempts: number;
  nextPage: number;
  updatedAt: string | null;
}

export const MAX_ATTEMPTS = 3;
/** A job that has not moved for this long is assumed lost and started again. */
export const STUCK_AFTER_MS = 2 * 3600_000;

/**
 * Decides which live documents need (re)indexing: never indexed, a new
 * version, a failure with attempts left, or a job that stalled.
 */
export function planIndexing(rows: PlanRow[], now: number, limit: number): { msg: IndexMessage; resetAttempts: boolean }[] {
  const out: { msg: IndexMessage; resetAttempts: boolean }[] = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    if (!r.status || r.jobFile !== r.file) {
      out.push({ msg: { objectId: r.objectId, file: r.file, fromPage: 1 }, resetAttempts: true });
    } else if (r.status === "failed" && r.attempts < MAX_ATTEMPTS) {
      out.push({ msg: { objectId: r.objectId, file: r.file, fromPage: r.nextPage }, resetAttempts: false });
    } else if (r.status === "pending" && r.updatedAt && now - Date.parse(r.updatedAt) > STUCK_AFTER_MS) {
      out.push({ msg: { objectId: r.objectId, file: r.file, fromPage: r.nextPage }, resetAttempts: false });
    }
  }
  return out;
}
