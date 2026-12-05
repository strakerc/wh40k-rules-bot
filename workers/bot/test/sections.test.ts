// Core Rules diagrams and examples carry no section number; they are cited under the section they illustrate, and that
// section's rule is added so the answer can cite the rule itself.
import { describe, expect, it } from "vitest";
import { citationLabel } from "../src/render";
import { RULES_TOP_K, retrieve } from "../src/retrieve";
import { MAX_SECTION_RULES, sectionFor, stems } from "../src/sections";
import { d1Store } from "../src/store";
import { sqliteD1 } from "./d1-sqlite";
import { chunk as fakeChunk, FakeSearch, MemoryStore } from "./fakes";

/** Ids here are "doc:version:page:n", so the page is the third part. */
const chunk = (id: string, over: Parameters<typeof fakeChunk>[1] = {}) => fakeChunk(id, { page: Number(id.split(":")[2]), ...over });

const long = "x".repeat(500);

function setup(chunks: ReturnType<typeof chunk>[], hits: string[]) {
  const store = new MemoryStore();
  for (const c of chunks) store.chunks.set(c.id, c);
  const search = new FakeSearch();
  search.ruleHits = hits.map((id, i) => ({ id, score: 0.9 - i * 0.01 }));
  return { store, search };
}

/** Headings and opening text of the live Core Rules (eng_01-06), as indexed: [page:n, heading, text]. */
const CORE: [string, string, string][] = [
  ["8:3", "01.03 Active Player and Opposing Player", "At any given time, one player"],
  ["9:0", "01.04 Measuring Distances", "Distances in Warhammer 40,000"],
  ["9:3", "01.07 Battle-shock Rolls", "To make a battle-shock roll"],
  ["9:4", "See also: Units and Models", "▪ Frame 17.02"],
  ["9:5", "Active Player and Opposing Player", "► Player’s Rules ► Rules Sequencing"],
  ["10:5", "02.05 Keywords", "Datasheets have a list of keywords"],
  ["11:0", "Boyz", "BOYZ BOSS NOB M T SV W LD OC"],
  ["14:1", "03.03 Coherency", "A unit that contains more than"],
  ["14:3", "03.04 Engagement", "A model’s engagement range is"],
  ["15:0", "Coherency Engagement", "++ A WEAPON CANNOT SUBSTITUTE FOR ZEAL ++ Every model in this unit is within 2\""],
  ["24:1", "06.01 Visibility", "Line of sight is used to determine"],
  ["24:2", "06.02 Mortal Wounds", "Some attacks or rules inflict"],
  ["24:4", "06.03 Hazard Rolls", "To make a hazard roll for a unit"],
  ["25:0", "Model Visible Model Fully Visible Unit Fully Visible Unit Visible", "If any part of another model is visible to the observing model"],
  ["40:3", "12.05 Normal Fight", "ELIGIBLE IF: Your unit is engaged"],
  ["40:4", "12.06 Overrun Fight", "ELIGIBLE IF: Your unit is unengaged"],
  ["41:0", "Overrun Fight Normal Fight", "Players alternate selecting units to fight."],
  ["46:0", "13.01 Placing Terrain", "Before the battle, place a selection"],
  ["46:1", "13.02 Terrain Categories", "Each terrain feature belongs to"],
  ["46:4", "13.05 Dense", "Dense terrain is an obstacle"],
  ["47:0", "Terrain Placed on a Mat Terrain Placed on the Battlefield", "Two terrain features have been placed on a mat."],
  ["50:1", "13.08 Benefit of Cover", "Each time a ranged attack targets"],
  ["50:2", "13.09 Hidden", "A model is hidden while all of"],
  ["50:3", "13.10 Obscuring", "Terrain areas containing one or"],
  ["51:0", "Hidden and Obscuring Benefit of Cover", "15\" A A A B E B C D ▪ There is an obscuring terrain area"],
  ["54:0", "15.01 Using Stratagems", "During the battle, both players"],
  ["54:1", "15.01 Core Stratagems", "All players can use core stratagems"],
  ["55:1", "Heroic Intervention", "15.11 1CP CORE STRATAGEM Voices raised in furious war cries"],
  ["62:0", "17.01 Moving Monsters and Vehicles", "Each time you make a normal or advance move"],
  ["62:1", "17.02 Frame", "Some models do not have a base"],
  ["62:2", "17.03 Shooting at Engaged Monsters and Vehicles", "In your Shooting phase, enemy MONSTER/VEHICLE units that are engaged can be selected as targets of ranged attacks."],
  ["62:3", "Advanced", "SHOOTING WHILE ENGAGED WITH MONSTERS/VEHICLES A unit that is engaged with an enemy MONSTER/VEHICLE unit is still not eligible to shoot"],
  ["63:0", "Engaged Monsters/Vehicles – Shooting", "The VEHICLE can shoot at this INFANTRY unit using close-quarters shooting."],
  ["64:0", "18.01 Transport Capacity", "TRANSPORT models have a transport capacity"],
  ["64:2", "18.03 Disembarking", "In the active player’s Movement phase"],
  ["64:3", "Transports", "18\nTRANSPORT models can carry passengers across the battlefield."],
  ["65:0", "18.04 Disembark Move", "SET-UP DISTANCE: Rapid/Tactical Disembark: 3\""],
  ["65:2", "See also: Embarking", "► Not on the Battlefield"],
  ["65:3", "Disembarking", "▪ Hazard Rolls 06.03 ► Persisting Rules Effects RAPID DISEMBARK"],
  ["85:5", "24.38 [Twin-Linked]", "Dual weapons are often grafted"],
  ["86:0", "Rules Appendix Starting Strength and Half-Strength", "The number of models a unit contains"],
  ["86:1", "Unit Strength", "STARTING STRENGTH OF 1 STARTING STRENGTH OF 2 OR MORE"],
  ["88:0", "Rules Appendix Objectives Not Within a Terrain Area", "If the location point of an objective"],
  ["88:2", "FAQs", "Q: Is a unit with no ranged weapons eligible to shoot"],
];
const core = CORE.map(([at, heading, text]) => chunk(`core:ab12:${at}`, { heading, text }));
const byAt = (at: string) => core.find((c) => c.id === `core:ab12:${at}`)!;

describe("sectionFor", () => {
  const label = (at: string) => sectionFor(byAt(at), core)?.heading ?? null;

  it("finds the section a diagram shows, on the page before it too", () => {
    expect(label("63:0")).toBe("17.03 Shooting at Engaged Monsters and Vehicles: Engaged Monsters/Vehicles – Shooting");
    expect(sectionFor(byAt("63:0"), core)?.rule?.id).toBe("core:ab12:62:2");
    expect(label("25:0")).toBe("06.01 Visibility: Model Visible Model Fully Visible Unit Fully Visible Unit Visible");
    expect(label("47:0")).toBe("13.01 Placing Terrain: Terrain Placed on a Mat Terrain Placed on the Battlefield");
    expect(label("65:3")).toBe("18.03 Disembarking, continued");
    expect(label("9:5")).toBe("01.03 Active Player and Opposing Player, continued");
  });

  it("reads a box named only by its kind from its opening words", () => {
    expect(label("62:3")).toBe("17.03 Shooting at Engaged Monsters and Vehicles: Advanced");
  });

  it("takes a section number the text opens with", () => {
    expect(sectionFor(byAt("55:1"), core)).toEqual({ heading: "15.11 Heroic Intervention", rule: null });
  });

  it("guesses nothing when two sections fit as well, or none fits well enough", () => {
    expect(label("41:0")).toBeNull(); // 12.05 Normal Fight and 12.06 Overrun Fight
    expect(label("51:0")).toBeNull(); // 13.08, 13.09 and 13.10 each cover a part
    expect(label("15:0")).toBeNull(); // 03.03 Coherency and 03.04 Engagement
    expect(label("11:0")).toBeNull();
  });

  it("needs two words in common unless both headings are one word", () => {
    const page = [
      chunk("core:ab12:30:0", { heading: "17.01 Shooting", text: long }),
      chunk("core:ab12:30:1", { heading: "17.03 Shooting at Engaged Monsters and Vehicles", text: long }),
      chunk("core:ab12:30:2", { heading: "Example: Shooting", text: long }),
    ];
    expect(sectionFor(page[2]!, page)?.heading).toBe("17.01 Shooting: Example: Shooting");
    const twoWords = chunk("core:ab12:30:2", { heading: "Example: Shooting Engaged", text: long });
    expect(sectionFor(twoWords, [page[1]!, twoWords])?.heading).toBe("17.03 Shooting at Engaged Monsters and Vehicles: Example: Shooting Engaged");
    const single = chunk("core:ab12:30:2", { heading: "Example: Shooting", text: long });
    expect(sectionFor(single, [page[1]!, single])).toBeNull();
  });

  it("keeps to the chapters on the chunk's own page", () => {
    const tab = chunk("core:ab12:63:0", { heading: "Transports", text: "18\nTRANSPORT models can carry passengers" });
    const box = chunk("core:ab12:63:1", { heading: "Engaged Monsters/Vehicles – Shooting", text: long });
    expect(sectionFor(box, [byAt("62:2"), tab, box])).toBeNull();
    expect(sectionFor(box, [byAt("62:2"), box])?.rule?.id).toBe("core:ab12:62:2");
  });

  it("labels a box with no heading, or its section's own name, as the section continued", () => {
    const bare = chunk("core:ab12:63:0", { heading: null, text: "Shooting at engaged monsters and vehicles works like this." });
    expect(sectionFor(bare, [byAt("62:2"), bare])?.heading).toBe("17.03 Shooting at Engaged Monsters and Vehicles, continued");
  });

  it("ignores a chapter that opens later on the page", () => {
    const diagram = chunk("core:ab12:63:0", { heading: "Engaged Monsters/Vehicles – Shooting", text: long });
    const tab = chunk("core:ab12:63:3", { heading: "Transports", text: "18 TRANSPORT models can carry passengers" });
    expect(sectionFor(diagram, [byAt("62:2"), diagram, tab])?.rule?.id).toBe("core:ab12:62:2");
  });

  it("gives no label to a headless chunk that opens with a section number", () => {
    expect(sectionFor(chunk("core:ab12:55:5", { heading: null, text: "15.11 1CP CORE STRATAGEM" }), core)).toBeNull();
  });

  it("treats only a real chapter tab as a chapter opening", () => {
    const tenModels = chunk("core:ab12:63:0", { heading: "Engaged Monsters/Vehicles – Shooting", text: "10 models in a unit are within 6\" of the VEHICLE" });
    expect(sectionFor(tenModels, [byAt("62:2"), tenModels])?.rule?.id).toBe("core:ab12:62:2");
  });

  it("gives none to numbered chunks, See also lists, chapter openings, the appendix or FAQs", () => {
    for (const at of ["62:2", "9:4", "65:2", "64:3", "86:0", "86:1", "88:2"]) expect(label(at)).toBeNull();
  });

  it("looks only at its own page and the one before, in the same document version", () => {
    const far = chunk("core:ab12:60:0", { heading: "16.05 Plunging Example", text: long });
    const lone = chunk("core:ab12:62:5", { heading: "Plunging Example", text: long });
    expect(sectionFor(lone, [far, lone])).toBeNull();
    const otherVersion = chunk("core:zz99:62:2", { heading: "16.05 Plunging Example", text: long });
    expect(sectionFor(lone, [otherVersion, lone])).toBeNull();
  });

  it("stems words so related forms match", () => {
    expect([...stems("Placing Terrain")]).toEqual([...stems("Terrain Placed")].reverse());
    expect(stems("Visibility")).toEqual(stems("Visible"));
    expect(stems("Advanced Example: Units")).toEqual(new Set());
  });
});

describe("citationLabel for a diagram", () => {
  const source = (heading: string) => ({
    key: "S1", chunkId: "c", docId: "d", docTitle: "Core Rules", docVersion: "v", page: 63, heading, text: "", url: "u", kind: "core-rules" as const,
  });

  it("cuts the section's title, not the diagram's own name, when the label is too long", () => {
    expect(citationLabel(source("17.03 Shooting at Engaged Monsters and Vehicles: Engaged Monsters/Vehicles – Shooting"))).toBe(
      "Core Rules, p. 63, 17.03 Shooting at…: Engaged Monsters/Vehicles – Shooting",
    );
    expect(citationLabel(source("17.03 Shooting at Engaged Monsters and Vehicles, continued"))).toBe(
      "Core Rules, p. 63, 17.03 Shooting at Engaged Monsters and Vehicles, continued",
    );
    expect(citationLabel(source("12.06 Overrun Fight"))).toBe("Core Rules, p. 63, 12.06 Overrun Fight");
    expect(citationLabel(source("17.03 Shooting at Engaged Monsters and Vehicles: A Very Long Diagram Name That Fills the Space"))).toBe(
      "Core Rules, p. 63, 17.03 A Very Long Diagram Name That Fills the Space",
    );
  });
});

describe("retrieve with section rules", () => {
  it("cites a diagram under its section and adds the section's rule just before it", async () => {
    const { store, search } = setup(core, ["core:ab12:63:0"]);
    const ctx = await retrieve("shooting an engaged monster from an unengaged unit", search, store);
    const ids = ctx.sources.map((s) => s.chunkId);
    expect(ids.indexOf("core:ab12:62:2")).toBe(ids.indexOf("core:ab12:63:0") - 1);
    const shown = ctx.sources.find((s) => s.chunkId === "core:ab12:63:0")!;
    expect(citationLabel(shown, 60, 120)).toBe(
      "Core Rules, p. 63, 17.03 Shooting at Engaged Monsters and Vehicles: Engaged Monsters/Vehicles – Shooting",
    );
  });

  it("keeps a short lead-in beside the diagram it introduces, with the rule before both", async () => {
    const lead = chunk("core:ab12:63:0", { heading: "Note", text: "short lead-in" });
    const diagram = chunk("core:ab12:63:1", { heading: "Engaged Monsters/Vehicles – Shooting", text: long });
    const { store, search } = setup([byAt("62:2"), lead, diagram], [diagram.id]);
    const ids = (await retrieve("q", search, store)).sources.map((s) => s.chunkId);
    expect(ids).toEqual(["core:ab12:62:2", lead.id, diagram.id]);
  });

  it("keeps the diagram's own name when a long label is cut to fit", () => {
    const longTitle = chunk("core:ab12:62:2", { heading: "17.03 Shooting at Engaged Monsters and Vehicles Across the Battlefield Table", text: long });
    const diagram = chunk("core:ab12:63:0", { heading: "Engaged Monsters/Vehicles – Shooting Across the Battlefield Table Diagram", text: long });
    const label = sectionFor(diagram, [longTitle, diagram])!.heading;
    expect(label.length).toBeLessThanOrEqual(120);
    expect(label).toBe("17.03 Shooting at Engaged Monsters and…: Engaged Monsters/Vehicles – Shooting Across the Battlefield Table Diagram");
  });

  it("never moves an added rule ahead of an earlier found chunk", async () => {
    const top = chunk("core:ab12:62:3", { heading: "17.04 Other Rule", text: long });
    const diagram = chunk("core:ab12:62:4", { heading: "Engaged Monsters/Vehicles – Shooting", text: long });
    const rule = { ...byAt("62:2"), text: long }; // long, so it isn't also added as top's short neighbour
    const { store, search } = setup([rule, top, diagram], [top.id, diagram.id]);
    const ids = (await retrieve("q", search, store)).sources.map((s) => s.chunkId);
    expect(ids[0]).toBe(top.id);
    expect(ids.indexOf("core:ab12:62:2")).toBe(ids.indexOf(diagram.id) - 1);
  });

  it("looks for FAQs about the section rule it adds", async () => {
    const faq = chunk("faq:cd34:3:0", {
      title: "Core Rules FAQ", heading: "FAQs", text: "Q: Shooting at Engaged Monsters and Vehicles: can BLAST weapons target them? A: No.",
    });
    const { store, search } = setup([byAt("62:2"), byAt("63:0"), faq], ["core:ab12:63:0"]);
    const ids = (await retrieve("q", search, store)).sources.map((s) => s.chunkId);
    expect(ids).toContain(faq.id);
  });

  it("labels the diagram without adding the rule twice when the search found the rule too", async () => {
    const { store, search } = setup(core, ["core:ab12:63:0", "core:ab12:62:2"]);
    const ids = (await retrieve("q", search, store)).sources.map((s) => s.chunkId);
    expect(ids.filter((id) => id === "core:ab12:62:2")).toHaveLength(1);
  });

  it("adds at most MAX_SECTION_RULES rules, and still labels every example", async () => {
    const pairs = Array.from({ length: RULES_TOP_K }, (_, i) => [
      chunk(`core:ab12:${i * 10}:0`, { heading: `${String(i + 1).padStart(2, "0")}.01 Rule${"abcdefghij"[i]}zz Topic`, text: long }),
      chunk(`core:ab12:${i * 10}:1`, { heading: `Rule${"abcdefghij"[i]}zz Topic Diagram`, text: long }),
    ]);
    const { store, search } = setup(pairs.flat(), pairs.map((p) => p[1]!.id));
    const ctx = await retrieve("q", search, store);
    expect(ctx.sources.filter((s) => /^\d{2}\.01 \S+ Topic$/.test(s.heading ?? ""))).toHaveLength(MAX_SECTION_RULES);
    expect(ctx.sources.filter((s) => /^\d{2}\.01 .*: .*Diagram$/.test(s.heading ?? ""))).toHaveLength(RULES_TOP_K);
  });

  it("leaves faction rules alone, and answers from the found chunks when the lookup fails", async () => {
    const before = chunk("dg:ef56:12:1", { title: "Faction Pack: Death Guard", category: "faction-packs", heading: "01.02 Fresh Vectors", text: long });
    const strat = chunk("dg:ef56:12:2", { title: "Faction Pack: Death Guard", category: "faction-packs", heading: "Fresh Vectors", text: long });
    const faction = setup([before, strat], [strat.id]);
    expect((await retrieve("q", faction.search, faction.store)).sources.map((s) => [s.chunkId, s.heading])).toEqual([[strat.id, "Fresh Vectors"]]);

    const { store, search } = setup([byAt("62:2"), byAt("63:0")], ["core:ab12:63:0"]);
    store.chunksOnPages = async () => { throw new Error("D1 down"); };
    const ctx = await retrieve("q", search, store);
    expect(ctx.sources.map((s) => [s.chunkId, s.heading])).toEqual([["core:ab12:63:0", "Engaged Monsters/Vehicles – Shooting"]]);
  });
});

describe("d1Store.chunksOnPages", () => {
  it("reads every live chunk on the named pages, and no other page or document version", async () => {
    const { d1, raw } = sqliteD1();
    raw.exec(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at)
              VALUES ('core', 'Core Rules', 'core', 'core-rules-and-key-downloads', 'v2.pdf', 'x', '', '', 'now')`);
    const add = raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, 'core', ?, 'H', 't', ?)");
    for (const [id, page, file] of [
      ["core:v2:6:0", 6, "v2.pdf"], ["core:v2:6:12", 6, "v2.pdf"], ["core:v2:62:0", 62, "v2.pdf"],
      ["core:v2:63:0", 63, "v2.pdf"], ["core:v1:62:0", 62, "v1.pdf"],
    ] as const) add.run(id, page, file);
    const ids = async (prefixes: string[]) => (await d1Store(d1).chunksOnPages(prefixes)).map((c) => c.id).sort();
    expect(await ids(["core:v2:6:"])).toEqual(["core:v2:6:0", "core:v2:6:12"]);
    expect(await ids(["core:v2:62:", "core:v1:62:"])).toEqual(["core:v2:62:0"]);
    expect(await ids([])).toEqual([]);
  });
});
