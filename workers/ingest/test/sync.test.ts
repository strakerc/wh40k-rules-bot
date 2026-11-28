import { describe, expect, it } from "vitest";
import type { StoredDocument } from "../src/diff";
import { parseFeed, type DownloadEntry } from "../src/feed";
import { runSync, type SyncDeps } from "../src/sync";
import { feedFixture } from "./fixtures";

function fakeDeps(feed: DownloadEntry[], docs: StoredDocument[], opts: { failPdf?: Set<string>; failRemove?: boolean } = {}) {
  const saved: string[] = [];
  const removed: string[] = [];
  const restored: string[] = [];
  const deps: SyncDeps = {
    fetchFeed: async () => feed,
    loadDocuments: async () => docs,
    preparePdf: async (e) => {
      if (opts.failPdf?.has(e.objectId)) throw new Error("PDF download returned HTTP 403");
      return { r2Key: `pdfs/${e.file}`, sha256: "abc" };
    },
    saveDocument: async (e) => void saved.push(e.objectId),
    markRemoved: async (id) => {
      if (opts.failRemove) throw new Error("D1 unavailable");
      removed.push(id);
    },
    markRestored: async (id) => void restored.push(id),
  };
  return { deps, saved, removed, restored };
}

const feed = parseFeed(feedFixture);
const doc = (i: number, over: Partial<StoredDocument> = {}): StoredDocument => ({
  objectId: feed[i]!.objectId, title: feed[i]!.title, file: feed[i]!.file, lastUpdated: null, removedAt: null, ...over,
});
const gone: StoredDocument = { objectId: "gone", title: "Balance Dataslate", file: "bd.pdf", lastUpdated: null, removedAt: null };
const many = { maxDownloads: 100 };

describe("runSync", () => {
  it("stores every document on the first run", async () => {
    const { deps, saved } = fakeDeps(feed, []);
    const report = await runSync(deps, many);
    expect(report.added).toHaveLength(3);
    expect(saved).toHaveLength(3);
    expect(report.deferred).toBe(0);
  });

  it("caps downloads per run, updates first, and defers the rest", async () => {
    const { deps, saved } = fakeDeps(feed, [doc(2, { file: "old.pdf" })]);
    const report = await runSync(deps, { maxDownloads: 1 });
    expect(saved).toEqual([feed[2]!.objectId]);
    expect(report.changed).toHaveLength(1);
    expect(report.deferred).toBe(2);
  });

  it("does not save a document whose PDF failed, so it is retried next run", async () => {
    const { deps, saved } = fakeDeps(feed, [], { failPdf: new Set([feed[1]!.objectId]) });
    const report = await runSync(deps, many);
    expect(saved).not.toContain(feed[1]!.objectId);
    expect(report.errors).toEqual([
      { objectId: feed[1]!.objectId, title: "Faction Pack: Death Guard", error: "PDF download returned HTTP 403" },
    ]);
  });

  it("refuses an empty feed rather than marking every rule removed", async () => {
    const { deps, removed } = fakeDeps([], [gone]);
    await expect(runSync(deps, many)).rejects.toThrow(/empty/);
    expect(removed).toHaveLength(0);
  });

  it("reports updates and removals", async () => {
    const { deps, removed } = fakeDeps(feed, [doc(0, { file: "old.pdf" }), doc(1), doc(2), gone]);
    const report = await runSync(deps, many);
    expect(report.changed.map((c) => c.previousFile)).toEqual(["old.pdf"]);
    expect(removed).toEqual(["gone"]);
  });

  it("keeps going when marking a removal fails", async () => {
    const { deps, saved } = fakeDeps(feed, [doc(0, { file: "old.pdf" }), doc(1), doc(2), gone], { failRemove: true });
    const report = await runSync(deps, many);
    expect(saved).toEqual([feed[0]!.objectId]);
    expect(report.changed).toHaveLength(1);
    expect(report.errors).toEqual([{ objectId: "gone", title: "Balance Dataslate", error: "D1 unavailable" }]);
  });

  it("restores a document that came back without downloading it again", async () => {
    const { deps, saved, restored } = fakeDeps(feed, [doc(0, { removedAt: "2026-01-01" }), doc(1), doc(2)]);
    const report = await runSync(deps, many);
    expect(saved).toHaveLength(0);
    expect(restored).toEqual([feed[0]!.objectId]);
    expect(report.changed).toHaveLength(0);
  });
});
