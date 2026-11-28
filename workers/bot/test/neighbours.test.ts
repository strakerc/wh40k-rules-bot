// Short rules that sit next to found rules are added: a one-line rule embeds weakly but can decide the question.
import { describe, expect, it } from "vitest";
import { MAX_SHORT_NEIGHBOURS, neighbourIds, RULES_TOP_K, retrieve, SHORT_CHUNK_CHARS } from "../src/retrieve";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

const long = "x".repeat(SHORT_CHUNK_CHARS + 1);

function setup(chunks: ReturnType<typeof chunk>[], hits: string[]) {
  const store = new MemoryStore();
  for (const c of chunks) store.chunks.set(c.id, c);
  const search = new FakeSearch();
  search.ruleHits = hits.map((id, i) => ({ id, score: 0.9 - i * 0.01 }));
  return { store, search };
}

describe("neighbourIds", () => {
  it("names the next chunk on the page, the first on the next page and the one before", () => {
    expect(neighbourIds("core:ab12:68:1")).toEqual(["core:ab12:68:2", "core:ab12:69:0", "core:ab12:68:0"]);
    expect(neighbourIds("core:ab12:69:0")).toEqual(["core:ab12:69:1", "core:ab12:70:0"]);
    expect(neighbourIds("not-a-chunk-id")).toEqual([]);
  });
});

describe("retrieve with short neighbours", () => {
  it("adds the one-line rule between two found rules, after the found ones", async () => {
    const repositioned = chunk("core:ab12:68:1", { heading: "REPOSITIONED UNITS 20.02", text: long });
    const arriving = chunk("core:ab12:69:0", { heading: "ARRIVING FROM STRATEGIC RESERVES 20.03", text: "Only from the second battle round onwards." });
    const ingress = chunk("core:ab12:69:1", { heading: "INGRESS MOVE 20.04", text: long });
    const { store, search } = setup([repositioned, arriving, ingress], [repositioned.id, ingress.id]);
    const ctx = await retrieve("can you uppy downy turn 1?", search, store);
    expect(ctx.sources.map((s) => s.chunkId)).toEqual([repositioned.id, ingress.id, arriving.id]);
  });

  it("leaves out long neighbours, ones already found and more than the limit", async () => {
    const found = Array.from({ length: RULES_TOP_K }, (_, i) => chunk(`core:ab12:${i * 10}:0`, { heading: `RULE ${i}`, text: long }));
    const shortNext = found.map((c, i) => chunk(`core:ab12:${i * 10}:1`, { heading: `SHORT ${i}`, text: "short" }));
    const longNext = chunk("core:ab12:1:0", { text: long });
    const { store, search } = setup([...found, ...shortNext, longNext], found.map((c) => c.id));
    const ids = (await retrieve("q", search, store)).sources.map((s) => s.chunkId);
    expect(ids.slice(0, RULES_TOP_K)).toEqual(found.map((c) => c.id));
    expect(ids.slice(RULES_TOP_K)).toEqual(shortNext.slice(0, MAX_SHORT_NEIGHBOURS).map((c) => c.id));
    expect(ids).not.toContain(longNext.id);
  });

  it("answers from the found rules when the neighbour lookup fails", async () => {
    const a = chunk("core:ab12:5:0", { text: long });
    const { store, search } = setup([a], [a.id]);
    const getChunks = store.getChunks.bind(store);
    let calls = 0;
    store.getChunks = async (ids) => {
      if (++calls === 2) throw new Error("D1 down");
      return getChunks(ids);
    };
    expect((await retrieve("q", search, store)).sources.map((s) => s.chunkId)).toEqual([a.id]);
  });
});
