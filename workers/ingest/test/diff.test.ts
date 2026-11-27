import { describe, expect, it } from "vitest";
import { diffFeed, type StoredDocument } from "../src/diff";
import { parseFeed } from "../src/feed";
import { feedFixture } from "./fixtures";

const feed = parseFeed(feedFixture);
const stored = (i: number, over: Partial<StoredDocument> = {}): StoredDocument => ({
  objectId: feed[i]!.objectId,
  title: feed[i]!.title,
  file: feed[i]!.file,
  lastUpdated: feed[i]!.lastUpdated,
  removedAt: null,
  ...over,
});

describe("diffFeed", () => {
  it("treats everything as new on the first run", () => {
    const d = diffFeed(feed, []);
    expect(d.added).toHaveLength(3);
    expect(d.changed).toHaveLength(0);
    expect(d.removed).toHaveLength(0);
  });

  it("reports nothing when filenames match", () => {
    const d = diffFeed(feed, [stored(0), stored(1), stored(2)]);
    expect(d).toEqual({ added: [], changed: [], restored: [], removed: [], unchanged: 3 });
  });

  it("flags a new filename as a change", () => {
    const d = diffFeed(feed, [stored(0), stored(1, { file: "old_death_guard.pdf" }), stored(2)]);
    expect(d.changed).toHaveLength(1);
    expect(d.changed[0]!.previous.file).toBe("old_death_guard.pdf");
  });

  it("ignores a date bump when the file is the same", () => {
    const d = diffFeed(feed, [stored(0, { lastUpdated: "2020-01-01" }), stored(1), stored(2)]);
    expect(d.changed).toHaveLength(0);
  });

  it("flags documents that left the feed, once", () => {
    const gone: StoredDocument = { objectId: "gone", title: "Old Dataslate", file: "x.pdf", lastUpdated: null, removedAt: null };
    const already: StoredDocument = { ...gone, objectId: "gone2", removedAt: "2026-01-01" };
    const d = diffFeed(feed, [stored(0), stored(1), stored(2), gone, already]);
    expect(d.removed.map((r) => r.objectId)).toEqual(["gone"]);
  });

  it("treats a removed document that comes back with the same file as restored, not changed", () => {
    const d = diffFeed(feed, [stored(0, { removedAt: "2026-01-01" }), stored(1), stored(2)]);
    expect(d.changed).toHaveLength(0);
    expect(d.restored.map((e) => e.objectId)).toEqual([feed[0]!.objectId]);
  });

  it("treats a removed document that comes back with a new file as changed", () => {
    const d = diffFeed(feed, [stored(0, { removedAt: "2026-01-01", file: "old.pdf" }), stored(1), stored(2)]);
    expect(d.changed).toHaveLength(1);
    expect(d.restored).toHaveLength(0);
  });
});
