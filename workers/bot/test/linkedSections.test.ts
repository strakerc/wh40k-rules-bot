// "How many enhancements can I take?" embeds close to section 25.04's enhancement rules, not the 25.03 battle size table
// that holds the limit. A section 25 rule that points at another section brings that section in.
import { describe, expect, it } from "vitest";
import { linkedSectionIds, MAX_LINKED_CHUNKS, retrieve, sectionRefs } from "../src/retrieve";
import { APP_ONLY_CORE_RULES_DOC } from "../src/store";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

const DOC = APP_ONLY_CORE_RULES_DOC;
const app = (n: number, heading: string, text: string) =>
  chunk(`${DOC}:v1:1:${n}`, {
    doc_id: DOC, page: 1, heading, text, doc_version: "v1", current_file: "v1", category: "wahapedia",
    title: "Wahapedia: Core Rules - Muster Armies (app-only sections)", url: "https://wahapedia.ru/wh40k11ed/the-rules/core-rules/",
  });

const battleSize = app(3, "25.03 Select Battle Size", "INCURSION: Points Total 1000, Enhancement Limit 2\nSTRIKE FORCE: Points Total 2000, Enhancement Limit 4");
const fill = app(4, "25.04 Fill Your Army Roster", "You cannot exceed any of the values presented in the Select Battle Size table (25.03).");
const faq = app(5, "25.04 Fill Your Army Roster: FAQ", "Q: Are Upgrades enhancements?\nA: Yes.");
const attach = app(8, "25.04 Fill Your Army Roster: Attach Leaders and Support Units", "following the rules for Forming Attached Units (19.01).");
const enhancements = app(9, "25.04 Fill Your Army Roster: Select Enhancements", "Give each enhancement to a different unit.");
const forming = chunk("core:v:70:2", { heading: "19.01 Forming Attached Units", text: "Attached units are formed…" });
const formingMore = chunk("core:v:70:3", { heading: "19.01 Forming Attached Units", text: "…carried on." });
const coherency = chunk("core:v:12:4", { heading: "03.01 Ending a Move", text: "it is in coherency (03.03)." });
const coherencyRule = chunk("core:v:12:6", { heading: "03.03 Coherency", text: "Within 2\"." });

const all = [battleSize, fill, faq, attach, enhancements, forming, formingMore, coherency, coherencyRule];
const headings = all.map((c) => ({ id: c.id, heading: c.heading!, doc_id: c.doc_id }));

describe("sectionRefs", () => {
  it("reads section numbers in brackets, several to a bracket, and after see", () => {
    expect(sectionRefs("the Select Battle Size table (25.03).")).toEqual(["25.03"]);
    expect(sectionRefs("(see 25.03 and 25.04), as 19.01 says; see 24.02")).toEqual(["25.03", "25.04", "24.02"]);
    expect(sectionRefs("2,000 points, 25.03 alone")).toEqual([]);
    expect(sectionRefs("(see 25.02–25.04)")).toEqual(["25.02", "25.03", "25.04"]);
    expect(sectionRefs("(19.01-20.02)")).toEqual(["19.01", "20.02"]); // across chapters: just the two ends
    expect(sectionRefs("Updated (15.06.2025), costs (12.505); see 25.03.")).toEqual(["25.03"]);
    expect(sectionRefs("(12.50 inches) or (updated 15.06)")).toEqual([]);
    expect(sectionRefs("as described, see section 25.03 and 25.04.")).toEqual(["25.03", "25.04"]);
  });
});

describe("linkedSectionIds", () => {
  it("follows a section 25 rule's reference to the section's own chunk", () => {
    expect(linkedSectionIds(fill, headings, new Set([fill.id]))).toEqual([{ ids: [battleSize.id], parent: false }]);
  });

  it("adds a subsection's section", () => {
    expect(linkedSectionIds(enhancements, headings, new Set([enhancements.id]))).toEqual([{ ids: [fill.id], parent: true }]);
  });

  it("finds a referenced section in the PDF's Core Rules, with the chunk that carries it on, unless kept to section 25", () => {
    expect(linkedSectionIds(attach, headings, new Set([attach.id, fill.id]))).toEqual([{ ids: [forming.id, formingMore.id], parent: false }]);
    expect(linkedSectionIds(attach, headings, new Set([attach.id, fill.id]), true)).toEqual([]);
  });

  it("skips what the sources have already and the PDF's own references", () => {
    expect(linkedSectionIds(fill, headings, new Set([fill.id, battleSize.id]))).toEqual([]);
    expect(linkedSectionIds(coherency, headings, new Set([coherency.id]))).toEqual([]);
  });

  it("adds the rest of a section the search found part of", () => {
    expect(linkedSectionIds(fill, headings, new Set([fill.id, attach.id, formingMore.id]))).toEqual([{ ids: [battleSize.id], parent: false }]);
    const two = app(1, "25.03 Select Battle Size", "head"), rest = app(2, "25.03 Select Battle Size", "rows");
    const hs = [two, rest].map((c) => ({ id: c.id, heading: c.heading!, doc_id: c.doc_id }));
    expect(linkedSectionIds(rest, hs, new Set([rest.id]))).toEqual([{ ids: [two.id], parent: false }]); // whole, not a parent
  });

  it("doesn't link a section longer than it reads, rather than link it without its end", () => {
    const long = [1, 2, 3, 4].map((n) => app(10 + n, "25.06 Long Table", `rows ${n}`));
    const from = app(20, "25.07 Next", "See the table (25.06).");
    const hs = [...long, from].map((c) => ({ id: c.id, heading: c.heading!, doc_id: c.doc_id }));
    expect(linkedSectionIds(from, hs, new Set([from.id]))).toEqual([]);
    const sub = app(20, "25.06 Long Table: Notes", "x");
    const hs2 = [...long, sub].map((c) => ({ id: c.id, heading: c.heading!, doc_id: c.doc_id }));
    expect(linkedSectionIds(sub, hs2, new Set([sub.id]))).toEqual([{ ids: long.slice(0, 3).map((c) => c.id), parent: true }]);
  });

  it("names nothing for a reference to a section it doesn't know", () => {
    const odd = app(10, "25.05 Something New", "See the table (26.01).");
    expect(linkedSectionIds(odd, headings, new Set([odd.id]))).toEqual([]);
  });
});

describe("retrieve with section 25", () => {
  function setup(hits: string[]) {
    const store = new MemoryStore();
    const search = new FakeSearch();
    for (const c of all) store.chunks.set(c.id, c);
    search.ruleHits = hits.map((id, i) => ({ id, score: 0.9 - i * 0.01 }));
    return { store, search };
  }

  it("brings in the battle size table when the enhancement rules are found (the question that failed)", async () => {
    const { store, search } = setup([enhancements.id, faq.id, fill.id]);
    const ids = (await retrieve("How many enhancements can I take in a list?", search, store)).sources.map((s) => s.chunkId);
    expect(ids).toContain(battleSize.id);
  });

  it("goes through the subsection's section to reach the table when only the subsection is found", async () => {
    const { store, search } = setup([enhancements.id]);
    const ids = (await retrieve("How many enhancements can I take in a list?", search, store)).sources.map((s) => s.chunkId);
    expect(ids).toEqual([enhancements.id, fill.id, battleSize.id]);
  });

  it("puts links within section 25 first, so references into the PDF can't crowd out the table", async () => {
    const { store, search } = setup([enhancements.id, attach.id, faq.id]);
    const ids = (await retrieve("How many enhancements can I take?", search, store)).sources.map((s) => s.chunkId);
    expect(ids).toEqual(expect.arrayContaining([fill.id, battleSize.id, forming.id, formingMore.id]));
  });

  it("adds whole sections only, and none past the limit", async () => {
    const { store, search } = setup([attach.id, enhancements.id]);
    const more = chunk("core:v:70:4", { heading: "19.01 Forming Attached Units", text: "…and more." });
    store.chunks.set(more.id, more);
    const ids = (await retrieve("Can my leader join?", search, store)).sources.map((s) => s.chunkId);
    // 25.04 and its 25.03 table first; then the three-chunk 19.01 doesn't fit in what's left, so none of it comes.
    expect(ids).toEqual([attach.id, enhancements.id, fill.id, battleSize.id]);
  });

  it("keeps a place for the table a long section points at, and adds the section's rest only if there's room", async () => {
    // Made up: 25.03's table in two chunks, and 25.04 in three, with its reference to the table in the last.
    const rows = [
      app(1, "25.03 Select Battle Size", "INCURSION: …"), app(2, "25.03 Select Battle Size", "STRIKE FORCE: …"),
      app(3, "25.04 Fill Your Army Roster", "You will now select…"), app(4, "25.04 Fill Your Army Roster", "When doing so:"),
      app(5, "25.04 Fill Your Army Roster", "the Select Battle Size table (25.03)."), enhancements,
    ];
    const store = new MemoryStore();
    const search = new FakeSearch();
    for (const c of rows) store.chunks.set(c.id, c);
    search.ruleHits = [{ id: enhancements.id, score: 0.9 }];
    const got = (await retrieve("How many enhancements?", search, store)).sources.map((s) => s.chunkId.split(":").pop());
    // 25.04's first chunk and the whole table are sure of a place; then 25.04's second chunk fits, its third doesn't.
    expect(got).toEqual(["9", "3", "4", "1", "2"]);
  });

  it("adds the rest of a section the search found the middle of", async () => {
    const rows = [
      app(4, "25.04 Fill Your Army Roster", "You will now select…"), app(5, "25.04 Fill Your Army Roster", "When doing so:"),
      app(6, "25.04 Fill Your Army Roster", "the Select Battle Size table (25.03)."), battleSize,
    ];
    const store = new MemoryStore();
    const search = new FakeSearch();
    for (const c of rows) store.chunks.set(c.id, c);
    search.ruleHits = [{ id: rows[1]!.id, score: 0.9 }];
    const got = (await retrieve("How many enhancements?", search, store)).sources.map((s) => s.chunkId.split(":").pop());
    expect(got).toEqual(["5", "4", "6", "3"]);
  });

  it(`adds at most ${MAX_LINKED_CHUNKS} chunks`, async () => {
    const extra = Array.from({ length: 6 }, (_, i) => app(20 + i, `25.${String(i + 5).padStart(2, "0")} Extra ${i}`, `x (25.1${i}).`));
    const targets = Array.from({ length: 6 }, (_, i) => app(30 + i, `25.1${i} Target ${i}`, "t"));
    const { store, search } = setup(extra.map((c) => c.id));
    for (const c of [...extra, ...targets]) store.chunks.set(c.id, c);
    const ids = (await retrieve("anything", search, store)).sources.map((s) => s.chunkId);
    expect(ids.filter((id) => targets.some((t) => t.id === id))).toHaveLength(MAX_LINKED_CHUNKS);
  });

  it("doesn't add section 25 by name: only the PDF's rules are looked up that way", async () => {
    const { store, search } = setup([coherency.id]);
    const ids = (await retrieve("What does Select Battle Size say?", search, store)).sources.map((s) => s.chunkId);
    expect(ids).not.toContain(battleSize.id);
  });

  it("still answers when the heading lookup fails", async () => {
    const { store, search } = setup([fill.id]);
    store.coreRuleHeadings = async () => { throw new Error("D1 down"); };
    expect((await retrieve("How many enhancements?", search, store)).sources.map((s) => s.chunkId)).toEqual([fill.id]);
  });
});
