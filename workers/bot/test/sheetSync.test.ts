import { describe, expect, it } from "vitest";
import { d1MemberStore, type Who } from "../src/members";
import { mergeSheet, SHEET_TIDBIT_SQL, SNAPSHOT_SQL, TWO_WAY_SQL, type MergeResult } from "../src/sheetSync";
import { sqliteD1 } from "./d1-sqlite";

const ALEX: Who = { id: "100000000000000002", username: "standish", nick: "Standish (Alex): Fascist 2" };
const OPPS: Who = { id: "100000000000000003", username: "opps", nick: "Opps (Keegan)" };
const GONE: Who = { id: "100000000000000004", username: "gone" };
const HEADER = ["Discord ID", "Username", "Server name", "Real name", "Armies", "Tidbit 1", "Tidbit 2", "Notes (not used by the bot)"];

function setup() {
  const { d1, raw } = sqliteD1();
  return { raw, members: d1MemberStore(d1) };
}
type F = ReturnType<typeof setup>;

/** What Google Sheets does with the plan: insert columns, then write the non-null cells (an apostrophe keeps text as typed). */
function applyToSheet(grid: string[][], r: MergeResult): string[][] {
  let out = grid.map((row) => [...row]);
  if (r.insertColumns) {
    const { at, count } = r.insertColumns;
    out = out.map((row) => (row.length > at ? [...row.slice(0, at), ...Array(count).fill(""), ...row.slice(at)] : row));
  }
  r.writes.forEach((row, ri) => row.forEach((v, ci) => {
    if (v === null) return;
    while (out.length <= ri) out.push([]);
    while (out[ri]!.length <= ci) out[ri]!.push("");
    out[ri]![ci] = v.replace(/^'/, "");
  }));
  const width = out[0]!.length;
  return out.map((row) => [...row, ...Array(Math.max(0, width - row.length)).fill("")]);
}

/** One full sync: snapshot, merge, write the sheet, then D1. Returns the sheet afterwards. */
async function sync(f: F, grid: string[][], now: string): Promise<{ sheet: string[][]; result: MergeResult }> {
  const snap = JSON.parse((f.raw.prepare(SNAPSHOT_SQL).get() as { snapshot: string }).snapshot);
  const result = await mergeSheet(grid, snap);
  expect(result.errors).toEqual([]);
  const sheet = applyToSheet(grid, result);
  for (const sql of TWO_WAY_SQL) f.raw.prepare(sql).run(JSON.stringify(result.plan), now);
  for (const sql of SHEET_TIDBIT_SQL) f.raw.prepare(sql).run(JSON.stringify(result.rows), now);
  return { sheet, result };
}

const rowOf = (sheet: string[][], id: string) => sheet.find((r) => r[0] === id)!;
const tidbitsOf = async (f: F, id: string) => (await f.members.get(id))!.tidbits.map((t) => t.text);

describe("two-way sheet sync", () => {
  it("adds missing members with everything the bot has, and copies sheet edits back", async () => {
    const f = setup();
    await f.members.syncServer([ALEX, OPPS], "t0");
    await f.members.addTidbit(OPPS, "plays three armies badly", "self", OPPS.id, "t0");
    await f.members.setArmies(OPPS, "Tyranids", "self", "t0");
    const grid = [HEADER, [ALEX.id, "standish", "old", "Alexander", "Custodes", "can play high", "", ""]];

    let { sheet } = await sync(f, grid, "t1");
    expect(rowOf(sheet, OPPS.id).slice(0, 7)).toEqual([OPPS.id, "opps", "Opps (Keegan)", "Keegan", "Tyranids", "plays three armies badly", ""]);
    // The sheet's name and armies win over brackets on a first sync; Server name is refreshed from Discord.
    expect(rowOf(sheet, ALEX.id).slice(0, 6)).toEqual([ALEX.id, "standish", "Standish (Alex): Fascist 2", "Alexander", "Custodes", "can play high"]);
    expect(await f.members.get(ALEX.id)).toMatchObject({ realName: "Alexander", armies: "Custodes" });
    expect(await tidbitsOf(f, ALEX.id)).toEqual(["can play high"]);

    // A second sync with nothing changed writes nothing.
    const again = await sync(f, sheet, "t2");
    expect(again.result.writes.flat().filter((c) => c !== null)).toEqual([]);
    expect(again.result.plan.fields).toEqual([]);

    // The admin edits the sheet; the member edits in Discord. Each change crosses over.
    rowOf(sheet, ALEX.id)[3] = "Alex";
    rowOf(sheet, ALEX.id)[4] = "Custodes, Imperial Knights";
    await f.members.setRealName(OPPS, "Keegs", "self", "t3");
    ({ sheet } = await sync(f, sheet, "t4"));
    expect(await f.members.get(ALEX.id)).toMatchObject({ realName: "Alex", armies: "Custodes, Imperial Knights" });
    expect(rowOf(sheet, OPPS.id)[3]).toBe("Keegs");
  });

  it("lets a bot-side change win when only the bot changed, and the sheet when both did", async () => {
    const f = setup();
    await f.members.syncServer([ALEX], "t0");
    let { sheet } = await sync(f, [HEADER], "t1");
    await f.members.setRealName(ALEX, "Al", "admin", "t2");
    ({ sheet } = await sync(f, sheet, "t3"));
    expect(rowOf(sheet, ALEX.id)[3]).toBe("Al");
    // Both changed: the sheet wins, unless the member set it themselves.
    await f.members.setRealName(ALEX, "Alexandra", "admin", "t4");
    rowOf(sheet, ALEX.id)[3] = "Lex";
    ({ sheet } = await sync(f, sheet, "t5"));
    expect((await f.members.get(ALEX.id))?.realName).toBe("Lex");
    await f.members.setRealName(ALEX, "Mine", "self", "t6");
    rowOf(sheet, ALEX.id)[3] = "Not yours";
    ({ sheet } = await sync(f, sheet, "t7"));
    expect((await f.members.get(ALEX.id))?.realName).toBe("Mine");
    expect(rowOf(sheet, ALEX.id)[3]).toBe("Mine");
  });

  it("an empty cell is refilled, and none clears a name for good, despite the brackets in the server name", async () => {
    const f = setup();
    await f.members.syncServer([ALEX], "t0");
    await f.members.setArmies(ALEX, "Orks", "admin", "t0");
    let { sheet } = await sync(f, [HEADER], "t1");
    rowOf(sheet, ALEX.id)[3] = "";
    rowOf(sheet, ALEX.id)[4] = "";
    ({ sheet } = await sync(f, sheet, "t1b"));
    expect(rowOf(sheet, ALEX.id).slice(3, 5)).toEqual(["Alex", "Orks"]);
    rowOf(sheet, ALEX.id)[3] = "None";
    ({ sheet } = await sync(f, sheet, "t2"));
    await f.members.syncServer([ALEX], "t3");
    expect((await f.members.get(ALEX.id))?.realName).toBeNull();
    ({ sheet } = await sync(f, sheet, "t4"));
    expect(rowOf(sheet, ALEX.id)[3]).toBe("");
  });

  it("copies Discord tidbits once, and deleting one from the sheet deletes it from the bot", async () => {
    const f = setup();
    await f.members.syncServer([ALEX], "t0");
    await f.members.addTidbit(ALEX, "one", "self", ALEX.id, "t0");
    await f.members.addTidbit(ALEX, "two", "admin", "x", "t0");
    await f.members.addTidbit(ALEX, "=HYPERLINK(\"x\")", "self", ALEX.id, "t0");
    const first = await sync(f, [HEADER, [ALEX.id, "", "", "", "", "from sheet", "", ""]], "t1");
    let sheet = first.sheet;
    // Two Tidbit columns weren't enough, so two were added before Notes.
    expect(first.result.insertColumns).toEqual({ at: 7, count: 2 });
    expect(sheet[0]).toEqual([...HEADER.slice(0, 7), "Tidbit 3", "Tidbit 4", HEADER[7]]);
    expect(rowOf(sheet, ALEX.id).slice(5, 9)).toEqual(["from sheet", "one", "two", '=HYPERLINK("x")']);
    // Text goes in with an apostrophe, so a formula stays text.
    expect(first.result.writes[1]![8]).toBe("'=HYPERLINK(\"x\")");

    // The admin deletes "one" from the sheet; the member removes "from sheet" in Discord.
    rowOf(sheet, ALEX.id)[6] = "";
    const fromSheet = (await f.members.get(ALEX.id))!.tidbits.find((t) => t.text === "from sheet")!;
    await f.members.removeTidbit(ALEX.id, fromSheet.id, "t2");
    ({ sheet } = await sync(f, sheet, "t3"));
    expect(await tidbitsOf(f, ALEX.id)).toEqual(["two", '=HYPERLINK("x")']);
    expect(rowOf(sheet, ALEX.id).slice(5, 9)).toEqual(["two", '=HYPERLINK("x")', "", ""]);
    // The admin can type a deleted one back in; a tidbit the member removed stays cleared.
    rowOf(sheet, ALEX.id)[7] = "one";
    rowOf(sheet, ALEX.id)[8] = "from sheet";
    ({ sheet } = await sync(f, sheet, "t4"));
    expect(await tidbitsOf(f, ALEX.id)).toEqual(["two", '=HYPERLINK("x")', "one"]);
    expect(rowOf(sheet, ALEX.id).slice(5, 9)).toEqual(["two", '=HYPERLINK("x")', "one", ""]);
  });

  it("a deleted row comes back whole instead of deleting anything", async () => {
    const f = setup();
    await f.members.syncServer([ALEX], "t0");
    await f.members.addTidbit(ALEX, "mine", "self", ALEX.id, "t0");
    const { sheet } = await sync(f, [HEADER, [ALEX.id, "", "", "Alex", "Orks", "admin's", "", ""]], "t1");
    const { sheet: back } = await sync(f, [sheet[0]!], "t2");
    expect(rowOf(back, ALEX.id).slice(3, 7)).toEqual(["Alex", "Orks", "mine", "admin's"]);
    expect(await tidbitsOf(f, ALEX.id)).toEqual(["mine", "admin's"]);
  });

  it("clears a wiped member's cells and never adds wiped members as rows", async () => {
    const f = setup();
    await f.members.syncServer([ALEX, GONE], "t0");
    await f.members.forget(GONE.id, "t0");
    await f.members.forget(ALEX.id, "t0");
    const { sheet } = await sync(f, [HEADER, [ALEX.id, "standish", "Standish", "Alex", "Orks", "secret", "", "a note"]], "t1");
    // The admin's own note stays.
    expect(rowOf(sheet, ALEX.id)).toEqual([ALEX.id, "", "", "", "", "", "", "a note"]);
    expect(sheet.find((r) => r[0] === GONE.id)).toBeUndefined();
    expect(await f.members.get(ALEX.id)).toMatchObject({ forgotten: true, realName: null, armies: null, tidbits: [] });
    // The wipe clears what the sync remembered too.
    expect(f.raw.prepare("SELECT sheet_real_name, sheet_armies, sheet_synced_at FROM bot_members WHERE user_id = ?").get(ALEX.id))
      .toEqual({ sheet_real_name: null, sheet_armies: null, sheet_synced_at: null });
  });

  it("a sheet without an Armies column leaves armies alone, also once the column is added", async () => {
    const f = setup();
    await f.members.syncServer([ALEX], "t0");
    await f.members.setArmies(ALEX, "Orks", "admin", "t0");
    const noArmies = HEADER.filter((h) => h !== "Armies");
    await sync(f, [noArmies], "t1");
    const { sheet } = await sync(f, [HEADER, [ALEX.id]], "t2");
    expect(rowOf(sheet, ALEX.id)[4]).toBe("Orks");
    expect((await f.members.get(ALEX.id))?.armies).toBe("Orks");
  });

  it("leaves Notes and other columns exactly as typed", async () => {
    const f = setup();
    await f.members.syncServer([ALEX], "t0");
    const { result } = await sync(f, [HEADER, [ALEX.id, "standish", "Standish (Alex): Fascist 2", "Alex", "", "", "", "  line one\nline two\n"]], "t1");
    expect(result.writes[1]![7]).toBeNull();
  });

  it("refuses a sheet with bad ids, and an empty snapshot", async () => {
    const f = setup();
    await f.members.syncServer([ALEX], "t0");
    const snap = JSON.parse((f.raw.prepare(SNAPSHOT_SQL).get() as { snapshot: string }).snapshot);
    expect((await mergeSheet([HEADER, ["1.00E+17"]], snap)).errors).toEqual(['Row 2: "1.00E+17" isn\'t a Discord user id.']);
    expect((await mergeSheet([HEADER, [ALEX.id], [ALEX.id]], snap)).errors).toEqual(["Row 3: the same member appears twice."]);
    expect((await mergeSheet([HEADER], { members: [], tidbits: [], removals: [] })).errors).toHaveLength(1);
  });

  it("doesn't overwrite a change the member made while the sync was running", async () => {
    const f = setup();
    await f.members.syncServer([ALEX], "t0");
    let { sheet } = await sync(f, [HEADER], "t1");
    rowOf(sheet, ALEX.id)[3] = "Sheet Alex";
    const snap = JSON.parse((f.raw.prepare(SNAPSHOT_SQL).get() as { snapshot: string }).snapshot);
    const result = await mergeSheet(sheet, snap);
    await f.members.setRealName(ALEX, "Racing Alex", "admin", "t2");
    for (const sql of TWO_WAY_SQL) f.raw.prepare(sql).run(JSON.stringify(result.plan), "t3");
    expect((await f.members.get(ALEX.id))?.realName).toBe("Racing Alex");
    // The next run copies it to the sheet instead of reverting it.
    ({ sheet } = await sync(f, applyToSheet(sheet, result), "t4"));
    expect((await f.members.get(ALEX.id))?.realName).toBe("Racing Alex");
    expect(rowOf(sheet, ALEX.id)[3]).toBe("Racing Alex");
  });

  it("none for a member with no name keeps a name in brackets from filling it later", async () => {
    const f = setup();
    const plain: Who = { id: "100000000000000005", username: "plain", nick: "Plain" };
    await f.members.syncServer([plain], "t0");
    await sync(f, [HEADER, [plain.id, "", "", "none"]], "t1");
    await f.members.syncServer([{ ...plain, nick: "Plain (Pat)" }], "t2");
    expect((await f.members.get(plain.id))?.realName).toBeNull();
  });
});
