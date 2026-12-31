// Turns a rules PDF into chunks (D1) and vectors (Vectorize), a range of pages at a time.
// Runs in GitHub Actions (indexing/), which talks to Cloudflare through its REST API, so
// the Workers free plan is enough: no queue consumer and no long CPU time on Cloudflare.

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
  url: string;
  sha256: string;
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
  /** Opens the exact PDF version the document row describes. */
  openPdf(doc: IndexDoc): Promise<PdfHandle>;
  embed(texts: string[]): Promise<number[][]>;
  upsertVectors(vectors: { id: string; values: number[]; metadata: { doc_id: string; page: number } }[]): Promise<void>;
  saveChunks(chunks: Chunk[]): Promise<void>;
  /** Ids of this document's chunks from versions other than `keepFile`. */
  otherVersionIds(objectId: string, keepFile: string): Promise<string[]>;
  /** Ids of this document's chunks for exactly `file`. */
  versionIds(objectId: string, file: string): Promise<string[]>;
  deleteChunks(ids: string[]): Promise<void>;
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

export const DEFAULT_INDEX_OPTIONS: IndexOptions = { pagesPerJob: 20, embedBatch: 50, samplePages: 12 };

export type IndexOutcome = "stale" | "skipped" | "continued" | "done";

function samplePageNumbers(numPages: number, count: number): number[] {
  if (numPages <= count) return Array.from({ length: numPages }, (_, i) => i + 1);
  const step = numPages / count;
  return [...new Set(Array.from({ length: count }, (_, i) => Math.min(numPages, Math.floor(i * step) + 1)))];
}

/** Removes chunks and their vectors: vectors first, so a failure can be retried from D1. */
async function removeChunks(deps: IndexDeps, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500);
    await deps.deleteVectors(batch);
    await deps.deleteChunks(batch);
  }
}

function isCurrent(doc: IndexDoc | null, file: string): doc is IndexDoc {
  return !!doc && doc.file === file && !doc.removedAt;
}

/**
 * Indexes one range of pages of one document version. A job for a version
 * that is no longer current (or a removed document) is dropped, and if the
 * document changed while the job ran, whatever it wrote is removed again.
 * The last range removes older versions, which is when new rules replace old.
 */
export async function indexRange(deps: IndexDeps, msg: IndexMessage, opts: IndexOptions = DEFAULT_INDEX_OPTIONS): Promise<IndexOutcome> {
  const doc = await deps.getDocument(msg.objectId);
  if (!isCurrent(doc, msg.file)) return "stale";
  if (SKIP_CATEGORIES.has(doc.category)) {
    await deps.saveProgress(doc.objectId, { file: doc.file, status: "skipped", error: null });
    return "skipped";
  }
  const job = await deps.getJob(doc.objectId);
  // A duplicate or out-of-order message for a range already done is ignored.
  if (job && job.file === msg.file && (job.status === "done" || job.nextPage > msg.fromPage)) return "stale";

  const pdf = await deps.openPdf(doc);
  let body: number;
  let chunks: Chunk[];
  let lastHeading: string | null;
  let numPages: number;
  let to: number;
  const read = new Set<number>(); // real page numbers: a faction pack's kept part starts past page 1
  try {
    numPages = pdf.numPages;
    const firstRange = msg.fromPage === 1;
    let known = firstRange ? null : job?.bodySize ?? null;
    if (known === null) {
      const sample: PageText[] = [];
      for (const n of samplePageNumbers(numPages, opts.samplePages)) sample.push(await pdf.page(n));
      known = bodySize(sample);
    }
    body = known;
    to = Math.min(numPages, msg.fromPage + opts.pagesPerJob - 1);
    const pages: PageText[] = [];
    for (let n = msg.fromPage; n <= to; n++) pages.push(await pdf.page(n));
    for (const p of pages) read.add(p.page);
    ({ chunks, lastHeading } = chunkPages(doc.objectId, doc.file, pages, body, firstRange ? null : job?.lastHeading ?? null));
  } finally {
    await pdf.close();
  }

  // Chunks go to D1 first: cleanup finds a version's vectors through its D1 rows, so a
  // range that stops part-way (out of embedding budget, say) never leaves vectors behind
  // that nothing can find. A chunk without a vector is simply not searchable yet.
  await deps.saveChunks(chunks);
  for (let i = 0; i < chunks.length; i += opts.embedBatch) {
    const batch = chunks.slice(i, i + opts.embedBatch);
    const vectors = await deps.embed(batch.map((c) => embeddingText(doc.title, c)));
    if (vectors.length !== batch.length) throw new Error(`Embedding returned ${vectors.length} vectors for ${batch.length} chunks`);
    await deps.upsertVectors(batch.map((c, j) => ({ id: c.id, values: vectors[j]!, metadata: { doc_id: c.docId, page: c.page } })));
  }

  // The document may have been updated or removed while we parsed: undo our writes.
  if (!isCurrent(await deps.getDocument(msg.objectId), msg.file)) {
    await removeChunks(deps, await deps.versionIds(msg.objectId, msg.file));
    return "stale";
  }

  // Indexed before and cut into more chunks then: these pages' old last ones weren't overwritten.
  const written = new Set(chunks.map((c) => c.id));
  await removeChunks(deps, (await deps.versionIds(doc.objectId, doc.file)).filter((id) => read.has(Number(id.split(":").at(-2))) && !written.has(id)));

  const total = (msg.fromPage === 1 ? 0 : job?.chunks ?? 0) + chunks.length;
  if (to < numPages) {
    await deps.saveProgress(doc.objectId, {
      file: doc.file, status: "pending", nextPage: to + 1, numPages, bodySize: body, lastHeading, chunks: total, error: null,
    });
    await deps.enqueue({ objectId: doc.objectId, file: doc.file, fromPage: to + 1 });
    return "continued";
  }

  await removeChunks(deps, await deps.otherVersionIds(doc.objectId, doc.file));
  await deps.saveProgress(doc.objectId, {
    file: doc.file, status: "done", nextPage: numPages + 1, numPages, bodySize: body, lastHeading, chunks: total, error: null,
  });
  return "done";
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

/** A "pending" job touched more recently than this may still be running elsewhere. */
export const ACTIVE_MS = 70 * 60_000; // the workflow's 60-minute timeout, plus margin

/** Attempts per document version, counting failures and runs that died mid-document. */
export const MAX_ATTEMPTS = 3;

export type PlanAction =
  | { kind: "queue"; msg: IndexMessage; resetAttempts: boolean; countAttempt: boolean }
  | { kind: "give-up"; objectId: string; file: string; error: string };

/**
 * Decides which live documents need (re)indexing and where to start:
 * - never indexed, or a new version: from page 1, with attempts reset;
 * - "paused" (a run stopped on its daily budget): resume, no attempt counted;
 * - "pending" and untouched for ACTIVE_MS (a run died part-way): resume, counting
 *   an attempt, and give up after MAX_ATTEMPTS so a PDF that keeps crashing shows
 *   as failed. A recently touched pending job is left alone: another run (a manual
 *   one, say) may be working on it;
 * - "failed" with attempts left: resume.
 */
export function planIndexing(rows: PlanRow[], now: number = Date.now()): PlanAction[] {
  const out: PlanAction[] = [];
  const resume = (r: PlanRow, countAttempt: boolean): PlanAction => ({
    kind: "queue", msg: { objectId: r.objectId, file: r.file, fromPage: r.nextPage }, resetAttempts: false, countAttempt,
  });
  for (const r of rows) {
    if (!r.status || r.jobFile !== r.file) {
      out.push({ kind: "queue", msg: { objectId: r.objectId, file: r.file, fromPage: 1 }, resetAttempts: true, countAttempt: false });
    } else if (r.status === "paused") {
      out.push(resume(r, false));
    } else if (r.status === "failed" && r.attempts < MAX_ATTEMPTS) {
      out.push(resume(r, false));
    } else if (r.status === "pending") {
      const touched = r.updatedAt ? Date.parse(r.updatedAt) : NaN;
      if (now - touched < ACTIVE_MS) continue;
      out.push(
        r.attempts + 1 >= MAX_ATTEMPTS
          ? { kind: "give-up", objectId: r.objectId, file: r.file,
              error: `Stopped at page ${r.nextPage} after ${MAX_ATTEMPTS} attempts (the run keeps dying on this document)` }
          : resume(r, true),
      );
    }
  }
  // Resume half-done documents before starting new ones, so updates finish first.
  const rank = (a: PlanAction) => (a.kind === "give-up" ? 0 : a.msg.fromPage > 1 ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b));
}
