import { describe, expect, it } from "vitest";
import type { Chunk } from "../src/chunk";
import { openPdf } from "../src/extract";
import { shortHash } from "../src/chunk";
import { indexRange, planIndexing, type IndexDeps, type IndexDoc, type IndexMessage, type JobState } from "../src/indexer";
import { makePdf } from "./pdf-fixture";

const DOC = "entry::de690183-9bf2-4456-9d53-3ebfef1c719d::english";
const UUID = "de690183-9bf2-4456-9d53-3ebfef1c719d";
const idFor = (file: string, page: number, n = 0) => `${UUID}:${shortHash(file)}:${page}:${n}`;

async function rulesPdf(pages: number) {
  return makePdf(
    Array.from({ length: pages }, (_, i) => [
      { text: `RULE ${i + 1}`, size: 16 },
      { text: `Body text for rule ${i + 1}, long enough to be kept as a chunk of rules text.`, size: 9 },
    ]),
  );
}

function fakeEnv(doc0: IndexDoc, pdf: Uint8Array, opts: { existing?: Chunk[]; job?: JobState | null } = {}) {
  let doc = doc0;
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
    otherVersionIds: async (id, keep) => [...chunks.values()].filter((c) => c.docId === id && c.docVersion !== keep).map((c) => c.id),
    versionIds: async (id, file) => [...chunks.values()].filter((c) => c.docId === id && c.docVersion === file).map((c) => c.id),
    deleteChunks: async (ids) => ids.forEach((i) => chunks.delete(i)),
    deleteVectors: async (ids) => ids.forEach((i) => vectors.delete(i)),
    saveProgress: async (_id, u) => {
      job = { file: u.file ?? job?.file ?? "", status: u.status ?? "pending", nextPage: u.nextPage ?? job?.nextPage ?? 1,
        bodySize: u.bodySize ?? job?.bodySize ?? null, lastHeading: u.lastHeading ?? null, chunks: u.chunks ?? job?.chunks ?? 0 };
    },
    enqueue: async (m) => void queue.push(m),
  };
  return { deps, chunks, vectors, queue, embedded, job: () => job, setDoc: (d: IndexDoc) => (doc = d) };
}

const doc: IndexDoc = { objectId: DOC, title: "Faction Pack: Death Guard", category: "faction-packs", file: "v2.pdf", r2Key: "k", url: "https://a/v2.pdf", sha256: "h", removedAt: null };

describe("indexRange", () => {
  it("keeps the chunks of the ranges before when the kept pages start later in the PDF", async () => {
    const env = fakeEnv(doc, await rulesPdf(5));
    const open = env.deps.openPdf;
    env.deps.openPdf = async (d) => {
      const pdf = await open(d);
      return { numPages: pdf.numPages, close: () => pdf.close(), page: async (n) => ({ ...(await pdf.page(n)), page: n + 2 }) };
    };
    const opts = { pagesPerJob: 2, embedBatch: 50, samplePages: 12 };
    await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 }, opts);
    while (env.queue.length) await indexRange(env.deps, env.queue.shift()!, opts);
    expect([...env.chunks.values()].map((c) => c.page)).toEqual([3, 4, 5, 6, 7]);
  });

  it("removes the last chunks of an earlier, finer cut of the same version", async () => {
    const env = fakeEnv(doc, await rulesPdf(3));
    await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 });
    const ids = [...env.chunks.keys()];
    const first = env.chunks.get(ids[0]!)!;
    const old = `${DOC}:v2.pdf:1:99`;
    env.chunks.set(old, { ...first, id: old });
    await env.deps.saveProgress(DOC, { status: "pending", nextPage: 1 }); // as FORCE does
    await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 });
    expect([...env.chunks.keys()]).toEqual(ids);
  });

  it("indexes a short document in one job, with headings and vectors", async () => {
    const env = fakeEnv(doc, await rulesPdf(3));
    expect(await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 })).toBe("done");
    expect([...env.chunks.values()].map((c) => [c.page, c.heading])).toEqual([[1, "Rule 1"], [2, "Rule 2"], [3, "Rule 3"]]);
    expect(env.vectors.get(idFor("v2.pdf", 2))).toEqual({ doc_id: DOC, page: 2 });
    expect(env.embedded[0]).toMatch(/^Faction Pack: Death Guard\nRule 1\n/);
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
    const old: Chunk[] = [1, 2, 3, 4].map((p) => ({ id: idFor("v1.pdf", p), docId: DOC, page: p, heading: "Old", text: "old", docVersion: "v1.pdf" }));
    const env = fakeEnv(doc, await rulesPdf(4), { existing: old });
    const opts = { pagesPerJob: 2, embedBatch: 50, samplePages: 12 };
    await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 }, opts);
    // Half-way through, the old version is still there for the bot to fall back on.
    expect(env.vectors.has(idFor("v1.pdf", 3))).toBe(true);
    await indexRange(env.deps, env.queue.shift()!, opts);
    expect([...env.chunks.keys()].sort()).toEqual([1, 2, 3, 4].map((p) => idFor("v2.pdf", p)).sort());
    expect([...env.vectors.keys()].sort()).toEqual([1, 2, 3, 4].map((p) => idFor("v2.pdf", p)).sort());
  });

  it("undoes its writes when the document changes while the job runs", async () => {
    const env = fakeEnv(doc, await rulesPdf(2));
    const realSave = env.deps.saveChunks;
    env.deps.saveChunks = async (cs) => {
      await realSave(cs);
      env.setDoc({ ...doc, file: "v3.pdf" }); // a new version lands mid-job
    };
    expect(await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 })).toBe("stale");
    expect(env.chunks.size).toBe(0);
    expect(env.vectors.size).toBe(0);
  });

  it("drops jobs for removed documents", async () => {
    const env = fakeEnv({ ...doc, removedAt: "2026-11-27" }, await rulesPdf(1));
    expect(await indexRange(env.deps, { objectId: DOC, file: "v2.pdf", fromPage: 1 })).toBe("stale");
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
  const base = { objectId: "a", file: "f2", jobFile: "f2", status: "done", attempts: 0, nextPage: 1, updatedAt: "2026-01-01T00:00:00Z" };
  const summary = (plan: ReturnType<typeof planIndexing>) =>
    plan.map((p) => (p.kind === "queue" ? [p.msg.objectId, p.msg.fromPage, p.resetAttempts, p.countAttempt] : [p.objectId, "give-up"]));

  it("queues never-indexed and newly updated documents from page 1", () => {
    const plan = planIndexing([{ ...base, status: null, jobFile: null }, { ...base, objectId: "b", jobFile: "f1", nextPage: 40 }]);
    expect(summary(plan)).toEqual([["a", 1, true, false], ["b", 1, true, false]]);
  });

  it("resumes paused documents for free and counts an attempt for ones a run died on", () => {
    const plan = planIndexing([
      { ...base, status: "paused", nextPage: 21 },
      { ...base, objectId: "b", status: "pending", attempts: 1, nextPage: 41 },
      { ...base, objectId: "c", status: "failed", attempts: 1, nextPage: 61 },
      { ...base, objectId: "d", status: "failed", attempts: 3 },
    ]);
    expect(summary(plan)).toEqual([["a", 21, false, false], ["b", 41, false, true], ["c", 61, false, false]]);
  });

  it("gives up on a document that keeps killing the run", () => {
    expect(summary(planIndexing([{ ...base, status: "pending", attempts: 2, nextPage: 5 }]))).toEqual([["a", "give-up"]]);
  });

  it("finishes half-done documents before starting new ones", () => {
    const plan = planIndexing([{ ...base, objectId: "new", status: null, jobFile: null }, { ...base, objectId: "half", status: "paused", nextPage: 30 }]);
    expect(summary(plan).map((r) => r[0])).toEqual(["half", "new"]);
  });

  it("leaves a pending document alone while another run may still be on it", () => {
    const now = Date.parse("2026-01-01T00:30:00Z");
    expect(planIndexing([{ ...base, status: "pending", nextPage: 5 }], now)).toEqual([]);
    expect(summary(planIndexing([{ ...base, status: "pending", nextPage: 5 }], now + 60 * 60_000))).toEqual([["a", 5, false, true]]);
  });

  it("keeps the given order among new documents (core rules are listed first)", () => {
    const plan = planIndexing(["core", "b", "a"].map((objectId) => ({ ...base, objectId, status: null, jobFile: null })));
    expect(summary(plan).map((r) => r[0])).toEqual(["core", "b", "a"]);
  });

  it("leaves done and skipped documents alone", () => {
    expect(planIndexing([base, { ...base, status: "skipped" }])).toEqual([]);
  });
});
