// Asked for Disruption's missions against each disposition (December 2026), the bot guessed two from the order of the
// card and swapped them. Pairings are now looked up: Event Companion first, then Rapid Ingress.
import { describe, expect, it } from "vitest";
import { buildUserMessage } from "../src/answer";
import { buildMatchupMessage } from "../src/matchup";
import type { Disposition } from "../src/matchupNotes";
import { checkPairings, DISPOSITION_NAMES, isPairingQuestion, pairingLines, readPairings } from "../src/pairings";
import { retrieve } from "../src/retrieve";
import { missionRows, type ChunkRow } from "../src/store";
import { sqliteD1 } from "./d1-sqlite";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

const ORDER: Disposition[] = ["take-and-hold", "purge-the-foe", "disruption", "reconnaissance", "priority-assets"];
/** Each disposition's missions, against ORDER. */
const DECK: Record<Disposition, string[]> = {
  "take-and-hold": ["Battlefield Dominance", "Immovable Object", "Determined Acquisition", "Purge and Secure", "Inescapable Dominion"],
  "purge-the-foe": ["Unstoppable Force", "Meatgrinder", "Punishment", "Consecrate", "Destroyer's Wrath"],
  disruption: ["Death Trap", "Delaying Action", "Outmanoeuvre", "Smoke and Mirrors", "Locate and Deny"],
  reconnaissance: ["Reconnaissance Sweep", "Triangulation", "Surveil the Foe", "Gather Intel", "Search and Scour"],
  "priority-assets": ["Secure Asset", "Vital Link", "Extract Relic", "Vanguard Operation", "Sabotage"],
};

function summary(side: Disposition, vs: Disposition, mission: string): ChunkRow {
  const slug = mission.toLowerCase().replace(/[^a-z]+/g, "-");
  return chunk(`ri::${slug}:v1:1:0`, {
    doc_id: `ri::${slug}`, page: 1, category: "rapid-ingress", heading: mission, url: `https://rapidingress.com/40k-missions/${slug}`,
    title: `Rapid Ingress summary: ${mission} (vs ${DISPOSITION_NAMES[vs]})`,
    text: `${side === vs ? "" : "You play\n"}Primary mission · ${DISPOSITION_NAMES[side]}\nvs ${DISPOSITION_NAMES[vs]}\nEvery round\n3 VP: made-up scoring.`,
  });
}
const summaries = ORDER.flatMap((side) => DECK[side].map((mission, i) => summary(side, ORDER[i]!, mission)));

const card = (side: Disposition, missions: string[] = DECK[side]) =>
  chunk(`wp::mission::deck:v1:1:${ORDER.indexOf(side)}`, {
    doc_id: "wp::mission::deck", page: 1, category: "wahapedia", title: "Wahapedia: Mission Deck", heading: `Force Disposition Cards: ${DISPOSITION_NAMES[side]}`,
    text: ["Force Disposition Cards", "PLAYER", "OPPONENT", ...missions.flatMap((m) => ["MISSION", m.toUpperCase()])].join("\n"),
  });
const cards = ORDER.map((d) => card(d));

const page = (n: number, heading: string, over: Partial<ChunkRow> = {}) =>
  chunk(`companion:v1:${n}:0`, {
    doc_id: "companion", category: "event-companions", title: "Warhammer Event Companion", page: n, heading, text: `${n}\nAB\nCD\n4"`,
    last_updated: "2026-12-09", ...over,
  });

const mission = (rows: ChunkRow[], side: Disposition, vs: Disposition) => readPairings(rows).get(`${side}|${vs}`)?.mission;

describe("readPairings", () => {
  it("reads all 25 pairings, Disruption's two the bot swapped among them", () => {
    const all = readPairings([...summaries, ...cards]);
    expect(checkPairings(all)).toEqual([]);
    for (const side of ORDER) ORDER.forEach((vs, i) => expect(all.get(`${side}|${vs}`)?.mission).toBe(DECK[side][i]));
    expect(all.get("disruption|priority-assets")?.mission).toBe("Locate and Deny");
    expect(all.get("disruption|reconnaissance")?.mission).toBe("Smoke and Mirrors");
  });

  it("reads both players' missions from an Event Companion layout page, however its heading was put together", () => {
    const rows = [
      ...summaries, ...cards,
      page(18, "Layout C Death Trap Determined Acquisition Disruption"),
      page(22, "Take and Hold vs Force Disposition Mission Force Disposition Mission Layout a Secure Asset Inescapable Dominion Priorit…"),
      page(28, "Layout a Delaying Action Punishment Disruption Purge the Foe"),
      page(34, "FORCE DISPOSITION MISSION LAYOUT A VITAL LINK DESTROYER’S WRATH PRIORITY ASSETS PURGE THE FOE"),
      page(46, "Layout a Gather Intel Gather Intel Reconnaissance Reconnaissance"),
    ];
    const official = [...readPairings(rows).values()].filter((p) => p.official).map((p) => `${p.side}|${p.vs}: ${p.mission}`).sort();
    expect(official).toEqual([
      "disruption|purge-the-foe: Delaying Action", "disruption|take-and-hold: Death Trap", "priority-assets|purge-the-foe: Vital Link",
      "priority-assets|take-and-hold: Secure Asset", "purge-the-foe|disruption: Punishment", "purge-the-foe|priority-assets: Destroyer's Wrath",
      "reconnaissance|reconnaissance: Gather Intel", "take-and-hold|disruption: Determined Acquisition", "take-and-hold|priority-assets: Inescapable Dominion",
    ]);
    expect(checkPairings(readPairings(rows))).toEqual([]);
  });

  it("skips a layout page whose heading doesn't have both missions, and pages that aren't layouts", () => {
    const rows = [...summaries, page(19, "Layout A Purge and Secure Reconnaissance"), page(4, "Death Trap and Punishment FAQs")];
    expect([...readPairings(rows).values()].some((p) => p.official)).toBe(false);
  });

  it("lets Games Workshop's page win over a summary, and drops what the summary then gets wrong", () => {
    // A summary site with the two swapped, as the bot had them.
    const swapped = summaries.map((s) =>
      s.doc_id === "ri::locate-and-deny" ? summary("disruption", "reconnaissance", "Locate and Deny")
      : s.doc_id === "ri::smoke-and-mirrors" ? summary("disruption", "priority-assets", "Smoke and Mirrors") : s);
    const rows = [...swapped, page(43, "Layout A Extract Relic Locate and Deny Priority Assets Disruption")];
    expect(mission(rows, "disruption", "priority-assets")).toBe("Locate and Deny");
    expect(mission(rows, "disruption", "reconnaissance")).toBeUndefined(); // not known, rather than the mission just placed
  });

  it("uses the newest companion when two disagree", () => {
    const rows = [
      ...summaries,
      page(43, "Layout A Extract Relic Smoke and Mirrors Priority Assets Disruption", { id: "old:v1:43:0", doc_id: "old", last_updated: "2026-07-22" }),
      page(43, "Layout A Extract Relic Locate and Deny Priority Assets Disruption"),
    ];
    expect(mission(rows, "disruption", "priority-assets")).toBe("Locate and Deny");
  });

  it("never gives a mission to two opponents when an older companion disagrees", () => {
    const rows = [
      ...summaries,
      page(43, "Layout A Extract Relic Locate and Deny Priority Assets Disruption"),
      page(40, "Layout A Surveil the Foe Locate and Deny Reconnaissance Disruption", { id: "old:v1:40:0", doc_id: "old", last_updated: "2026-07-22" }),
    ];
    expect(mission(rows, "disruption", "reconnaissance")).toBe("Smoke and Mirrors");
    expect(checkPairings(readPairings(rows))).toEqual([]);
  });

  it("leaves out a companion page from before the deck Wahapedia has, unless the page is the newer one", () => {
    const newCard = { ...card("disruption", [...DECK.disruption.slice(0, 4), "Cut the Wires"]), last_updated: "2027-06-10" };
    const rows = (updated: string) => [
      ...summaries, summary("disruption", "priority-assets", "Cut the Wires"), ...cards.filter((c) => c.heading !== newCard.heading), newCard,
      page(43, "Layout A Extract Relic Locate and Deny Priority Assets Disruption", { last_updated: updated }),
    ];
    expect(mission(rows("2026-12-09"), "disruption", "priority-assets")).toBe("Cut the Wires");
    expect(mission(rows("2027-07-01"), "disruption", "priority-assets")).toBe("Locate and Deny");
  });

  it("follows a new deck: a mission Wahapedia's card no longer has is not known until its summary is replaced", () => {
    const newCard = card("disruption", [...DECK.disruption.slice(0, 4), "Cut the Wires"]);
    const rows = [...summaries, ...cards.filter((c) => c.heading !== newCard.heading), newCard];
    expect(mission(rows, "disruption", "priority-assets")).toBeUndefined();
    expect(checkPairings(readPairings(rows))).toEqual(["No mission found for Disruption vs Priority Assets"]);
    expect(mission([...rows, summary("disruption", "priority-assets", "Cut the Wires")], "disruption", "priority-assets")).toBe("Cut the Wires");
    expect(mission([...rows, page(43, "Layout A Extract Relic Cut the Wires Priority Assets Disruption")], "disruption", "priority-assets")).toBe("Cut the Wires");
  });
});

describe("isPairingQuestion", () => {
  it.each([
    "what are the disruption matchups to the other dispositions for primary missions", // the question that failed
    "What mission do I play as Disruption into Recon?", "T&H vs PtF", "Which primary does Priority Assets get in the mirror?",
    "What missions do the force dispositions play against each other?", "What are all the primary mission pairings?",
    "What do I play as Disruption into Necrons?", "what mission does take-and-hold get", "What about against recon?\n(Follow-up to: Disruption missions?)",
  ])("yes: %s", (q) => expect(isPairingQuestion(q)).toBe(true));

  it.each([
    "Can my recon squad shoot after falling back?", "Can a unit within 12\" disrupt an action?", "Which missions use secret objectives?",
    "How does Deep Strike work?",
  ])("no: %s", (q) => expect(isPairingQuestion(q)).toBe(false));
});

describe("pairingLines", () => {
  const all = readPairings([...summaries, ...cards]);

  it("lists a named disposition's matchups with both players' missions, or all 15 when none is named", () => {
    const lines = pairingLines(all, ["disruption"]);
    expect(lines).toHaveLength(5);
    expect(lines).toContain("Disruption vs Disruption: both players play Outmanoeuvre");
    expect(lines).toContain("Disruption vs Priority Assets: the Disruption player plays Locate and Deny; the Priority Assets player plays Extract Relic");
    expect(pairingLines(all, [])).toHaveLength(15);
    expect(pairingLines(all, ["disruption", "reconnaissance"])).toHaveLength(9);
  });

  it("goes to /matchup as the missions played now, without citations", () => {
    const prompt = buildMatchupMessage("Hardest matchup for Disruption?", [], pairingLines(all, ["disruption"]));
    expect(prompt).toContain("<missions>\nDisruption vs Disruption: both players play Outmanoeuvre\n");
    expect(buildMatchupMessage("q", [])).not.toContain("<missions>");
  });

  it("says a pairing it couldn't find is not known", () => {
    expect(pairingLines(new Map(), ["disruption"])[0]).toBe("Disruption vs Disruption: both players play not known");
  });
});

describe("retrieve", () => {
  function setup() {
    const store = new MemoryStore();
    const search = new FakeSearch();
    for (const c of [...summaries, ...cards, page(28, "Layout a Delaying Action Punishment Disruption Purge the Foe")]) store.chunks.set(c.id, c);
    // What the search found for the question that failed: the card, and only one of Disruption's summaries.
    search.ruleHits = [{ id: cards[2]!.id, score: 0.8 }, { id: "ri::delaying-action:v1:1:0", score: 0.7 }];
    return { store, search };
  }

  it("gives every pairing of the disposition asked about, each citing a source it was given", async () => {
    const { store, search } = setup();
    const ctx = await retrieve("what are the disruption matchups to the other dispositions for primary missions", search, store);
    expect(ctx.pairings).toHaveLength(5);
    const source = (key: string) => ctx.sources.find((s) => s.key === key)!;
    const line = (vs: string) => ctx.pairings!.find((l) => l.startsWith(`Disruption vs ${vs}:`))!;
    const cited = (l: string) => [...l.matchAll(/\[(S\d+)\]/g)].map((m) => source(m[1]!).docId);
    expect(line("Priority Assets")).toMatch(/Disruption player plays Locate and Deny \[S\d+\]/);
    expect(cited(line("Priority Assets"))).toEqual(["ri::locate-and-deny", "ri::extract-relic"]);
    expect(line("Reconnaissance")).toMatch(/Disruption player plays Smoke and Mirrors \[S\d+\]/);
    expect(cited(line("Purge the Foe"))).toEqual(["companion", "companion"]); // official where it has the pairing
    // Its own missions' summaries come whole, the opponents' cut to the pairing; no chunk twice.
    expect(ctx.sources.find((s) => s.docId === "ri::locate-and-deny")!.text).toContain("made-up scoring");
    expect(ctx.sources.find((s) => s.docId === "ri::extract-relic")!.text).not.toContain("made-up scoring");
    expect(new Set(ctx.sources.map((s) => s.chunkId)).size).toBe(ctx.sources.length);
    const prompt = buildUserMessage("q", ctx);
    expect(prompt).toContain(`<mission_pairings>\n${ctx.pairings!.join("\n")}\n</mission_pairings>`);
  });

  it("gives a mission's pairing when only the mission is named and the search found a summary", async () => {
    const { store, search } = setup();
    search.ruleHits = [{ id: "ri::smoke-and-mirrors:v1:1:0", score: 0.8 }];
    const ctx = await retrieve("When do I play Smoke and Mirrors?", search, store);
    expect(ctx.pairings).toHaveLength(5);
    expect(ctx.pairings!.some((l) => /^Disruption vs Reconnaissance: the Disruption player plays Smoke and Mirrors/.test(l))).toBe(true);
    expect((await retrieve("How do secret objectives work?", search, store)).pairings).toBeUndefined();
  });

  it("keeps the whole text of a layout page the search found", async () => {
    const { store, search } = setup();
    search.ruleHits = [{ id: "companion:v1:28:0", score: 0.8 }];
    const ctx = await retrieve("Disruption vs Purge the Foe layout A: how wide is the gap?", search, store);
    expect(ctx.sources.filter((s) => s.docId === "companion").map((s) => s.text)).toEqual(["28\nAB\nCD\n4\""]);
  });

  it("leaves other questions alone, and answers from the search if the pairings can't be read", async () => {
    const { store, search } = setup();
    expect((await retrieve("How does Deep Strike work?", search, store)).pairings).toBeUndefined();
    store.missionRows = async () => { throw new Error("D1 down"); };
    const ctx = await retrieve("Disruption vs Recon mission?", search, store);
    expect(ctx.pairings).toBeUndefined();
    expect(ctx.sources).toHaveLength(2);
  });
});

describe("missionRows", () => {
  it("reads the live mission summaries, layout pages and disposition cards, and nothing else", async () => {
    const { d1, raw } = sqliteD1();
    const add = (c: ChunkRow, live = true) => {
      raw.prepare(`INSERT OR IGNORE INTO documents (object_id, title, slug, category, file, url, created_at, last_updated, r2_key, sha256, fetched_at, removed_at)
        VALUES (?, ?, '', ?, 'v1', ?, '2026-12-09', '2026-12-09', '', '', '2026-12-09', ?)`).run(c.doc_id, c.title, c.category, c.url, live ? null : "2026-12-10");
      raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, ?, ?, ?, ?)").run(c.id, c.doc_id, c.page, c.heading, c.text, c.doc_version);
    };
    const v1 = { doc_version: "v1" };
    for (const c of summaries.slice(0, 2)) add({ ...c, ...v1 });
    add({ ...summaries[2]!, ...v1 }, false); // its card was taken down
    add({ ...cards[2]!, ...v1 });
    add({ ...page(28, "Layout a Delaying Action Punishment Disruption Purge the Foe"), ...v1 });
    add(page(27, "Layout a Meatgrinder Meatgrinder", { doc_version: "v0" })); // the version before
    add(chunk("core:v1:1:0", { ...v1, page: 1, heading: "Primary missions and layouts" }));
    const ids = (await missionRows(d1)).map((r) => r.id).sort();
    expect(ids).toEqual([summaries[0]!.id, summaries[1]!.id, cards[2]!.id, "companion:v1:28:0"].sort());
  });
});
