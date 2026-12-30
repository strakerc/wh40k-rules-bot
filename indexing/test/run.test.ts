import { describe, expect, it } from "vitest";
import type { Chunk } from "../../workers/ingest/src/chunk";
import { openPdf } from "../../workers/ingest/src/extract";
import type { IndexDeps, IndexDoc, JobState, PlanRow } from "../../workers/ingest/src/indexer";
import { makePdf } from "../../workers/ingest/test/pdf-fixture";
import { BudgetError } from "../cloudflare";
import type { JobStore } from "../deps";
import { restLedger, type DailyCap } from "../embeddingBudget";
import { runIndexing, summary } from "../run";
import { sqliteCf } from "./sqlite";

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
  let embedded = 0;
  const ledgerDb = sqliteCf();
  const ledger = restLedger(ledgerDb);
  const clock = { now: new Date("2026-11-30T04:20:00Z") };
  const cap = (n = 10_000): DailyCap => ({ ledger, cap: n, now: () => clock.now });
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
      embedded += texts.length;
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
  return {
    deps, store, jobs, chunks, log, ledger, ledgerDb, clock, cap,
    embedded: () => embedded,
    failEmbedding: (e: Error | null) => (embedFails = e),
  };
}

const doc = (n: number): IndexDoc => ({
  objectId: `entry::${n}::english`, title: `Doc ${n}`, category: "faction-packs", file: `v${n}.pdf`,
  r2Key: "k", url: "u", sha256: "", removedAt: null,
});
const index = { pagesPerJob: 2, embedBatch: 50, samplePages: 12 };

describe("runIndexing", () => {
  it("indexes every document that needs it", async () => {
    const w = world([doc(1), doc(2)], { "entry::1::english": await rulesPdf(3), "entry::2::english": await rulesPdf(1) });
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index });
    expect(r.done).toEqual(["Doc 1", "Doc 2"]);
    expect(r.chunks).toBe(4);
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "done", chunks: 3 });
    // A second run has nothing to do.
    expect((await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index })).chunks).toBe(0);
  });

  it("works on the document named first before any other", async () => {
    const w = world([doc(1), doc(2)], { "entry::1::english": await rulesPdf(1), "entry::2::english": await rulesPdf(1) });
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 1, dailyCap: w.cap(), index, first: "entry::2::english" });
    expect(r.done).toEqual(["Doc 2"]);
  });

  it("pauses on its budget and resumes there next run without counting an attempt", async () => {
    const w = world([doc(1), doc(2)], { "entry::1::english": await rulesPdf(5), "entry::2::english": await rulesPdf(1) });
    const first = await runIndexing(w.deps, w.store, { chunkBudget: 2, dailyCap: w.cap(), index });
    expect(first).toMatchObject({ chunks: 2, paused: ["Doc 1"], stoppedOnBudget: true, done: [] });
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "paused", nextPage: 3, attempts: 0 });
    expect(w.jobs.has("entry::2::english")).toBe(false); // not started, so untouched

    const second = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index });
    expect(second.done).toEqual(["Doc 1", "Doc 2"]); // the half-done document goes first
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "done", chunks: 5, attempts: 0 });
  });

  it("pauses when Workers AI's daily allowance runs out", async () => {
    const w = world([doc(1)], { "entry::1::english": await rulesPdf(1) });
    w.failEmbedding(new BudgetError("Workers AI daily allowance used up"));
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index });
    expect(r).toMatchObject({ paused: ["Doc 1"], stoppedOnBudget: true, failed: [] });
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "paused", nextPage: 1 });
  });

  it("records a failure, carries on with the next document, and retries next run", async () => {
    const w = world([doc(1), doc(2)], { "entry::2::english": await rulesPdf(1) });
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index });
    expect(r.failed).toEqual([{ title: "Doc 1", error: "PDF download returned HTTP 404" }]);
    expect(r.done).toEqual(["Doc 2"]);
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "failed", attempts: 1 });
    expect(summary(r, 7)).toContain("- Doc 1: PDF download returned HTTP 404");
  });

  it("rebuilds everything when forced", async () => {
    const w = world([doc(1)], { "entry::1::english": await rulesPdf(1) });
    await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index });
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index, force: "all" });
    expect(r.done).toEqual(["Doc 1"]);
  });

  it("embeds and reserves nothing when nothing changed since the last run", async () => {
    const w = world([doc(1), doc(2)], { "entry::1::english": await rulesPdf(3), "entry::2::english": await rulesPdf(1) });
    await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index });
    expect(await w.ledger.used("2026-11-30")).toBe(4);
    const embedded = w.embedded();
    const reserves = w.ledgerDb.statements.length;

    const again = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(), index });
    expect(again).toMatchObject({ chunks: 0, done: [], paused: [] });
    expect(w.embedded()).toBe(embedded);
    expect(w.ledgerDb.statements.length).toBe(reserves); // not even a lookup
    expect(await w.ledger.used("2026-11-30")).toBe(4);
  });

  it("stops at the daily cap, leaving the document paused, and resumes after 00:00 UTC", async () => {
    const w = world([doc(1), doc(2)], { "entry::1::english": await rulesPdf(5), "entry::2::english": await rulesPdf(1) });
    const lines: string[] = [];
    const first = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(3), index, log: (l) => lines.push(l) });
    expect(first).toMatchObject({ paused: ["Doc 1"], done: [], stoppedOnBudget: true, dailyCap: { used: 2, cap: 3 } });
    expect(w.embedded()).toBe(2); // the refused batch was never sent
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "paused", nextPage: 3, attempts: 0 });
    expect(w.jobs.has("entry::2::english")).toBe(false);
    expect(lines).toContain("Paused Doc 1 at page 3: Daily embedding cap reached: 2 of 3 used today");
    expect(summary(first, 0)).toContain("- Daily embedding cap reached: 2 of 3 used today");

    // Another job the same day (the Wahapedia workflow, say) shares the cap and embeds nothing.
    const other = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(3), index });
    expect(other).toMatchObject({ chunks: 0, paused: ["Doc 1"], dailyCap: { used: 2, cap: 3 } });
    expect(w.embedded()).toBe(2);

    w.clock.now = new Date("2026-12-01T00:20:00Z");
    const next = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(10), index });
    expect(next.done).toEqual(["Doc 1", "Doc 2"]);
    expect(next.dailyCap).toBeUndefined();
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "done", chunks: 5, attempts: 0 });
    expect(await w.ledger.used("2026-12-01")).toBe(4);
  });

  it("stops before downloading anything when today's cap is already spent", async () => {
    const w = world([doc(1)], { "entry::1::english": await rulesPdf(1) });
    await w.ledger.reserve("2026-11-30", 3, 3, "t");
    const lines: string[] = [];
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(3), index, log: (l) => lines.push(l) });
    expect(r).toMatchObject({ chunks: 0, paused: [], stoppedOnBudget: true, dailyCap: { used: 3, cap: 3 } });
    expect(w.jobs.has("entry::1::english")).toBe(false); // not started, so picked up next run as before
    expect(w.chunks.size).toBe(0);
    expect(lines).toContain("Daily embedding cap reached: 3 of 3 used today");
  });

  it("reserves a range whole, so a refused range saves and embeds nothing", async () => {
    const w = world([doc(1)], { "entry::1::english": await rulesPdf(4) });
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: w.cap(3), index: { ...index, embedBatch: 1 } });
    expect(r).toMatchObject({ chunks: 2, paused: ["Doc 1"] });
    expect(w.chunks.size).toBe(2); // the second range was refused before it was saved
    expect(w.embedded()).toBe(2);
    expect(await w.ledger.used("2026-11-30")).toBe(2);
  });

  it("pauses, rather than fails, when the ledger can't be reached", async () => {
    const w = world([doc(1)], { "entry::1::english": await rulesPdf(1) });
    const broken: DailyCap = {
      cap: 100,
      ledger: { reserve: async () => { throw new Error("D1 query: HTTP 503"); }, used: async () => { throw new Error("D1 query: HTTP 503"); } },
    };
    const r = await runIndexing(w.deps, w.store, { chunkBudget: 100, dailyCap: broken, index });
    expect(r).toMatchObject({ chunks: 0, paused: ["Doc 1"], failed: [], stoppedOnBudget: true });
    expect(w.jobs.get("entry::1::english")).toMatchObject({ status: "paused", attempts: 0 });
    expect(w.embedded()).toBe(0);
  });
});
