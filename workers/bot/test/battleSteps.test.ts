// The steps of a battle in order: a question about redeploying must learn that the first turn isn't decided yet.
import { describe, expect, it } from "vitest";
import { buildUserMessage } from "../src/answer";
import { asksBattleOrder, battleSequenceLines, checkBattleSteps, readBattleSequences } from "../src/battleSteps";
import { retrieve } from "../src/retrieve";
import { battleStepRows, type ChunkRow } from "../src/store";
import { sqliteD1 } from "./d1-sqlite";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

const SETUP = ["Declare Battle Formations", "Deploy Armies", "Redeploy Units", "Determine First Turn", "Resolve Pre-Battle Rules", "Begin the Battle"];
const text = (name: string) => (name === "Determine First Turn" ? "Roll off: the winner takes the first turn." : `About: ${name}`);
const companion = (over: Partial<ChunkRow> = {}, doc = "companion", names = SETUP) =>
  // Two pages, and eleven chunks on the second, so reading order isn't the ids' alphabetical order.
  names.map((name, i) => chunk(`${doc}:v1:${i ? 2 : 1}:${i ? 7 + i : 0}`, {
    page: i ? 2 : 1, heading: `${i + 1} ${name}`, text: text(name), title: "Warhammer Event Companion", category: "event-companions", last_updated: "2026-12-09", ...over,
  }));
const deck = (names = SETUP) => names.map((name, i) => chunk(`wp::mission::deck:v1:1:${i + 7}`, {
  doc_id: "wp::mission::deck", page: 1, heading: `Chapter Approved Battles: ${name}`, text: text(name), title: "Wahapedia: Mission Deck", category: "wahapedia", last_updated: "2026-12-13",
}));
const names = (rows: ChunkRow[]) => readBattleSequences(rows).map((s) => s.steps.map((x) => x.name));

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
    expect(battleSequenceLines(read)[0]).toContain("3. Redeploy Units; 4. Determine First Turn; 5. Resolve Pre-Battle Rules");
  });

  it("counts a step split over two chunks once", () => {
    const rows = deck(["Select Secondary Missions", "Select Secondary Missions", "Determine First Turn"]);
    expect(names(rows)).toEqual([["Select Secondary Missions", "Determine First Turn"]]);
  });

  it("leaves out other events' companions, an order with a step missing and one without the first turn", () => {
    expect(names(companion({ title: "Warhammer Doubles - Event Companion" }))).toEqual([]);
    expect(names(companion().filter((_, i) => i !== 2))).toEqual([]);
    expect(names(deck(SETUP.filter((n) => n !== "Determine First Turn")))).toEqual([]);
  });

  it("reads the newest of two companions", () => {
    const old = companion({ last_updated: "2026-06-01" }, "old", ["Determine First Turn", "Redeploy Units"]);
    expect(names([...old, ...companion()])).toEqual([SETUP]);
  });
});

describe("asksBattleOrder", () => {
  it.each([
    KEEGAN, "Who goes first?", "when do we roll off for first turn", "Do I know who has the 1st turn when I deploy?",
    "are scout moves before or after we find out who's starting?", "Can I use this before the battle?",
  ])("yes: %s", (q) => expect(asksBattleOrder(q, [])).toBe(true));

  it.each(["How does Deep Strike work?", "Does cover stack with Stealth?", "Is my unit within the deployment zone?", "Can I fall back and shoot?"])(
    "no: %s", (q) => expect(asksBattleOrder(q, [])).toBe(false));

  it("yes when the search found a step before the first turn, but not for a later or unrelated one", () => {
    expect(asksBattleOrder("q", [deck()[2]!])).toBe(true);
    expect(asksBattleOrder("q", [companion({ title: "Warhammer Doubles - Event Companion" })[1]!])).toBe(true);
    expect(asksBattleOrder("q", [deck(["End the Battle"])[0]!])).toBe(false);
    expect(asksBattleOrder("q", [chunk("core:v1:1:0", { heading: "Redeploy Units" })])).toBe(false);
  });
});

describe("retrieve", () => {
  it("gives Keegan's question the order and the first turn step the search missed, each list citing its own", async () => {
    const [c, d] = [companion(), deck()];
    const { store, search } = setup([...c, ...d], [d[2]!.id, c[2]!.id]);
    const ctx = await retrieve(KEEGAN, search, store);
    const key = (id: string) => ctx.sources.find((s) => s.chunkId === id)!.key;
    expect(ctx.battleSequence).toHaveLength(2);
    expect(ctx.battleSequence![0]).toContain(`Event Companion [${key(c[3]!.id)}]:`);
    expect(ctx.battleSequence![1]).toContain(`Wahapedia [${key(d[3]!.id)}]:`);
    expect(new Set(ctx.sources.map((s) => s.key)).size).toBe(ctx.sources.length);
    const prompt = buildUserMessage(KEEGAN, ctx);
    expect(prompt).toContain(`<battle_sequence>\n${ctx.battleSequence!.join("\n")}\n</battle_sequence>`);
    expect(prompt).toContain("Roll off: the winner takes the first turn.");
  });

  it("lists a first turn step the search did find only once", async () => {
    const c = companion();
    const { store, search } = setup(c, [c[3]!.id]);
    const ctx = await retrieve("Who goes first?", search, store);
    expect(ctx.sources.filter((s) => s.chunkId === c[3]!.id)).toHaveLength(1);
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
    const swapped = ["Declare Battle Formations", "Deploy Armies", "Determine First Turn", "Redeploy Units", "Resolve Pre-Battle Rules"];
    expect(checkBattleSteps([...companion(), ...deck(swapped)])).toHaveLength(1);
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
    add({ ...companion(v1)[4]!, id: "companion:v1:9:0", heading: "Layout a" });
    add(companion(v1, "gone")[0]!, false);
    add(chunk("core:v1:1:0", { ...v1, page: 1, heading: "01.01 Rounds" }));
    expect((await battleStepRows(d1)).map((r) => r.id).sort()).toEqual([c.id, d.id].sort());
  });
});
