import { describe, expect, it } from "vitest";
import type { StoredDocument } from "../src/diff";
import { parseFeed, type DownloadEntry } from "../src/feed";
import { runSync, type SyncDeps } from "../src/sync";
import { formatReport } from "../src/discord";
import { feedFixture } from "./fixtures";

function fakeDeps(feed: DownloadEntry[], docs: StoredDocument[], failFor = new Set<string>()) {
  const saved: string[] = [];
  const removed: string[] = [];
  const deps: SyncDeps = {
    fetchFeed: async () => feed,
    loadDocuments: async () => docs,
    storePdf: async (e) => {
      if (failFor.has(e.objectId)) throw new Error("PDF download returned HTTP 403");
      return { r2Key: `pdfs/${e.file}`, sha256: "abc" };
    },
    saveDocument: async (e) => void saved.push(e.objectId),
    markRemoved: async (id) => void removed.push(id),
  };
  return { deps, saved, removed };
}

const feed = parseFeed(feedFixture);

describe("runSync", () => {
  it("stores every document on the first run", async () => {
    const { deps, saved } = fakeDeps(feed, []);
    const report = await runSync(deps);
    expect(report.added).toHaveLength(3);
    expect(saved).toHaveLength(3);
  });

  it("does not save a document whose PDF failed, so it is retried next run", async () => {
    const { deps, saved } = fakeDeps(feed, [], new Set([feed[1]!.objectId]));
    const report = await runSync(deps);
    expect(saved).not.toContain(feed[1]!.objectId);
    expect(report.errors).toEqual([{ title: "Faction Pack: Death Guard", error: "PDF download returned HTTP 403" }]);
  });

  it("refuses an empty feed rather than marking every rule removed", async () => {
    const { deps, removed } = fakeDeps([], [{ objectId: "a", title: "A", file: "a.pdf", lastUpdated: null, removedAt: null }]);
    await expect(runSync(deps)).rejects.toThrow(/empty/);
    expect(removed).toHaveLength(0);
  });

  it("reports updates and removals", async () => {
    const docs: StoredDocument[] = [
      { objectId: feed[0]!.objectId, title: feed[0]!.title, file: "old.pdf", lastUpdated: null, removedAt: null },
      { objectId: feed[1]!.objectId, title: feed[1]!.title, file: feed[1]!.file, lastUpdated: null, removedAt: null },
      { objectId: feed[2]!.objectId, title: feed[2]!.title, file: feed[2]!.file, lastUpdated: null, removedAt: null },
      { objectId: "gone", title: "Balance Dataslate", file: "bd.pdf", lastUpdated: null, removedAt: null },
    ];
    const { deps, removed } = fakeDeps(feed, docs);
    const report = await runSync(deps);
    expect(report.changed.map((c) => c.previousFile)).toEqual(["old.pdf"]);
    expect(removed).toEqual(["gone"]);
  });
});

describe("formatReport", () => {
  it("returns nothing when nothing changed", () => {
    expect(formatReport({ added: [], changed: [], removed: [], errors: [] })).toEqual([]);
  });

  it("links to the official download", () => {
    const [msg] = formatReport({ added: [], changed: [{ entry: feed[1]!, previousFile: "old.pdf" }], removed: [], errors: [] });
    expect(msg).toContain("**Updated**");
    expect(msg).toContain(`[Faction Pack: Death Guard](${feed[1]!.url}) (updated 2026-09-30)`);
  });

  it("splits long reports under Discord's 2000 character limit", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ ...feed[0]!, title: `Faction Pack number ${i} with a long name` }));
    const msgs = formatReport({ added: many, changed: [], removed: [], errors: [] });
    expect(msgs.length).toBeGreaterThan(1);
    for (const m of msgs) expect(m.length).toBeLessThanOrEqual(2000);
  });
});
