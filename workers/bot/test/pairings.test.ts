// Asked for Disruption's missions against each disposition (December 2026), the bot guessed two from the order of the
// card and swapped them. Pairings are now looked up: Event Companion first, then Rapid Ingress.
import { describe, expect, it } from "vitest";
import { buildUserMessage } from "../src/answer";
import { buildMatchupMessage } from "../src/matchup";
import type { Disposition } from "../src/matchupNotes";
import { checkPairings, DISPOSITION_NAMES, pairingLines, pairingQuestion, readPairings } from "../src/pairings";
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
    expect(checkPairings([...summaries, ...cards])).toEqual([]);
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
    expect(checkPairings(rows)).toEqual([]);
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
    expect(checkPairings(rows)).toEqual([]);
  });

  it("drops a companion page from an older deck, but not one Wahapedia is behind", () => {
    const wires = { ...summary("disruption", "priority-assets", "Cut the Wires"), last_updated: "2027-06-10" };
    const newCard = card("disruption", [...DECK.disruption.slice(0, 4), "Cut the Wires"]);
    const oldPage = page(43, "Layout A Extract Relic Locate and Deny Priority Assets Disruption");
    // The old summary and page are still live beside the new deck's.
    const old = [...summaries, wires, ...cards.filter((c) => c.heading !== newCard.heading), newCard, oldPage];
    expect(readPairings(old).get("disruption|priority-assets")).toMatchObject({ mission: "Cut the Wires", official: false });
    // The page and the newest summary have the new deck; Wahapedia's card doesn't yet.
    const ahead = [...summaries, wires, ...cards, page(43, "Layout A Extract Relic Cut the Wires Priority Assets Disruption")];
    expect(readPairings(ahead).get("disruption|priority-assets")).toMatchObject({ mission: "Cut the Wires", official: true });
  });

  it("isn't fooled by an old summary edited after the new deck's", () => {
    const newCard = card("disruption", [...DECK.disruption.slice(0, 4), "Cut the Wires"]);
    const rows = (oldDate: string) => [
      ...summaries.map((s) => (s.doc_id === "ri::locate-and-deny" ? { ...s, last_updated: oldDate } : s)),
      { ...summary("disruption", "priority-assets", "Cut the Wires"), last_updated: "2027-06-10" },
      ...cards.filter((c) => c.heading !== newCard.heading), newCard,
      page(43, "Layout A Extract Relic Locate and Deny Priority Assets Disruption"),
    ];
    for (const date of ["2026-11-28", "2027-06-10", "2027-07-01"]) expect(mission(rows(date), "disruption", "priority-assets")).toBe("Cut the Wires");
    expect(checkPairings(rows("2027-06-10"))).toHaveLength(1);
  });

  it("doesn't read another format's companion, or attach a summary that names another opponent", () => {
    const heading = "Layout A Extract Relic Smoke and Mirrors Priority Assets Disruption";
    const doubles = page(43, heading, { doc_id: "doubles", title: "Warhammer Doubles - Event Companion", last_updated: "2027-01-01" });
    expect(readPairings([...summaries, doubles]).get("disruption|priority-assets")).toMatchObject({ mission: "Locate and Deny", official: false });
    expect(readPairings([...summaries, page(43, heading)]).get("disruption|priority-assets")).toMatchObject({ official: true, summary: undefined });
  });

  it("gives a mission two summaries claim to the newest one's opponent only", () => {
    const rows = [
      ...summaries.filter((s) => s.doc_id !== "ri::smoke-and-mirrors"),
      { ...summary("disruption", "reconnaissance", "Locate and Deny"), id: "new", last_updated: "2027-01-01" },
    ];
    expect(mission(rows, "disruption", "reconnaissance")).toBe("Locate and Deny");
    expect(mission(rows, "disruption", "priority-assets")).toBeUndefined();
  });

  it("flags a mission that only the page and an old summary still have", () => {
    const newCard = card("disruption", [...DECK.disruption.slice(0, 4), "Cut the Wires"]);
    const rows = [...summaries, ...cards.filter((c) => c.heading !== newCard.heading), newCard, page(43, "Layout A Extract Relic Locate and Deny Priority Assets Disruption")];
    expect(checkPairings(rows)).toEqual(["The mission for Disruption vs Priority Assets isn't on Wahapedia's card"]);
  });

  it("flags a page naming a mission no other source has yet, but not a heading cut short", () => {
    const cut = page(49, "Force Disposition Mission Force Disposition Mission Layout a Vanguard Operation Search and Scour Priority Assets Reconn…");
    const rows = [...summaries, ...cards, cut, page(22, "Take and Hold vs Force Disposition Mission Layout a Secure Asset Inescapable Dominion Priorit…"), page(21, "Reconnaissance Layout C")];
    expect(checkPairings(rows)).toEqual([]);
    expect(checkPairings([...rows, page(43, "Layout A Extract Relic Cut the Wires Priority Assets Disruption")])).toEqual(["Event Companion page 43 names a mission no other source has"]);
  });

  it("flags a summary that disagrees with Games Workshop's page, which still wins", () => {
    const rows = [...summaries, page(43, "Layout A Extract Relic Smoke and Mirrors Priority Assets Disruption")];
    expect(mission(rows, "disruption", "priority-assets")).toBe("Smoke and Mirrors");
    expect(checkPairings(rows)).toEqual([
      "No mission found for Disruption vs Reconnaissance",
      "The newest summary for Disruption vs Priority Assets names another mission than the source used",
    ]);
  });

  it("follows a new deck: a mission Wahapedia's card no longer has is not known until its summary is replaced", () => {
    const newCard = card("disruption", [...DECK.disruption.slice(0, 4), "Cut the Wires"]);
    const rows = [...summaries, ...cards.filter((c) => c.heading !== newCard.heading), newCard];
    expect(mission(rows, "disruption", "priority-assets")).toBeUndefined();
    expect(checkPairings(rows)).toEqual(["No mission found for Disruption vs Priority Assets"]);
    expect(mission([...rows, summary("disruption", "priority-assets", "Cut the Wires")], "disruption", "priority-assets")).toBe("Cut the Wires");
    expect(mission([...rows, page(43, "Layout A Extract Relic Cut the Wires Priority Assets Disruption")], "disruption", "priority-assets")).toBe("Cut the Wires");
  });
});

describe("pairingQuestion", () => {
  const all = readPairings([...summaries, ...cards]);
  it.each<[string, Disposition[]]>([
    ["what are the disruption matchups to the other dispositions for primary missions", ["disruption"]], // the question that failed
    ["What mission do I play as Disruption into Recon?", ["disruption", "reconnaissance"]],
    ["What do I play as Recon into Purge?", ["purge-the-foe", "reconnaissance"]],
    ["PA into Recon, what do I play?", ["priority-assets", "reconnaissance"]],
    ["What Do I Play As Disruption Into Recon", ["disruption", "reconnaissance"]],
    ["Disruption Player vs Priority Assets Player", ["disruption", "priority-assets"]],
    ["What do I play as Disruption Necrons?", ["disruption"]],
    ["Disruption Orks vs Priority Assets Necrons", ["disruption", "priority-assets"]],
    ["How does the Purge and Secure mission score?", ["take-and-hold"]],
    ["Recon vs recon?", ["reconnaissance"]],
    ["PA into PA", ["priority-assets"]],
    ["T&H vs PtF", ["take-and-hold", "purge-the-foe"]],
    ["What do I play against Priority Assets?", ["priority-assets"]],
    ["What does Take & Hold play against Purge?", ["take-and-hold", "purge-the-foe"]],
    ["T&H into PA what do I play", ["take-and-hold", "priority-assets"]],
    ["what mission does take-and-hold get", ["take-and-hold"]],
    ["What do I play as Disruption into Necrons?", ["disruption"]],
    ["What missions do the force dispositions play against each other?", []],
    ["What are all the primary mission pairings?", []],
    ["Show me every mission matchup", []],
    ["What are the primary missions for each match-up?", []],
    ["When do I play 'Smoke and Mirrors'?", ["disruption"]],
    ["Who is Destroyers Wrath for?", ["purge-the-foe"]],
    ["What matchup is Sabotage for?", ["priority-assets"]],
    ["What about against recon?\n(Follow-up to: Disruption missions?)", ["disruption", "reconnaissance"]],
  ])("yes: %s", (q, named) => expect(pairingQuestion(q, all)).toEqual(named));

  it.each([
    "Can my recon squad shoot after falling back?", "Can my recon unit disrupt an enemy action?", "Do paired blades on my recon squad fight twice?",
    "Which missions use secret objectives?", "Can I sabotage a terrain feature?", "Does purge soulstones work twice?", "How does Deep Strike work?",
    "Can I use the Unstoppable Force stratagem on a unit that fell back?", "Does Disruption Bombardment work against vehicles?",
    "Which detachments are Disruption and Purge the Foe?", "Which detachments have the Disruption disposition?",
    "Can I play the Unstoppable Force stratagem in my opponent's turn?", "Can my primary weapon disrupt a psyker?",
  ])("no: %s", (q) => expect(pairingQuestion(q, all)).toBeNull());
});

describe("pairingLines", () => {
  const all = readPairings([...summaries, ...cards]);

  it("lists all 15 matchups with both players' missions", () => {
    const lines = pairingLines(all);
    expect(lines).toHaveLength(15);
    expect(lines).toContain("Disruption vs Disruption, both players: Outmanoeuvre");
    expect(lines).toContain("Disruption vs Priority Assets: the Disruption player plays Locate and Deny; the Priority Assets player plays Extract Relic");
  });

  it("goes to /matchup as the missions played now, without citations", () => {
    const prompt = buildMatchupMessage("Hardest matchup for Disruption?", [], pairingLines(all));
    expect(prompt).toContain("<missions>\nTake and Hold vs Take and Hold, both players: Battlefield Dominance\n");
    expect(buildMatchupMessage("q", [])).not.toContain("<missions>");
  });

  it("says a pairing it couldn't find is not known", () => {
    expect(pairingLines(new Map())[0]).toBe("Take and Hold vs Take and Hold, both players: not known");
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
    expect(ctx.pairings).toHaveLength(15);
    const source = (key: string) => ctx.sources.find((s) => s.key === key)!;
    const line = (vs: string) => ctx.pairings!.find((l) => l.includes("Disruption") && l.includes(vs))!;
    const cited = (l: string) => [...l.matchAll(/\[(S\d+)\]/g)].map((m) => source(m[1]!).docId);
    expect(line("Priority Assets")).toMatch(/Disruption player plays Locate and Deny \[S\d+\]/);
    expect(cited(line("Priority Assets"))).toEqual(["ri::locate-and-deny", "ri::extract-relic"]);
    expect(line("Reconnaissance")).toMatch(/Disruption player plays Smoke and Mirrors \[S\d+\]/);
    expect(cited(line("Purge the Foe"))).toEqual(["companion", "companion"]); // official where it has the pairing
    expect(ctx.pairings!.join(" ")).not.toContain("[undefined]");
    // Its own missions' summaries come whole, the opponents' cut to the pairing; no chunk twice.
    expect(ctx.sources.find((s) => s.docId === "ri::locate-and-deny")!.text).toContain("made-up scoring");
    expect(ctx.sources.find((s) => s.docId === "ri::extract-relic")!.text).not.toContain("made-up scoring");
    expect(new Set(ctx.sources.map((s) => s.chunkId)).size).toBe(ctx.sources.length);
    const prompt = buildUserMessage("q", ctx);
    expect(prompt).toContain(`<mission_pairings>\n${ctx.pairings!.join("\n")}\n</mission_pairings>`);
  });

  it("adds how a mission scores even when its pairing is official", async () => {
    const { store, search } = setup();
    search.ruleHits = [];
    const ctx = await retrieve("What do I play as Disruption into Purge the Foe, and how does it score?", search, store);
    const whole = ctx.sources.filter((s) => s.text.includes("made-up scoring")).map((s) => s.docId);
    expect(whole.sort()).toEqual(["ri::delaying-action", "ri::punishment"]);
  });

  it("adds how the missions played against a disposition score when it is the one faced", async () => {
    const { store, search } = setup();
    search.ruleHits = [];
    const whole = async (q: string) =>
      (await retrieve(q, search, store)).sources.filter((s) => s.text.includes("made-up scoring")).map((s) => s.docId).sort();
    const against = ["ri::destroyer-s-wrath", "ri::inescapable-dominion", "ri::locate-and-deny", "ri::sabotage", "ri::search-and-scour"];
    expect(await whole("What do I play against Priority Assets, and how does it score?")).toEqual(against);
    expect(await whole("What missions into PA?")).toEqual(against);
    expect(await whole("My opponent is Priority Assets, what mission do I play?")).toEqual(against);
    expect(await whole("What do Priority Assets play against Necrons?")).toContain("ri::vital-link");
  });

  it("sends no table when no pairing can be read, so what the search found still counts", async () => {
    const { store, search } = setup();
    for (const [id, c] of store.chunks) store.chunks.set(id, { ...c, heading: null, text: c.text.replace("·", "–") });
    expect((await retrieve("What mission does Disruption play vs Reconnaissance?", search, store)).pairings).toBeUndefined();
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
