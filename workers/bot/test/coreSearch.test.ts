// The Core Rules searched on their own: a question about a general rule that names a faction finds that faction's
// stratagems first, so the Core Rules closest to it among themselves get a few places too.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearCoreVectors, closestCoreIds, MAX_CORE_HITS } from "../src/coreSearch";
import { retrieve, RULES_TOP_K, type Search } from "../src/retrieve";
import { APP_ONLY_CORE_RULES_DOC, RULES_APPENDIX_DOC } from "../src/store";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

beforeEach(() => clearCoreVectors());

describe("closestCoreIds", () => {
  const search = () => {
    const s = new FakeSearch();
    s.vectors.set("core:a", [1, 0]);
    s.vectors.set("core:b", [0.8, 0.6]);
    s.vectors.set("core:c", [0, 1]);
    s.vectors.set("core:d", [-1, 0]);
    return s;
  };

  it("ranks the Core Rules by how close they are to the question, best first, leaving out what the search found", async () => {
    const s = search();
    expect(await closestCoreIds([1, 0.1], ["core:a", "core:b", "core:c", "core:d"], new Set(), s, 2)).toEqual(["core:a", "core:b"]);
    expect(await closestCoreIds([1, 0.1], ["core:a", "core:b", "core:c", "core:d"], new Set(["core:a"]), s, 2)).toEqual(["core:b", "core:c"]);
  });

  it("never adds a chunk pointing away from the question, or one without a stored vector", async () => {
    const s = search();
    expect(await closestCoreIds([1, 0], ["core:d", "core:x"], new Set(), s)).toEqual([]);
  });

  it("reads the vectors once and keeps them, and drops the ones of chunks no longer in the Core Rules", async () => {
    const s = search();
    await closestCoreIds([1, 0], ["core:a", "core:b"], new Set(), s);
    await closestCoreIds([0, 1], ["core:a", "core:b"], new Set(), s);
    expect(s.vectorLookups).toEqual([["core:a", "core:b"]]);
    await closestCoreIds([0, 1], ["core:b", "core:c"], new Set(), s); // core:a re-issued under another id
    expect(s.vectorLookups).toEqual([["core:a", "core:b"], ["core:c"]]);
    await closestCoreIds([0, 1], ["core:a"], new Set(), s);
    expect(s.vectorLookups.at(-1)).toEqual(["core:a"]);
  });

  it("doesn't ask the index again for a chunk it didn't have until a while later", async () => {
    vi.useFakeTimers();
    try {
      const s = search();
      await closestCoreIds([1, 0], ["core:a", "core:new"], new Set(), s);
      await closestCoreIds([1, 0], ["core:a", "core:new"], new Set(), s);
      expect(s.vectorLookups).toEqual([["core:a", "core:new"]]);
      vi.advanceTimersByTime(10 * 60_000);
      s.vectors.set("core:new", [1, 0]);
      expect(await closestCoreIds([1, 0], ["core:a", "core:new"], new Set(), s, 1, 0)).toHaveLength(1);
      expect(s.vectorLookups).toEqual([["core:a", "core:new"], ["core:new"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves out chunks scoring below the minimum", async () => {
    const s = search();
    expect(await closestCoreIds([1, 0], ["core:a", "core:b", "core:c"], new Set(), s, 3, 0.9)).toEqual(["core:a"]);
  });

  it("does nothing for a search that can't read stored vectors", async () => {
    const s = search();
    const plain: Search = {
      embed: s.embed.bind(s), queryRules: s.queryRules.bind(s), queryNotes: s.queryNotes.bind(s),
      upsertNote: s.upsertNote.bind(s), deleteNote: s.deleteNote.bind(s),
    };
    expect(await closestCoreIds([1, 0], ["core:a"], new Set(), plain)).toEqual([]);
    expect(s.vectorLookups).toEqual([]);
  });
});

describe("retrieve", () => {
  it("adds the closest Core Rules (the app's section 25 and Rules Appendix included) that faction hits crowded out", async () => {
    const store = new MemoryStore();
    const search = new FakeSearch();
    search.embed = async () => [1, 0];
    const factionHits = Array.from({ length: RULES_TOP_K }, (_, i) => `strat${i}:1:${i}`);
    for (const id of factionHits) {
      store.chunks.set(id, chunk(id, { heading: "Stratagem: FALL BACK AND FIRE (1CP)", title: "Wahapedia: Knights - Lance", category: "wahapedia", url: "https://wahapedia.ru/x" }));
    }
    search.ruleHits = factionHits.map((id, i) => ({ id, score: 0.8 - i / 100 }));
    const core = (id: string, heading: string, vector: number[], over = {}) => {
      store.chunks.set(id, chunk(id, { heading, ...over }));
      search.vectors.set(id, vector);
    };
    core("core:33:3", "09.07 Fall-back Move", [0.9, 0.1]);
    core("core:35:2", "10.06 Close-quarters Shooting", [0.8, 0.2]);
    core("core:66:2", "19.02 Attacking Attached Units", [0.1, 0.9]);
    const wp = { title: "Wahapedia: Core Rules - Rules Appendix (app-only entries)", category: "wahapedia", url: "https://wahapedia.ru/wh40k11ed/the-rules/rules-appendix" };
    core(`${RULES_APPENDIX_DOC}:v:1:9`, "17.03.01 Shooting While Engaged With Monsters/Vehicles", [0.85, 0.15], { ...wp, doc_id: RULES_APPENDIX_DOC });
    core(`${APP_ONLY_CORE_RULES_DOC}:v:1:3`, "25.03 Select Battle Size", [0, 1], { ...wp, doc_id: APP_ONLY_CORE_RULES_DOC, title: "Wahapedia: Core Rules - Muster Armies (app-only sections)" });

    const ids = (await retrieve("can knights fall back and shoot without a stratagem?", search, store)).sources.map((s) => s.chunkId);
    expect(ids.slice(0, RULES_TOP_K)).toEqual(factionHits);
    expect(ids.filter((id) => !factionHits.includes(id))).toEqual(["core:33:3", `${RULES_APPENDIX_DOC}:v:1:9`, "core:35:2"].slice(0, MAX_CORE_HITS));
  });

  it("adds none far below the search's best hit", async () => {
    const store = new MemoryStore();
    const search = new FakeSearch();
    search.embed = async () => [1, 0];
    store.chunks.set("strat:1:0", chunk("strat:1:0", { heading: "Stratagem: BIG GUNS (1CP)", category: "wahapedia" }));
    search.ruleHits = [{ id: "strat:1:0", score: 0.95 }];
    const core = (id: string, heading: string, vector: number[]) => {
      store.chunks.set(id, chunk(id, { heading }));
      search.vectors.set(id, vector);
    };
    core("core:33:3", "09.07 Fall-back Move", [0.9, 0.3]); // cosine 0.95
    core("core:35:2", "10.06 Close-quarters Shooting", [0.6, 0.8]); // cosine 0.6
    const ids = (await retrieve("can knights fall back and shoot?", search, store)).sources.map((s) => s.chunkId);
    expect(ids).toContain("core:33:3");
    expect(ids).not.toContain("core:35:2");
  });

  it("doesn't add a Core Rules chunk twice when the search or the rule's name found it", async () => {
    const store = new MemoryStore();
    const search = new FakeSearch();
    search.embed = async () => [1, 0];
    store.chunks.set("core:57:2", chunk("core:57:2", { heading: "15.08 Fire Overwatch 1CP" }));
    store.chunks.set("core:33:3", chunk("core:33:3", { heading: "09.07 Fall-back Move" }));
    search.vectors.set("core:57:2", [1, 0]);
    search.vectors.set("core:33:3", [0.9, 0.1]);
    search.ruleHits = [{ id: "core:33:3", score: 0.8 }];
    const ids = (await retrieve("Can I use Fire Overwatch?", search, store)).sources.map((s) => s.chunkId);
    expect(ids.filter((id) => id === "core:57:2")).toHaveLength(1);
    expect(ids.filter((id) => id === "core:33:3")).toHaveLength(1);
  });
});
