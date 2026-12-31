// The steps of a battle in order: a question about redeploying must learn that the first turn isn't decided yet.
import { describe, expect, it } from "vitest";
import { buildUserMessage } from "../src/answer";
import { asksBattleOrder, battleSequenceLines, checkBattleSteps, readBattleSequences, stepChunks } from "../src/battleSteps";
import { retrieve } from "../src/retrieve";
import { battleStepRows, type ChunkRow } from "../src/store";
import { sqliteD1 } from "./d1-sqlite";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

const SETUP = ["Determine Attacker and Defender", "Select Secondary Missions", "Declare Battle Formations", "Deploy Armies", "Redeploy Units", "Determine First Turn", "Resolve Pre-Battle Rules", "Begin the Battle"];
const text = (name: string) => (name === "Determine First Turn" ? "Roll off: the winner takes the first turn." : `About: ${name}`);
const companion = (over: Partial<ChunkRow> = {}, doc = "companion", names = SETUP) =>
  // Two pages, and eleven chunks on the second, so reading order isn't the ids' alphabetical order.
  names.map((name, i) => chunk(`${doc}:v1:${i ? 2 : 1}:${i ? 7 + i : 0}`, {
    page: i ? 2 : 1, heading: `${i + 1} ${name}`, text: text(name), title: "Warhammer Event Companion", category: "event-companions", last_updated: "2026-12-09", ...over,
  }));
const deck = (names = SETUP) => names.map((name, i) => chunk(`wp::mission::deck:v1:1:${i + 7}`, {
  doc_id: "wp::mission::deck", page: 1, heading: `Chapter Approved Battles: ${name}`, text: text(name), title: "Wahapedia: Mission Deck", category: "wahapedia", last_updated: "2026-12-13",
}));
const names = (rows: ChunkRow[]) => readBattleSequences(rows).filter((s) => s.steps.length).map((s) => s.steps.map((x) => x.name));

const KEEGAN = "for enhancements that let you redeploy units including into reserves after both players have deployed, does that happen before or after you know who is going first?";

function setup(rows: ChunkRow[], hits: string[]) {
  const store = new MemoryStore();
  for (const c of rows) store.chunks.set(c.id, c);
  const search = new FakeSearch();
  search.ruleHits = hits.map((id, i) => ({ id, score: 0.8 - i * 0.01 }));
  return { store, search };
}

describe("readBattleSequences", () => {
  it("reads both sources in order, official first, whatever order the rows come in", () => {
    const read = readBattleSequences([...deck(), ...companion()].reverse());
    expect(read.map((s) => s.official)).toEqual([true, false]);
    expect(read.map((s) => s.steps.map((x) => x.name))).toEqual([SETUP, SETUP]);
    expect(battleSequenceLines(read)[0]).toContain("5. Redeploy Units; 6. Determine First Turn; 7. Resolve Pre-Battle Rules");
  });

  it("counts a step split over two chunks once, and an FAQ box not at all", () => {
    const rows = deck([...SETUP.slice(0, 2), "Select Secondary Missions", "FAQ", ...SETUP.slice(2)]);
    expect(names(rows)).toEqual([SETUP]);
  });

  it("leaves out an order with a step missing, and one without the first turn or the battle's start", () => {
    expect(names(companion().filter((_, i) => i !== 2))).toEqual([]);
    expect(names(deck(SETUP.filter((n) => n !== "Determine First Turn")))).toEqual([]);
    expect(names(companion().slice(0, -1))).toEqual([]);
  });

  it("isn't thrown off by another numbered heading in the companion", () => {
    const stray = chunk("companion:v1:9:0", { page: 9, heading: "2 Player Teams", title: "Warhammer Event Companion", category: "event-companions", last_updated: "2026-12-09" });
    expect(names([...companion(), stray])).toEqual([SETUP]);
    expect(names([...companion(), { ...stray, heading: "9 Player Etiquette" }])).toEqual([SETUP]);
    // One right in the middle of the steps, too.
    const spaced = companion().map((c) => ({ ...c, id: c.id.replace(/(\d+)$/, (n) => String(Number(n) * 2)) }));
    expect(names([...spaced, { ...stray, id: "companion:v1:2:21", page: 2, heading: "1 Roll Off" }])).toEqual([SETUP]);
    const days = { ...stray, id: "companion:v1:1:0", page: 1, heading: "1 Day Events" };
    const later = companion().map((c) => ({ ...c, id: c.id.replace(/:(\d):/, (_, p) => `:${Number(p) + 1}:`), page: c.page + 1 }));
    expect(names([days, ...later])).toEqual([SETUP]);
  });

  it("reads another event's companion only when the question names the event", () => {
    const rows = [...companion(), ...companion({ title: "Warhammer Doubles - Event Companion" }, "doubles")];
    expect(readBattleSequences(rows, "who goes first?").map((s) => s.from)).toEqual(["Warhammer Events (Games Workshop's Event Companion)"]);
    expect(readBattleSequences(rows, "In a double event, who goes first?")[1]!.from).toBe("Warhammer Doubles events (Games Workshop's Doubles Event Companion)");
    expect(readBattleSequences(rows, "My team has a double-shot gun, who goes first?")).toHaveLength(1);
    expect(stepChunks(readBattleSequences([...rows, ...deck()], "At Doubles, who deploys first?")).filter((c) => c.heading!.endsWith("Deploy Armies")).map((c) => c.doc_id)).toEqual(["doubles"]);
    const broken = readBattleSequences(rows.filter((c) => c.id !== rows.at(-3)!.id), "At a Doubles event, who goes first?");
    expect(battleSequenceLines(broken)[1]).toBe("Warhammer Doubles events (Games Workshop's Doubles Event Companion): the order couldn't be read");
  });

  it("reads the newest of two companions, and none when that one can't be read", () => {
    const old = companion({ last_updated: "2026-06-01" }, "old", [...SETUP].reverse());
    expect(names([...old, ...companion()])).toEqual([SETUP]);
    expect(names([...old, ...companion().filter((_, i) => i !== 2)])).toEqual([]);
    // Beside a deck that can be read, the companion that can't be is named, so the answer can say so.
    expect(battleSequenceLines(readBattleSequences([...companion().filter((_, i) => i !== 2), ...deck()]))[0]).toMatch(/couldn't be read$/);
    const pack = chunk("pack:v1:1:0", { page: 1, heading: "1 Terrain", title: "Warhammer Event Terrain Pack", category: "event-companions", last_updated: "2027-01-01" });
    expect(names([...companion(), pack])).toEqual([SETUP]);
  });
});

describe("asksBattleOrder", () => {
  it.each([
    KEEGAN, "Who goes first?", "when do we roll off for first turn", "Do I know who has the 1st turn when I deploy?",
    "are scout moves before or after we find out who's starting?", "Can I use this before the battle?",
    "Do we choose reserves before or after rolling for turn 1?", "Who gets T1?",
    "When do Scouts happen?", "Who sets up first?", "Am I first or second?", "Do we roll to see who goes?", "When do I set up my army?", "When is the first-turn roll made?", "Do I know if I'm the attacker before picking secondaries?", "when do infiltrators set up?", "When do Strategic Reserves get declared?",
  ])("yes: %s", (q) => expect(asksBattleOrder(q, [])).toBe(true));

  it.each(["How does Deep Strike work?", "Does cover stack with Stealth?", "Is my unit within the deployment zone?", "Can I fall back and shoot?", "What is the save of a Scout Sentinel?"])(
    "no: %s", (q) => expect(asksBattleOrder(q, [])).toBe(false));

  it("yes when the search found a step before the first turn, but not for a later or unrelated one", () => {
    expect(asksBattleOrder("q", [deck()[4]!])).toBe(true);
    expect(asksBattleOrder("q", [companion({ title: "Warhammer Doubles - Event Companion" })[3]!])).toBe(true);
    expect(asksBattleOrder("q", [deck(["End the Battle"])[0]!])).toBe(false);
    expect(asksBattleOrder("q", [chunk("core:v1:1:0", { heading: "Redeploy Units" })])).toBe(false);
  });
});

describe("retrieve", () => {
  it("gives Keegan's question the order and the first turn step the search missed, each list citing its own", async () => {
    const [c, d] = [companion(), deck()];
    const { store, search } = setup([...c, ...d], [d[4]!.id, c[4]!.id]);
    const ctx = await retrieve(KEEGAN, search, store);
    const key = (id: string) => ctx.sources.find((s) => s.chunkId === id)!.key;
    expect(ctx.battleSequence).toHaveLength(2);
    expect(ctx.sources.slice(0, 2).map((s) => s.chunkId)).toEqual([d[4]!.id, c[4]!.id]); // what the search found comes first
    expect(ctx.battleSequence![0]).toContain(`Event Companion) [${key(c[5]!.id)}]:`);
    expect(ctx.battleSequence![1]).toContain(`Wahapedia) [${key(d[5]!.id)}]:`);
    expect(new Set(ctx.sources.map((s) => s.key)).size).toBe(ctx.sources.length);
    // And what the deck's other steps say, like who deploys first.
    expect(ctx.sources.map((s) => s.chunkId)).toEqual(expect.arrayContaining(d.slice(2, 7).map((x) => x.id)));
    const prompt = buildUserMessage(KEEGAN, ctx);
    expect(prompt).toContain(`<battle_sequence>\n${ctx.battleSequence!.join("\n")}\n</battle_sequence>`);
    expect(prompt).toContain("Roll off: the winner takes the first turn.");
  });

  it("lists a first turn step the search did find only once", async () => {
    const c = companion();
    const { store, search } = setup(c, [c[5]!.id]);
    const ctx = await retrieve("Who goes first?", search, store);
    expect(ctx.sources.filter((s) => s.chunkId === c[5]!.id)).toHaveLength(1);
    expect(ctx.battleSequence![0]).toContain("[S1]");
  });

  it("leaves other questions alone, and answers from the search if the steps can't be read", async () => {
    const rule = chunk("core:v1:5:0", { heading: "24.09 Deep Strike" });
    const { store, search } = setup([rule, ...companion()], [rule.id]);
    expect((await retrieve("How does Deep Strike work?", search, store)).battleSequence).toBeUndefined();
    store.battleStepRows = async () => { throw new Error("D1 down"); };
    const ctx = await retrieve("Who goes first?", search, store);
    expect(ctx.battleSequence).toBeUndefined();
    expect(ctx.sources.map((s) => s.chunkId)).toEqual([rule.id]);
  });
});

describe("checkBattleSteps", () => {
  it("passes the live shape, and reports a source that can't be read or a different order", () => {
    expect(checkBattleSteps([...companion(), ...deck()])).toEqual([]);
    expect(checkBattleSteps(deck())).toEqual(["The Event Companion's battle steps can't be read"]);
    const swapped = SETUP.map((n, i) => (i === 4 ? SETUP[5]! : i === 5 ? SETUP[4]! : n));
    expect(checkBattleSteps([...companion(), ...deck(swapped)])).toHaveLength(1);
    expect(checkBattleSteps([...companion(), ...deck(SETUP.filter((n) => n !== "Select Secondary Missions"))])).toHaveLength(1);
  });
});

describe("battleStepRows", () => {
  it("reads the live companions' numbered steps and the mission deck's, and nothing else", async () => {
    const { d1, raw } = sqliteD1();
    const add = (c: ChunkRow, live = true) => {
      raw.prepare(`INSERT OR IGNORE INTO documents (object_id, title, slug, category, file, url, created_at, last_updated, r2_key, sha256, fetched_at, removed_at)
        VALUES (?, ?, '', ?, 'v1', ?, '2026-12-09', '2026-12-09', '', '', '2026-12-09', ?)`).run(c.doc_id, c.title, c.category, c.url, live ? null : "2026-12-10");
      raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, ?, ?, ?, ?)").run(c.id, c.doc_id, c.page, c.heading, c.text, c.doc_version);
    };
    const v1 = { doc_version: "v1" };
    const [c, d] = [companion(v1)[2]!, { ...deck()[2]!, ...v1 }];
    add(c);
    add(d);
    add({ ...companion(v1)[3]!, id: "companion:v0:2:10", doc_version: "v0" }); // the version before
    add({ ...companion(v1)[4]!, id: "companion:v1:9:0", page: 9, heading: "Layout a" });
    add(companion(v1, "gone")[0]!, false);
    add({ ...companion(v1, "unnumbered")[1]!, id: "unnumbered:v1:4:0", page: 4, heading: "Redeploy Units" }); // no numbers, but it is there
    add(chunk("core:v1:1:0", { ...v1, page: 1, heading: "01.01 Rounds" }));
    expect((await battleStepRows(d1)).map((r) => r.id).sort()).toEqual([c.id, d.id, "unnumbered:v1:4:0"].sort());
  });
});
