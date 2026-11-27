import { describe, expect, it } from "vitest";
import type { Chunk } from "../src/chunk";
import { openPdf } from "../src/extract";
import { indexRange, planIndexing, type IndexDeps, type IndexDoc, type IndexMessage, type JobState } from "../src/indexer";
import { makePdf } from "./pdf-fixture";

const DOC = "entry::de690183-9bf2-4456-9d53-3ebfef1c719d::english";

async function rulesPdf(pages: number) {
  return makePdf(
    Array.from({ length: pages }, (_, i) => [
      { text: `RULE ${i + 1}`, size: 16 },
      { text: `Body text for rule ${i + 1}, long enough to be kept as a chunk of rules text.`, size: 9 },
    ]),
  );
}

function fakeEnv(doc: IndexDoc, pdf: Uint8Array, opts: { existing?: Chunk[]; job?: JobState | null } = {}) {
  const chunks = new Map<string, Chunk>((opts.existing ?? []).map((c) => [c.id, c]));
  const vectors = new Map<string, { doc_id: string; page: number }>((opts.existing ?? []).map((c) => [c.id, { doc_id: c.docId, page: c.page }]));
  let job: JobState | null = opts.job ?? null;
  const queue: IndexMessage[] = [];
  const embedded: string[] = [];
  const deps: IndexDeps = {
    getDocument: async (id) => (id === doc.objectId ? doc : null),
    getJob: async () => job,
    openPdf: async () => openPdf(pdf.slice()),
    embed: async (texts) => {
      embedded.push(...texts);
      return texts.map(() => [0.1, 0.2]);
    },
    upsertVectors: async (vs) => vs.forEach((v) => vectors.set(v.id, v.metadata)),
    saveChunks: async (cs) => cs.forEach((c) => chunks.set(c.id, c)),
    deleteOtherVersions: async (id, keep) => {
      const gone = [...chunks.values()].filter((c) => c.docId === id && c.docVersion !== keep).map((c) => c.id);
      gone.forEach((g) => chunks.delete(g));
      return gone;
    },
    deleteVectors: async (ids) => ids.forEach((i) => vectors.delete(i)),
    saveProgress: async (_id, u) => {
      job = { file: u.file ?? job?.file ?? "", status: u.status ?? "pending", nextPage: u.nextPage ?? job?.nextPage ?? 1,
        bodySize: u.bodySize ?? job?.bodySize ?? null, lastHeading: u.lastHeading ?? null, chunks: u.chunks ?? job?.chunks ?? 0 };
    },
    enqueue: async (m) => void queue.push(m),
  };
  return { deps, chunks, vectors, queue, embedded, job: () => job };
}

const doc: IndexDoc = { objectId: DOC, title: "Faction Pack: Death Guard", category: "faction-packs", file: "v2.pdf", r2Key: "k", removedAt: null };

describe("indexRange", () => {
  it("indexes a short document in one job, with headings and vectors", async () => {
    const env = fakeEnv(doc, await rulesPdf(3));
    expect(await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 })).toBe("done");
    expect([...env.chunks.values()].map((c) => [c.page, c.heading])).toEqual([[1, "RULE 1"], [2, "RULE 2"], [3, "RULE 3"]]);
    expect(env.vectors.get(`${DOC}:2:0`)).toEqual({ doc_id: DOC, page: 2 });
    expect(env.embedded[0]).toMatch(/^Faction Pack: Death Guard\nRULE 1\n/);
    expect(env.job()).toMatchObject({ status: "done", chunks: 3 });
  });

  it("splits a long document into ranges and continues via the queue", async () => {
    const env = fakeEnv(doc, await rulesPdf(5));
    const opts = { pagesPerJob: 2, embedBatch: 50, samplePages: 12 };
    expect(await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 }, opts)).toBe("continued");
    expect(env.queue).toEqual([{ objectId: DOC, file: "v2.pdf", fromPage: 3 }]);
    expect(await indexRange(env.deps, env.queue.shift()!, opts)).toBe("continued");
    expect(await indexRange(env.deps, env.queue.shift()!, opts)).toBe("done");
    expect(env.chunks.size).toBe(5);
    expect(env.job()).toMatchObject({ status: "done", chunks: 5 });
  });

  it("replaces the old version's chunks and vectors only when the new one is complete", async () => {
    const old: Chunk[] = [1, 2, 3, 4].map((p) => ({ id: `${DOC}:${p}:0`, docId: DOC, page: p, heading: "Old", text: "old", docVersion: "v1.pdf" }));
    const env = fakeEnv(doc, await rulesPdf(2), { existing: old });
    await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 });
    expect([...env.chunks.keys()].sort()).toEqual([`${DOC}:1:0`, `${DOC}:2:0`]);
    expect([...env.chunks.values()].every((c) => c.docVersion === "v2.pdf")).toBe(true);
    expect(env.vectors.has(`${DOC}:3:0`)).toBe(false);
    expect(env.vectors.has(`${DOC}:4:0`)).toBe(false);
  });

  it("drops a job for a version that is no longer current", async () => {
    const env = fakeEnv(doc, await rulesPdf(1));
    expect(await indexRange(env.deps, { objectId: DOC, file: "v1.pdf", fromPage: 1 })).toBe("stale");
    expect(env.chunks.size).toBe(0);
  });

  it("ignores a duplicate message for a range already indexed", async () => {
    const env = fakeEnv(doc, await rulesPdf(1), { job: { file: "v2.pdf", status: "done", nextPage: 2, bodySize: 9, lastHeading: null, chunks: 1 } });
    expect(await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 })).toBe("stale");
  });

  it("skips terrain footprints", async () => {
    const env = fakeEnv({ ...doc, category: "terrain-area-footprints" }, await rulesPdf(1));
    expect(await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 })).toBe("skipped");
    expect(env.job()).toMatchObject({ status: "skipped" });
  });
});

describe("planIndexing", () => {
  const base = { objectId: "a", file: "f2", jobFile: "f2", status: "done", attempts: 0, nextPage: 1, updatedAt: "2026-11-27T00:00:00Z" };
  const now = Date.parse("2026-11-27T12:00:00Z");

  it("queues never-indexed and newly updated documents from page 1", () => {
    const plan = planIndexing([{ ...base, status: null, jobFile: null }, { ...base, objectId: "b", jobFile: "f1" }], now, 10);
    expect(plan).toEqual([
      { msg: { objectId: "a", file: "f2", fromPage: 1 }, resetAttempts: true },
      { msg: { objectId: "b", file: "f2", fromPage: 1 }, resetAttempts: true },
    ]);
  });

  it("retries failures with attempts left and resumes stalled jobs where they stopped", () => {
    const plan = planIndexing([
      { ...base, status: "failed", attempts: 1, nextPage: 26 },
      { ...base, objectId: "b", status: "failed", attempts: 3 },
      { ...base, objectId: "c", status: "pending", nextPage: 51 },
      { ...base, objectId: "d", status: "pending", updatedAt: "2026-11-27T11:30:00Z" },
    ], now, 10);
    expect(plan.map((p) => [p.msg.objectId, p.msg.fromPage, p.resetAttempts])).toEqual([["a", 26, false], ["c", 51, false]]);
  });

  it("leaves done and skipped documents alone and respects the limit", () => {
    expect(planIndexing([base, { ...base, status: "skipped" }], now, 10)).toEqual([]);
    expect(planIndexing([{ ...base, status: null }, { ...base, objectId: "b", status: null }], now, 1)).toHaveLength(1);
  });
});
