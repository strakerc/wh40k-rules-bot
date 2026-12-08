// A stacked question ("reactive move, Fire Overwatch, Melta 2, Heavy…") embeds as a blur of every rule it names, so
// the Core Rules sections it names outright are looked up by name and added beside the closest chunks.
import { describe, expect, it } from "vitest";
import { namedRuleIds, retrieve, ruleName, RULES_TOP_K } from "../src/retrieve";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

describe("ruleName", () => {
  it("reads a rule's name from its Core Rules heading", () => {
    expect(ruleName("15.08 Fire Overwatch 1CP")).toBe("Fire Overwatch");
    expect(ruleName("15.12 Counteroffensive 2CP")).toBe("Counteroffensive");
    expect(ruleName("Heroic Intervention")).toBe("Heroic Intervention");
    expect(ruleName("24.16 [Heavy]")).toBe("Heavy");
    expect(ruleName("24.25 [Melta]")).toBe("Melta");
    expect(ruleName("09.05 Normal Move")).toBe("Normal Move");
    expect(ruleName("24.25 [Melta X]")).toBe("Melta");
    expect(ruleName("Feel No Pain X+")).toBe("Feel No Pain");
  });

  it("skips diagrams, continuations, steps, phases and names too common to mean one rule", () => {
    expect(ruleName("17.03 Shooting at Engaged Monsters and Vehicles: Engaged Monsters/Vehicles – Shooting")).toBeNull();
    expect(ruleName("18.03 Disembarking, continued")).toBeNull();
    expect(ruleName("See also: Using Stratagems")).toBeNull();
    expect(ruleName("1. Start of Command Phase 2. Gain Core CP 3. Battle-shock")).toBeNull();
    expect(ruleName("Shooting Phase")).toBeNull();
    expect(ruleName("Stratagems")).toBeNull();
    expect(ruleName("Cover")).toBeNull();
    expect(ruleName("Example")).toBeNull();
  });
});

describe("namedRuleIds", () => {
  const headings = [
    { id: "core:v:57:2", heading: "15.08 Fire Overwatch 1CP" },
    { id: "core:v:57:3", heading: "15.08 Fire Overwatch 1CP" }, // carries on right after it
    { id: "core:v:57:4", heading: "15.09 Snap Shooting" },
    { id: "core:v:57:1", heading: "15.07 Rapid Ingress 1CP" },
    { id: "core:v:40:0", heading: "Overwatch" },
    { id: "core:v:80:1", heading: "15.08 Fire Overwatch 1CP" }, // a later mention, not its text
  ];
  const q = "My unit makes a reactive move and gets hit by Fire Overwatch, then snap shooting. Does Rapid Ingress help?";

  it("finds the rules a question names, specific rules then longer names first, each with the chunk that carries on", () => {
    expect(namedRuleIds(q, headings)).toEqual(["core:v:57:2", "core:v:57:3", "core:v:57:1", "core:v:57:4"]);
    expect(namedRuleIds(q, headings, 2)).toEqual(["core:v:57:2", "core:v:57:3", "core:v:57:1"]);
  });

  it("matches whole words only, whatever the case, and skips a name inside a longer one", () => {
    expect(namedRuleIds("can I FIRE OVERWATCH a deep strike?", headings)).toEqual(["core:v:57:2", "core:v:57:3"]);
    expect(namedRuleIds("can I overwatch a deep strike?", headings)).toEqual(["core:v:40:0"]);
    expect(namedRuleIds("snap shootings are not a thing", headings)).toEqual([]);
  });

  it("counts a one-word weapon ability only when it's written as the ability, not as part of a unit or wargear name", () => {
    const abilities = [
      { id: "core:v:82:0", heading: "24.16 [Heavy]" },
      { id: "core:v:82:5", heading: "24.02 [Assault]" },
      { id: "core:v:83:1", heading: "24.25 [Melta X]" },
      { id: "core:v:84:0", heading: "24.26 [Pistol]" },
    ];
    expect(namedRuleIds("My Assault Intercessors with heavy bolt pistols and a Bolt Pistol", abilities)).toEqual([]);
    expect(namedRuleIds("Damage 3, Melta 2 weapon: do I count as having made a Normal Move for Heavy?", abilities))
      .toEqual(["core:v:82:0", "core:v:83:1"]);
    expect(namedRuleIds("does [assault] let me shoot after advancing?", abilities)).toEqual(["core:v:82:5"]);
  });

  it("takes the numbered section over an earlier summary line with the same name, and only real continuations", () => {
    const withSummary = [
      { id: "core:v:10:1", heading: "Fire Overwatch 1CP" }, // a quick-reference line
      { id: "core:v:57:2", heading: "15.08 Fire Overwatch 1CP" },
      { id: "core:v:57:3", heading: "15.09 Snap Shooting" },
      { id: "core:v:58:0", heading: "15.08 Fire Overwatch 1CP" }, // not a continuation: 57:3 comes between
    ];
    expect(namedRuleIds("Fire Overwatch?", withSummary)).toEqual(["core:v:57:2"]);
  });

  it("leaves rules the vector search already found to it, so they don't take a place", () => {
    expect(namedRuleIds(q, headings, 1, new Set(["core:v:57:2"]))).toEqual(["core:v:57:1"]);
  });
});

describe("retrieve with named rules", () => {
  it("adds a named Core Rules section the vector search ranked out of the top hits", async () => {
    const store = new MemoryStore();
    const search = new FakeSearch();
    const long = "x".repeat(500);
    const hits = Array.from({ length: RULES_TOP_K }, (_, i) => chunk(`core:v:${i + 1}:0`, { heading: `Rule ${i}`, text: long }));
    const overwatch = chunk("core:v:57:2", { heading: "15.08 Fire Overwatch 1CP", text: "WHEN: End of your opponent's Movement phase." });
    for (const c of [...hits, overwatch]) store.chunks.set(c.id, c);
    search.ruleHits = hits.map((c, i) => ({ id: c.id, score: 0.9 - i * 0.01 }));
    const ctx = await retrieve("Can my opponent Fire Overwatch my reactive move in their Movement phase?", search, store);
    expect(ctx.sources.map((s) => s.chunkId)).toContain(overwatch.id);
  });

  it("searches rules updates for the rules the question names, even when the closest hits fill the name list", async () => {
    const store = new MemoryStore();
    const search = new FakeSearch();
    const long = "x".repeat(500);
    const hits = Array.from({ length: RULES_TOP_K }, (_, i) => chunk(`core:v:${i + 1}:0`, { heading: `Rule Number${"x".repeat(i)}`, text: long }));
    const overwatch = chunk("core:v:57:2", { heading: "15.08 Fire Overwatch 1CP", text: "WHEN: End of your opponent's Movement phase." });
    const update = chunk("upd:v:3:0", {
      doc_id: "upd", title: "Core Rules Updates", heading: "Rules updates", text: "Fire Overwatch, Change to: 'WHEN: never.'",
      category: "core-rules-and-key-downloads",
    });
    for (const c of [...hits, overwatch, update]) store.chunks.set(c.id, c);
    search.ruleHits = hits.map((c, i) => ({ id: c.id, score: 0.9 - i * 0.01 }));
    const ids = (await retrieve("Can I Fire Overwatch in my own turn?", search, store)).sources.map((s) => s.chunkId);
    expect(ids).toContain(overwatch.id);
    expect(ids).toContain(update.id);
  });

  it("still answers when the name lookup fails", async () => {
    const store = new MemoryStore();
    const search = new FakeSearch();
    const c = chunk("core:v:1:0");
    store.chunks.set(c.id, c);
    search.ruleHits = [{ id: c.id, score: 0.9 }];
    store.coreRuleHeadings = async () => { throw new Error("D1 down"); };
    expect((await retrieve("Fire Overwatch?", search, store)).sources.map((s) => s.chunkId)).toEqual([c.id]);
  });
});
