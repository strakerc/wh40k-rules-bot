import { describe, expect, it } from "vitest";
import type { Chunk } from "../../workers/ingest/src/chunk";
import { openPdf } from "../../workers/ingest/src/extract";
import type { IndexDeps, IndexDoc, JobState, PlanRow } from "../../workers/ingest/src/indexer";
import { makePdf } from "../../workers/ingest/test/pdf-fixture";
import { BudgetError } from "../cloudflare";
import type { JobStore } from "../deps";
import { runIndexing, summary } from "../run";

interface Job extends JobState { attempts: number; error: string | null }

async function rulesPdf(pages: number) {
  return makePdf(
    Array.from({ length: pages }, (_, i) => [
      { text: `RULE ${i + 1}`, size: 16 },
      { text: `Body text for rule ${i + 1}, long enough to be kept as a chunk of rules text.`, size: 9 },
    ]),
  );
}

function world(docs: IndexDoc[], pdfs: Record<string, Uint8Array>) {
  const jobs = new Map<string, Job>();
  const chunks = new Map<string, Chunk>();
  const log: string[] = [];
  let embedFails: Error | null = null;
  const deps: Omit<IndexDeps, "enqueue"> = {
    getDocument: async (id) => docs.find((d) => d.objectId === id) ?? null,
    getJob: async (id) => jobs.get(id) ?? null,
    openPdf: async (d) => {
      const pdf = pdfs[d.objectId];
      if (!pdf) throw new Error("PDF download returned HTTP 404");
      return openPdf(pdf.slice());
    },
    embed: async (texts) => {
      if (embedFails) throw embedFails;
      return texts.map(() => [0.5]);
    },
    upsertVectors: async () => {},
    saveChunks: async (cs) => cs.forEach((c) => chunks.set(c.id, c)),
    otherVersionIds: async () => [],
    versionIds: async () => [],
    deleteChunks: async () => {},
    deleteVectors: async () => {},
    saveProgress: async (id, u) => {
      const j = jobs.get(id)!;
      Object.assign(j, Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined)));
    },
  };
  const store: JobStore = {
    forget: async (f) => (f === "all" ? jobs.clear() : void jobs.delete(f)),
    planRows: async () =>
      docs.map((d): PlanRow => {
        const j = jobs.get(d.objectId);
        return { objectId: d.objectId, file: d.file, jobFile: j?.file ?? null, status: j?.status ?? null, attempts: j?.attempts ?? 0, nextPage: j?.nextPage ?? 1, updatedAt: null };
      }),
    giveUp: async (a) => void Object.assign(jobs.get(a.objectId)!, { status: "failed", error: a.error }),
    start: async ({ msg, resetAttempts, countAttempt }) => {
      const old = jobs.get(msg.objectId);
      const fresh = resetAttempts || !old;
      jobs.set(msg.objectId, {
        file: msg.file, status: "pending", nextPage: msg.fromPage, error: null,
        attempts: fresh ? 0 : old.attempts + (countAttempt ? 1 : 0),
        chunks: fresh ? 0 : old.chunks, bodySize: fresh ? null : old.bodySize, lastHeading: fresh ? null : old.lastHeading,
      });
    },
    pause: async (id, _f, from) => void Object.assign(jobs.get(id)!, { status: "paused", nextPage: from }),
    fail: async (id, _f, error) => {
      const j = jobs.get(id)!;
      Object.assign(j, { status: "failed", error, attempts: j.attempts + 1 });
    },
    titles: async () => new Map(docs.map((d) => [d.objectId, d.title])),
  };
  return { deps, store, jobs, chunks, log, failEmbedding: (e: Error | null) => (embedFails = e) };
}

const doc = (n: number): IndexDoc => ({
  objectId: `entry::${n}::english`, title: `Doc ${n}`, category: "faction-packs", file: `v${n}.pdf`,
  r2Key: "k", url: "u", sha256: "", removedAt: null,
});
const index = { pagesPerJob: 2, embedBatch: 50, samplePages: 12 };

describe("runIndexing", () => {
  it("indexes every document that needs it", async () => {
    const w = world([doc(1), doc(2)], { "entry::1::english": await rulesPdf(3), "entry::2::english": await rulesPdf(1) });
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, index });
    expect(r.done).toEqual(["Doc 1", "Doc 2"]);
    expect(r.chunks).toBe(4);
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "done", chunks: 3 });
    // A second run has nothing to do.
    expect((await runIndexing(w.deps, w.store, { chunkBudget: 100, index })).chunks).toBe(0);
  });

  it("pauses on its budget and resumes there next run without counting an attempt", async () => {
    const w = world([doc(1), doc(2)], { "entry::1::english": await rulesPdf(5), "entry::2::english": await rulesPdf(1) });
    const first = await runIndexing(w.deps, w.store, { chunkBudget: 2, index });
    expect(first).toMatchObject({ chunks: 2, paused: ["Doc 1"], stoppedOnBudget: true, done: [] });
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "paused", nextPage: 3, attempts: 0 });
    expect(w.jobs.has("entry::2::english")).toBe(false); // not started, so untouched

    const second = await runIndexing(w.deps, w.store, { chunkBudget: 100, index });
    expect(second.done).toEqual(["Doc 1", "Doc 2"]); // the half-done document goes first
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "done", chunks: 5, attempts: 0 });
  });

  it("pauses when Workers AI's daily allowance runs out", async () => {
    const w = world([doc(1)], { "entry::1::english": await rulesPdf(1) });
    w.failEmbedding(new BudgetError("Workers AI daily allowance used up"));
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, index });
    expect(r).toMatchObject({ paused: ["Doc 1"], stoppedOnBudget: true, failed: [] });
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "paused", nextPage: 1 });
  });

  it("records a failure, carries on with the next document, and retries next run", async () => {
    const w = world([doc(1), doc(2)], { "entry::2::english": await rulesPdf(1) });
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, index });
    expect(r.failed).toEqual([{ title: "Doc 1", error: "PDF download returned HTTP 404" }]);
    expect(r.done).toEqual(["Doc 2"]);
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "failed", attempts: 1 });
    expect(summary(r, 7)).toContain("- Doc 1: PDF download returned HTTP 404");
  });

  it("rebuilds everything when forced", async () => {
    const w = world([doc(1)], { "entry::1::english": await rulesPdf(1) });
    await runIndexing(w.deps, w.store, { chunkBudget: 100, index });
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, index, force: "all" });
    expect(r.done).toEqual(["Doc 1"]);
  });
});
