// Two-way sync between the roster and the admin's private Google Sheet, run by Claude (daily or on request).
// The bot holds no Google credentials: Claude reads and writes the sheet with the Google Sheets connector and D1 with
// the Cloudflare connector, and this file decides what moves where. The steps, with now = an ISO time taken first:
//   1. Read the whole "Roster" tab (get_values with range "Roster", so no column is left out) into grid.json.
//   2. Run SNAPSHOT_SQL in D1 and save its one `snapshot` cell as snapshot.json.
//   3. node workers/bot/scripts/sheet-two-way.ts grid.json snapshot.json  (writes plan files, prints what changes)
//   4. If it asks for columns, insert them first (insertDimension, inheritFromBefore). Then write `writes` at Roster!A1
//      with update_values: null cells are left as they are, so edits made meanwhile in other cells survive. The values
//      must go in as typed (USER_ENTERED, which the connector uses), so the leading ' marks text and isn't stored.
//      New members' rows go below the rows read in step 1, so first re-read Roster!A:A: if the ids changed (someone
//      added or moved a row meanwhile), start again from step 1.
//   5. Only once the sheet write worked: TWO_WAY_SQL in order with [plan, now], then SHEET_TIDBIT_SQL with [rows, now].
// A sheet write that fails leaves D1 alone, and a D1 step that fails is put right by the next run.
//
// Who wins: names and armies are compared with what both sides last agreed on (sheet_real_name, sheet_armies), so a
// change on one side is copied to the other. If both changed, the sheet wins, unless the member set it themselves with
// /me, which always wins. An empty cell never clears anything (it is refilled); typing "none" clears it. Tidbits added in Discord are copied into the sheet once; deleting one from the sheet then
// deletes it from the bot. Tidbits a member removed in Discord are cleared from the sheet. A member missing from the
// sheet gets a row with everything the bot has, so deleting a row never deletes anything (clear the cells instead).
// Members wiped with /roster forget get their cells cleared and never come back as a row.

import { LIMITS, normalizeArmies, tidbitKey } from "./members.ts";
import { SHEET_TIDBIT_STATEMENTS, sheetRowsFromGrid, withKeys, type SheetRow } from "./sheet.ts";

export interface SnapshotMember {
  id: string;
  username: string | null;
  display: string | null;
  name: string | null;
  nameSource: string | null;
  armies: string | null;
  armiesSource: string | null;
  forgotten: number;
  /** What both sides last agreed on, JSON-encoded ('"Alex"' or 'null'); null if they never have. */
  baseName: string | null;
  baseArmies: string | null;
}
export interface SnapshotTidbit { tid: number; member: string; text: string; fromSheet: number; syncedAt: string | null }
export interface Snapshot { members: SnapshotMember[]; tidbits: SnapshotTidbit[]; removals: { member: string; key: string }[] }

/** One JSON cell with everything the merge needs. Copy it out as snapshot.json. */
export const SNAPSHOT_SQL = `SELECT json_object(
  'members', json((SELECT json_group_array(json_object(
      'id', user_id, 'username', username, 'display', display_name, 'name', real_name, 'nameSource', real_name_source,
      'armies', armies, 'armiesSource', armies_source, 'forgotten', forgotten,
      'baseName', sheet_real_name, 'baseArmies', sheet_armies)) FROM bot_members)),
  'tidbits', json((SELECT json_group_array(json_object('tid', id, 'member', user_id, 'text', text, 'fromSheet', from_sheet, 'syncedAt', sheet_synced_at))
      FROM (SELECT t.id, m.user_id, t.text, t.source_ref IS 'sheet' AS from_sheet, t.sheet_synced_at
            FROM bot_member_tidbits t JOIN bot_members m ON m.id = t.member_id ORDER BY t.id))),
  'removals', json((SELECT json_group_array(json_object('member', m.user_id, 'key', r.text_key))
      FROM bot_member_tidbit_removals r JOIN bot_members m ON m.id = r.member_id))
) AS snapshot`;

/** What the D1 side of a sync does; ?1 in TWO_WAY_SQL. */
export interface Plan {
  /** Names and armies the sheet changed. `from` is the bot's value when the snapshot was taken: nothing is written if it changed since. */
  fields: { id: string; name?: { from: string | null; to: string | null }; armies?: { from: string | null; to: string | null } }[];
  /** What both sides hold once the sync is done, for every member with a row. No armies when the sheet has no Armies column. */
  base: { id: string; name: string | null; armies?: string | null }[];
  /** Tidbits from Discord the admin deleted from the sheet. */
  drop: { tid: number }[];
  /** Tidbits from Discord now in the sheet. */
  exported: number[];
}

export interface MergeResult {
  /** Columns to insert before writing, at this 0-based index (after the last Tidbit column). */
  insertColumns: { at: number; count: number } | null;
  /** The whole tab after the insert, to write at A1. null cells stay as they are. Text starts with ' so Sheets keeps it as text. */
  writes: (string | null)[][];
  plan: Plan;
  /** Rows for SHEET_TIDBIT_SQL (?1), read from the sheet as it will be after the write. */
  rows: SheetRow[];
  summary: string[];
  /** When there are errors, nothing may be written to either side. */
  errors: string[];
}

/** The tidbit statements of SHEET_SYNC_SQL: drop sheet tidbits no longer in the sheet, add new ones. ?1 = rows, ?2 = now. */
export const SHEET_TIDBIT_SQL = SHEET_TIDBIT_STATEMENTS;

/** Run in order with ?1 = JSON.stringify(plan) and ?2 = now. Each write re-checks that the member hasn't changed it meanwhile. */
export const TWO_WAY_SQL = [
  // Names changed in the sheet. Never over a name the member set or cleared themselves, or for a wiped member.
  `UPDATE bot_members SET real_name = json_extract(c.value, '$.name.to'), real_name_source = 'sheet', updated_at = ?2
   FROM json_each(?1, '$.fields') c
   WHERE bot_members.user_id = json_extract(c.value, '$.id') AND json_type(c.value, '$.name') IS NOT NULL
     AND bot_members.forgotten = 0 AND bot_members.real_name_source IS NOT 'self'
     AND bot_members.real_name IS json_extract(c.value, '$.name.from')`,
  `UPDATE bot_members SET armies = json_extract(c.value, '$.armies.to'), armies_source = 'sheet', updated_at = ?2
   FROM json_each(?1, '$.fields') c
   WHERE bot_members.user_id = json_extract(c.value, '$.id') AND json_type(c.value, '$.armies') IS NOT NULL
     AND bot_members.forgotten = 0 AND bot_members.armies_source IS NOT 'self'
     AND bot_members.armies IS json_extract(c.value, '$.armies.from')`,
  // The base is what the sheet now holds. If the bot's value changed while the sync ran, the next run sees a change
  // on the bot's side only, and copies it to the sheet.
  `UPDATE bot_members SET sheet_real_name = json_quote(json_extract(b.value, '$.name')), sheet_synced_at = ?2
   FROM json_each(?1, '$.base') b
   WHERE bot_members.user_id = json_extract(b.value, '$.id') AND bot_members.forgotten = 0`,
  `UPDATE bot_members SET sheet_armies = json_quote(json_extract(b.value, '$.armies')), sheet_synced_at = ?2
   FROM json_each(?1, '$.base') b
   WHERE bot_members.user_id = json_extract(b.value, '$.id') AND bot_members.forgotten = 0
     AND json_type(b.value, '$.armies') IS NOT NULL`,
  // Discord tidbits the admin deleted from the sheet. No removal fingerprint: the admin may type one back in later.
  `DELETE FROM bot_member_tidbits
   WHERE sheet_synced_at IS NOT NULL AND source_ref IS NOT 'sheet' AND ?2 IS NOT NULL
     AND id IN (SELECT json_extract(value, '$.tid') FROM json_each(?1, '$.drop'))`,
  `UPDATE bot_member_tidbits SET sheet_synced_at = ?2
   WHERE sheet_synced_at IS NULL AND id IN (SELECT value FROM json_each(?1, '$.exported'))`,
] as const;

const WIPED_NOTE = "Wiped from the bot";
const DISCORD_ID = /^\d{17,20}$/;

/**
 * Which side's value both end up with. `sheet` is undefined for an empty cell, which never clears anything (a sort or
 * a retyped row can't wipe a name); "none" in the cell is null, which does. `base` is undefined before the first sync.
 */
function decide(sheet: string | null | undefined, bot: string | null, source: string | null, base: string | null | undefined, newRow: boolean): "sheet" | "bot" {
  if (sheet === undefined || sheet === bot || newRow || source === "self") return "bot";
  if (base !== undefined) {
    if (sheet === base) return "bot"; // only the bot changed
    return "sheet"; // only the sheet changed, or both did: the admin's sheet wins
  }
  // First two-way sync: the one-way rules, where /roster name and /roster armies beat the sheet.
  return source === "admin" ? "bot" : "sheet";
}

/** A stored base: undefined if never synced. */
const baseOf = (stored: string | null): string | null | undefined => (stored === null ? undefined : (JSON.parse(stored) as string | null));

const lower = (s: string) => s.toLowerCase();

/**
 * Works out both directions of a sync from the sheet's cells (as get_values returns them) and a D1 snapshot.
 * Pure apart from hashing; nothing is written.
 */
export async function mergeSheet(grid: string[][], snap: Snapshot): Promise<MergeResult> {
  const errors: string[] = [];
  const summary: string[] = [];
  const empty = (): MergeResult => ({ insertColumns: null, writes: [], plan: { fields: [], base: [], drop: [], exported: [] }, rows: [], summary, errors });
  const header = grid[0] ?? [];
  const h = header.map((s) => s.trim().toLowerCase());
  const col = (name: string) => h.findIndex((s) => s === name);
  const idCol = col("discord id"), nameCol = col("real name"), userCol = col("username"), displayCol = col("server name");
  const notesCol = h.findIndex((s) => s.startsWith("notes"));
  const tidbitCols = h.flatMap((s, i) => (s.startsWith("tidbit") ? [i] : []));
  const armyCols = h.flatMap((s, i) => (/^arm(y|ies)(\s*\d+| played)?$/.test(s) ? [i] : []));
  if (idCol < 0 || nameCol < 0) errors.push('The sheet needs "Discord ID" and "Real name" columns.');
  if (!tidbitCols.length) errors.push('The sheet needs at least one "Tidbit" column.');
  if (tidbitCols.some((c, i) => i && c !== tidbitCols[i - 1]! + 1)) errors.push("The Tidbit columns must sit next to each other.");
  if (armyCols.length > 1) errors.push("Use one Armies column (comma-separated), so the bot can write armies back.");
  if (!snap.members.length) errors.push("The snapshot has no members; refusing, so an empty snapshot can't clear the sheet.");
  if (errors.length) return empty();
  const armiesCol = armyCols[0] ?? -1;
  const width = header.length;

  // The sheet's rows by member, refusing bad or repeated ids (a skipped row would look like a deleted one).
  const rowOf = new Map<string, number>();
  grid.slice(1).forEach((cells, n) => {
    if (cells.every((c) => !(c ?? "").trim())) return;
    const id = (cells[idCol] ?? "").trim().replace(/^'/, "");
    if (!DISCORD_ID.test(id)) errors.push(`Row ${n + 2}: "${id}" isn't a Discord user id.`);
    else if (rowOf.has(id)) errors.push(`Row ${n + 2}: the same member appears twice.`);
    else rowOf.set(id, n + 1);
  });
  if (errors.length) return empty();

  const members = new Map(snap.members.map((m) => [m.id, m]));
  const unmatched = [...rowOf.keys()].filter((id) => !members.has(id));
  if (unmatched.length) summary.push(`${unmatched.length} sheet row(s) match no one in the server and were left alone: ${unmatched.join(", ")}.`);

  // Each row's new cells, in the sheet's current columns plus a tidbit list of any length.
  type Out = { row: number; cells: string[]; tidbits: string[] };
  const outs: Out[] = [];
  // Only the columns the sync manages are trimmed; Notes and any other column are kept exactly as typed.
  const managed = new Set([idCol, nameCol, armiesCol, userCol, displayCol, ...tidbitCols].filter((c) => c >= 0));
  const cellsOf = (row: number) => Array.from({ length: width }, (_, i) => (managed.has(i) ? (grid[row]?.[i] ?? "").trim() : grid[row]?.[i] ?? ""));
  let nextRow = grid.length;
  const plan: Plan = { fields: [], base: [], drop: [], exported: [] };
  const counts = { added: 0, toSheet: 0, toBot: 0, tidbitsOut: 0, tidbitsDropped: 0, tidbitsCleared: 0, wiped: 0 };

  const tidbitsBy = new Map<string, SnapshotTidbit[]>();
  for (const t of snap.tidbits) tidbitsBy.set(t.member, [...(tidbitsBy.get(t.member) ?? []), t]);
  const removedBy = new Map<string, Set<string>>();
  for (const r of snap.removals) removedBy.set(r.member, (removedBy.get(r.member) ?? new Set()).add(r.key));

  for (const m of snap.members) {
    const existing = rowOf.get(m.id);
    if (m.forgotten) {
      if (existing === undefined) continue;
      const cells = cellsOf(existing);
      const had = [nameCol, armiesCol, userCol, displayCol, ...tidbitCols].some((c) => c >= 0 && cells[c]);
      for (const c of [nameCol, armiesCol, userCol, displayCol, ...tidbitCols]) if (c >= 0) cells[c] = "";
      // The admin's own note is kept; the reminder only goes in an empty Notes cell.
      if (had && notesCol >= 0 && !cells[notesCol]!.trim()) cells[notesCol] = WIPED_NOTE;
      if (had) counts.wiped++;
      outs.push({ row: existing, cells, tidbits: [] });
      continue;
    }
    const newRow = existing === undefined;
    const row = existing ?? nextRow++;
    const cells = newRow ? Array.from({ length: width }, () => "") : cellsOf(row);
    if (newRow) { cells[idCol] = m.id; counts.added++; }
    if (userCol >= 0 && m.username) cells[userCol] = m.username;
    if (displayCol >= 0 && m.display) cells[displayCol] = m.display;

    // Real name and armies.
    const typedName = cells[nameCol]!.slice(0, LIMITS.realName);
    const sheetName = !typedName ? undefined : /^none$/i.test(typedName) ? null : typedName;
    let name = m.name;
    if (sheetName !== undefined && decide(sheetName, m.name, m.nameSource, baseOf(m.baseName), newRow) === "sheet") {
      name = sheetName;
      if (cells[nameCol]!.length > LIMITS.realName) summary.push(`${m.id}: real name cut to ${LIMITS.realName} characters.`);
      plan.fields.push({ id: m.id, name: { from: m.name, to: sheetName } });
      counts.toBot++;
    } else if (sheetName === null && m.name === null && !["self", "sheet"].includes(m.nameSource ?? "")) {
      // "none" for a member with no name yet: record it, so a name in brackets doesn't fill it in later.
      plan.fields.push({ id: m.id, name: { from: null, to: null } });
    } else if ((sheetName ?? null) !== m.name) counts.toSheet++;
    cells[nameCol] = name ?? "";
    let armies = m.armies;
    if (armiesCol >= 0) {
      const typed = cells[armiesCol]!;
      const sheetArmies = /^\s*none\s*$/i.test(typed) ? null : (normalizeArmies(typed) ?? undefined);
      const given = new Set(typed.split(/[,;\n\r]+/).map((a) => a.trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean)).size;
      if (sheetArmies && sheetArmies.split(", ").length < given) summary.push(`${m.id}: armies past ${LIMITS.armies} characters were left off.`);
      if (sheetArmies !== undefined && decide(sheetArmies, m.armies, m.armiesSource, baseOf(m.baseArmies), newRow) === "sheet") {
        armies = sheetArmies;
        const f = plan.fields.find((x) => x.id === m.id);
        if (f) f.armies = { from: m.armies, to: sheetArmies };
        else plan.fields.push({ id: m.id, armies: { from: m.armies, to: sheetArmies } });
        counts.toBot++;
      } else if ((sheetArmies ?? null) !== m.armies) counts.toSheet++;
      cells[armiesCol] = armies ?? "";
    }
    plan.base.push(armiesCol >= 0 ? { id: m.id, name, armies } : { id: m.id, name });

    // Tidbits: keep the sheet's own order, drop what members removed in Discord, then add what's new from Discord.
    const mine = tidbitsBy.get(m.id) ?? [];
    const botTexts = new Set(mine.map((t) => lower(t.text)));
    const removed = removedBy.get(m.id) ?? new Set<string>();
    const kept: string[] = [];
    // The bot keeps tidbits cut to LIMITS.tidbit, so compare and fingerprint the cut text.
    const cut = (text: string) => text.slice(0, LIMITS.tidbit);
    for (const text of tidbitCols.map((c) => cells[c]!).filter(Boolean)) {
      if (!botTexts.has(lower(cut(text))) && removed.has(await tidbitKey(cut(text)))) { counts.tidbitsCleared++; continue; }
      kept.push(text);
    }
    const inSheet = new Set(kept.map((t) => lower(cut(t))));
    for (const t of mine) {
      if (inSheet.has(lower(t.text))) {
        if (!t.fromSheet && !t.syncedAt) plan.exported.push(t.tid);
        continue;
      }
      if (t.fromSheet && !newRow) continue; // deleted from the sheet: SHEET_TIDBIT_SQL drops it
      if (!t.fromSheet && t.syncedAt && !newRow) {
        plan.drop.push({ tid: t.tid });
        counts.tidbitsDropped++;
        continue;
      }
      kept.push(t.text);
      inSheet.add(lower(t.text));
      if (!t.fromSheet) { if (!t.syncedAt) plan.exported.push(t.tid); counts.tidbitsOut++; }
    }
    outs.push({ row, cells, tidbits: kept });
  }

  // Grow the Tidbit columns to fit the longest list.
  const most = Math.max(0, ...outs.map((o) => o.tidbits.length));
  const extra = Math.max(0, most - tidbitCols.length);
  const at = tidbitCols[tidbitCols.length - 1]! + 1;
  const widen = <T,>(cells: T[], fill: (i: number) => T) => [...cells.slice(0, at), ...Array.from({ length: extra }, (_, i) => fill(i)), ...cells.slice(at)];
  const allTidbitCols = [...tidbitCols, ...Array.from({ length: extra }, (_, i) => at + i)];

  // The tab as it will be, and only the cells that change.
  const height = Math.max(grid.length, nextRow);
  const before = Array.from({ length: height }, (_, r) => widen(Array.from({ length: width }, (_, i) => grid[r]?.[i] ?? ""), () => ""));
  const after = before.map((r) => [...r]);
  after[0] = widen([...header], (i) => `Tidbit ${tidbitCols.length + i + 1}`);
  for (const o of outs) {
    const cells = widen(o.cells, () => "");
    allTidbitCols.forEach((c, i) => (cells[c] = o.tidbits[i] ?? ""));
    after[o.row] = cells;
  }
  // Sheets turns typed text into numbers, dates or formulas; a leading apostrophe keeps it as the text it is.
  const writes = after.map((r, ri) => r.map((v, ci) => (v === before[ri]![ci] ? null : v ? `'${v}` : "")));

  const { rows, errors: rowErrors } = sheetRowsFromGrid(after);
  for (const e of rowErrors) summary.push(e);
  summary.unshift(
    `${counts.added} member(s) added to the sheet, ${counts.toSheet} name/armies change(s) copied to the sheet, ${counts.toBot} to the bot.`,
    `${counts.tidbitsOut} tidbit(s) from Discord copied to the sheet, ${counts.tidbitsDropped} deleted in the sheet and removed from the bot, ${counts.tidbitsCleared} removed in Discord and cleared from the sheet.`,
    ...(counts.wiped ? [`${counts.wiped} wiped member(s) cleared from the sheet.`] : []),
    ...(extra ? [`${extra} Tidbit column(s) to add.`] : []),
  );
  return { insertColumns: extra ? { at, count: extra } : null, writes, plan, rows: await withKeys(rows), summary, errors };
}
