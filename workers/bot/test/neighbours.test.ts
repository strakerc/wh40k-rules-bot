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
    const ids = (id: string) => neighbourIds(id).map((n) => n.id);
    expect(ids("core:ab12:68:1")).toEqual(["core:ab12:68:2", "core:ab12:69:0", "core:ab12:68:0"]);
    expect(ids("core:ab12:69:0")).toEqual(["core:ab12:69:1", "core:ab12:70:0"]);
    expect(neighbourIds("core:ab12:68:1")[1]).toEqual({ id: "core:ab12:69:0", before: false, unless: "core:ab12:68:2" });
    expect(neighbourIds("not-a-chunk-id")).toEqual([]);
  });
});

describe("retrieve with short neighbours", () => {
  it("adds the one-line rule between two found rules, right after the first of them", async () => {
    const repositioned = chunk("core:ab12:68:1", { heading: "REPOSITIONED UNITS 20.02", text: long });
    const arriving = chunk("core:ab12:69:0", { heading: "ARRIVING FROM STRATEGIC RESERVES 20.03", text: "Only from the second battle round onwards." });
    const ingress = chunk("core:ab12:69:1", { heading: "INGRESS MOVE 20.04", text: long });
    const { store, search } = setup([repositioned, arriving, ingress], [repositioned.id, ingress.id]);
    const ctx = await retrieve("can you uppy downy turn 1?", search, store);
    expect(ctx.sources.map((s) => s.chunkId)).toEqual([repositioned.id, arriving.id, ingress.id]);
  });

  it("adds no more than the limit, nearest the best hit first", async () => {
    const found = Array.from({ length: RULES_TOP_K }, (_, i) => chunk(`core:ab12:${i * 10}:0`, { heading: `RULE ${i}`, text: long }));
    const shortNext = found.map((c, i) => chunk(`core:ab12:${i * 10}:1`, { heading: `SHORT ${i}`, text: "short" }));
    const { store, search } = setup([...found, ...shortNext], found.map((c) => c.id));
    const ids = (await retrieve("q", search, store)).sources.map((s) => s.chunkId);
    const added = shortNext.slice(0, MAX_SHORT_NEIGHBOURS);
    expect(ids).toEqual(found.flatMap((c, i) => (i < MAX_SHORT_NEIGHBOURS ? [c.id, added[i]!.id] : [c.id])));
  });

  it("adds nothing beside FAQ entries or faction rules, and lists a neighbour that is also a lower hit only once", async () => {
    const faqDoc = { title: "Core Rules FAQ", heading: "FAQ" };
    const faqHit = chunk("faq:cd34:3:2", { ...faqDoc, text: "Q: About Overwatch? A: Yes." });
    // Rules-text kind on purpose: it is left out because the found chunk is an FAQ entry, not because of its own kind.
    const otherFaq = chunk("faq:cd34:3:3", { heading: "LONE OPERATIVE", text: "short" });
    const rule = chunk("core:ab12:68:1", { heading: "REPOSITIONED UNITS 20.02", text: long });
    const arriving = chunk("core:ab12:69:0", { heading: "ARRIVING FROM STRATEGIC RESERVES 20.03", text: "short" });
    const filler = Array.from({ length: RULES_TOP_K - 2 }, (_, i) => chunk(`core:ab12:${100 + i * 10}:0`, { heading: `RULE ${i}`, text: long }));
    const { store, search } = setup([faqHit, otherFaq, rule, arriving, ...filler], [faqHit.id, rule.id, ...filler.map((c) => c.id), arriving.id]);
    const ids = (await retrieve("q", search, store)).sources.map((s) => s.chunkId);
    expect(ids).not.toContain(otherFaq.id);
    const stratagem = chunk("dg:ef56:12:2", { title: "Faction Pack: Death Guard", category: "faction-packs", heading: "FRESH VECTORS 1CP", text: long });
    const nextStratagem = chunk("dg:ef56:12:3", { title: "Faction Pack: Death Guard", category: "faction-packs", heading: "OTHER STRATAGEM 1CP", text: "short" });
    const faction = setup([stratagem, nextStratagem], [stratagem.id]);
    expect((await retrieve("q", faction.search, faction.store)).sources.map((s) => s.chunkId)).toEqual([stratagem.id]);
    expect(ids.filter((id) => id === arriving.id)).toHaveLength(1);
    expect(ids.indexOf(arriving.id)).toBe(ids.indexOf(rule.id) + 1);
  });

  it("answers from the found rules when the neighbour lookup fails", async () => {
    const a = chunk("core:ab12:5:0", { text: long });
    const { store, search } = setup([a], [a.id]);
    const getChunks = store.getChunks.bind(store);
    store.getChunks = async (ids) => {
      if (ids.includes("core:ab12:5:1")) throw new Error("D1 down");
      return getChunks(ids);
    };
    expect((await retrieve("q", search, store)).sources.map((s) => s.chunkId)).toEqual([a.id]);
  });

  it("shows the short rule before a found chunk first, and skips the next page while the found chunk's page goes on", async () => {
    const lead = chunk("core:ab12:20:0", { heading: "SHOOTING PHASE 08.00", text: "short lead-in" });
    const hit = chunk("core:ab12:20:1", { heading: "SELECT TARGETS 08.01", text: long });
    const rest = chunk("core:ab12:20:2", { heading: "MAKE ATTACKS", text: long });
    const unrelated = chunk("core:ab12:21:0", { heading: "WEAPON ABILITIES", text: "short, other section" });
    const { store, search } = setup([lead, hit, rest, unrelated], [hit.id]);
    expect((await retrieve("q", search, store)).sources.map((s) => s.chunkId)).toEqual([lead.id, hit.id]);
  });
});
