import { describe, expect, it } from "vitest";
import { bodySize, chunkId, chunkPages, docKey, embeddingText, isHeading, shortHash } from "../src/chunk";
import type { PageText } from "../src/extract";

const body = (text: string) => ({ text, size: 9 });
const big = (text: string) => ({ text, size: 16 });
const DOC = "entry::de690183-9bf2-4456-9d53-3ebfef1c719d::english";

describe("bodySize", () => {
  it("picks the size covering the most text", () => {
    const pages: PageText[] = [{ page: 1, lines: [big("TITLE"), body("a".repeat(200)), body("b".repeat(100))] }];
    expect(bodySize(pages)).toBe(9);
  });
});

describe("isHeading", () => {
  it("accepts big short lines and slightly larger all-caps lines", () => {
    expect(isHeading(big("Deadly Demise"), 9)).toBe(true);
    expect(isHeading({ text: "LONE OPERATIVE", size: 10 }, 9)).toBe(true);
  });
  it("rejects body text, keyword lines at body size, page numbers and long lines", () => {
    expect(isHeading(body("Each time this model is destroyed, roll one D6."), 9)).toBe(false);
    expect(isHeading(body("INFANTRY, CHARACTER, IMPERIUM"), 9)).toBe(false);
    expect(isHeading(big("12"), 9)).toBe(false);
    expect(isHeading(big("x".repeat(100)), 9)).toBe(false);
    expect(isHeading({ text: "NOTE: THIS APPLIES.", size: 10 }, 9)).toBe(false);
  });
});

const UUID = "de690183-9bf2-4456-9d53-3ebfef1c719d";
const FILE = "eng_30-09_wh40k_faction_pack_death_guard-bp5c8lcjq6-i4ew7urwyk.pdf";

describe("chunkId", () => {
  it("uses the feed uuid and a version token, inside Vectorize's 64-byte limit", () => {
    const id = chunkId(DOC, FILE, 120, 15);
    expect(id).toBe(`${UUID}:${shortHash(FILE)}:120:15`);
    expect(new TextEncoder().encode(chunkId(DOC, FILE, 9999, 999)).length).toBeLessThanOrEqual(64);
  });
  it("differs between versions of the same document", () => {
    expect(chunkId(DOC, "v1.pdf", 1, 0)).not.toBe(chunkId(DOC, "v2.pdf", 1, 0));
  });
  it("shortens ids that are not in the feed's usual form", () => {
    expect(docKey("x".repeat(70))).toHaveLength(16);
    expect(docKey("o1")).toBe("o1");
  });
});

describe("chunkPages", () => {
  const pages: PageText[] = [
    {
      page: 4,
      lines: [
        big("Deadly"), big("Demise"),
        body("Each time this model is destroyed, roll one D6 before removing it from play."),
        big("Lone Operative"),
        body("Unless part of an Attached unit, this unit can only be selected as the target of a ranged attack if within 12\"."),
      ],
    },
    { page: 5, lines: [body("...continued text of the Lone Operative rule that runs onto the next page."), body("5")] },
  ];

  it("splits at headings, joins two-line headings, and keeps page numbers", () => {
    const { chunks, lastHeading } = chunkPages(DOC, "v2.pdf", pages, 9, null);
    expect(chunks.map((c) => [c.page, c.heading])).toEqual([
      [4, "Deadly Demise"],
      [4, "Lone Operative"],
      [5, "Lone Operative"],
    ]);
    const v = shortHash("v2.pdf");
    expect(chunks.map((c) => c.id)).toEqual([`${UUID}:${v}:4:0`, `${UUID}:${v}:4:1`, `${UUID}:${v}:5:0`]);
    expect(chunks.every((c) => c.docVersion === "v2.pdf" && c.docId === DOC)).toBe(true);
    expect(lastHeading).toBe("Lone Operative");
  });

  it("carries the heading in from the previous range", () => {
    const { chunks } = chunkPages(DOC, "v2.pdf", [pages[1]!], 9, "Lone Operative");
    expect(chunks[0]!.heading).toBe("Lone Operative");
  });

  it("drops tiny fragments such as page numbers", () => {
    const { chunks } = chunkPages(DOC, "v", [{ page: 1, lines: [body("7")] }], 9, null);
    expect(chunks).toEqual([]);
  });

  it("keeps a one-line rule under its heading", () => {
    const { chunks } = chunkPages(DOC, "v", [{ page: 1, lines: [big("Fire Overwatch"), body("Shoot at an enemy unit.")] }], 9, null);
    expect(chunks.map((c) => [c.heading, c.text])).toEqual([["Fire Overwatch", "Shoot at an enemy unit."]]);
  });

  it("splits long sections at line breaks under the size limit", () => {
    const lines = Array.from({ length: 30 }, (_, i) => body(`Line ${i} ` + "x".repeat(90)));
    const { chunks } = chunkPages(DOC, "v", [{ page: 1, lines: [big("Big Rule"), ...lines] }], 9, null, { maxChars: 500, minChars: 10 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(500);
      expect(c.heading).toBe("Big Rule");
    }
  });

  it("gives a heading at the foot of a page to the next page", () => {
    const { chunks } = chunkPages(DOC, "v", [
      { page: 1, lines: [body("Some introductory text that is long enough to keep."), big("Stratagems")] },
      { page: 2, lines: [body("Command Re-roll: re-roll one Hit roll, Wound roll or Damage roll.")] },
    ], 9, null);
    expect(chunks.map((c) => [c.page, c.heading])).toEqual([[1, null], [2, "Stratagems"]]);
  });
});

describe("embeddingText", () => {
  it("prefixes the document and heading", () => {
    expect(embeddingText("Core Rules", { id: "x", docId: "d", page: 1, heading: "Shooting", text: "Select targets.", docVersion: "v" }))
      .toBe("Core Rules\nShooting\nSelect targets.");
  });
});
