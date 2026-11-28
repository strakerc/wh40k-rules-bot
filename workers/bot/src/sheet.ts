// Sync from the admin's private Google Sheet into the roster.
//
// Normally Claude runs the two-way sync in sheetSync.ts, which uses sheetRowsFromGrid and SHEET_TIDBIT_SQL from here.
// This file alone is the one-way import, a fallback when the sheet can only be exported as CSV.
// The sheet lives only in the admin's Google Drive. Claude exports it as CSV, turns it into rows with
// scripts/sheet-to-json.ts (sheetRows + withKeys), then against D1, with ?1 = the rows as JSON and ?2 = now:
//   1. SHEET_UNMATCHED_SQL lists sheet ids that aren't on the roster (a mistyped or number-mangled id). Report them.
//   2. SHEET_SYNC_SQL, in order.
// The sheet is the source of truth for the real names and armies it fills in and for every tidbit it added (source_ref 'sheet').

import { LIMITS, normalizeArmies, tidbitKey } from "./members.ts";

export interface SheetRow {
  id: string;
  name: string | null;
  tidbits: string[];
  /** Only there when the sheet has an Armies column: null for an empty cell, which clears armies the sheet set. */
  armies?: string | null;
  /** tidbitKey() of each tidbit, in the same order, to match against removals. Filled by withKeys(). */
  keys?: string[];
}

/** Adds each tidbit's fingerprint, which SHEET_SYNC_SQL needs to skip tidbits removed in Discord. */
export async function withKeys(rows: SheetRow[]): Promise<SheetRow[]> {
  return Promise.all(rows.map(async (r) => ({ ...r, keys: await Promise.all(r.tidbits.map(tidbitKey)) })));
}

const DISCORD_ID = /^\d{17,20}$/;

/** Drops repeats, ignoring letter case, keeping the first spelling. */
function dedupe(texts: string[]): string[] {
  const seen = new Set<string>();
  return texts.filter((t) => !seen.has(t.toLowerCase()) && !!seen.add(t.toLowerCase()));
}

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and newlines. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Reads the sheet's CSV export. Columns are found by header: "Discord ID", "Real name", any column whose header
 * starts with "Tidbit", and "Armies" (or "Army", "Armies played", "Army 1", "Army 2", ...). Other columns (username,
 * server name, notes) are for the admin and are ignored.
 */
export function sheetRows(csv: string): { rows: SheetRow[]; errors: string[] } {
  return sheetRowsFromGrid(parseCsv(csv.replace(/^\uFEFF/, "")));
}

/** sheetRows for the sheet's cells as a grid (rows of cells), as the Google Sheets API returns them. */
export function sheetRowsFromGrid(grid: string[][]): { rows: SheetRow[]; errors: string[] } {
  const [header, ...body] = grid;
  const errors: string[] = [];
  if (!header) return { rows: [], errors: ["The sheet is empty."] };
  const h = header.map((s) => s.trim().toLowerCase());
  const idCol = h.findIndex((s) => s === "discord id");
  const nameCol = h.findIndex((s) => s === "real name");
  const tidbitCols = h.flatMap((s, i) => (s.startsWith("tidbit") ? [i] : []));
  // "Armies", "Army", "Armies played", "Army 1", "Army 2"; not "Army notes" or "Armies list link".
  const armyCols = h.flatMap((s, i) => (/^arm(y|ies)(\s*\d+| played)?$/.test(s) ? [i] : []));
  if (idCol < 0) return { rows: [], errors: ['No "Discord ID" column.'] };

  const rows: SheetRow[] = [];
  const seen = new Set<string>();
  body.forEach((cells, n) => {
    const line = n + 2;
    if (cells.every((c) => !c.trim())) return;
    const id = (cells[idCol] ?? "").trim().replace(/^'/, "");
    if (!DISCORD_ID.test(id)) return void errors.push(`Row ${line}: "${id}" isn't a Discord user id.`);
    if (seen.has(id)) return void errors.push(`Row ${line}: the same member appears twice; keeping the first.`);
    seen.add(id);
    // "none" clears a name in the two-way sync; this one-way import can't clear names, so it is ignored here.
    const typedName = nameCol >= 0 ? (cells[nameCol] ?? "").trim() : "";
    const name = /^none$/i.test(typedName) ? "" : typedName;
    if (name.length > LIMITS.realName) errors.push(`Row ${line}: real name cut to ${LIMITS.realName} characters.`);
    const tidbits = tidbitCols.map((i) => (cells[i] ?? "").trim()).filter(Boolean);
    if (tidbits.some((t) => t.length > LIMITS.tidbit)) errors.push(`Row ${line}: a tidbit was cut to ${LIMITS.tidbit} characters.`);
    if (tidbits.length > LIMITS.tidbitsPerMember) errors.push(`Row ${line}: only the first ${LIMITS.tidbitsPerMember} tidbits are kept.`);
    const row: SheetRow = {
      id,
      name: name ? name.slice(0, LIMITS.realName) : null,
      tidbits: dedupe(tidbits.map((t) => t.slice(0, LIMITS.tidbit))).slice(0, LIMITS.tidbitsPerMember),
    };
    if (armyCols.length) {
      const typed = armyCols.map((i) => cells[i] ?? "").join(",");
      // "none" clears them, as it does in /me armies.
      row.armies = /^\s*none\s*$/i.test(typed.replace(/,/g, "")) ? null : normalizeArmies(typed);
      const kept = row.armies?.split(", ").length ?? 0;
      const given = new Set(typed.split(/[,;\n\r]+/).map((a) => a.trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean)).size;
      if (row.armies && kept < given) errors.push(`Row ${line}: armies past ${LIMITS.armies} characters were left off.`);
    }
    rows.push(row);
  });
  return { rows, errors };
}

/** Sheet ids that match nobody on the roster. Run before syncing and report them; those rows are skipped. */
export const SHEET_UNMATCHED_SQL = `SELECT json_extract(j.value, '$.id') AS id FROM json_each(?1) j
   WHERE NOT EXISTS (SELECT 1 FROM bot_members m WHERE m.user_id = json_extract(j.value, '$.id'))`;

/** The tidbit half of the import, shared with the two-way sync: drop sheet tidbits no longer in the sheet, add new ones. */
export const SHEET_TIDBIT_STATEMENTS = [
  // Drop sheet tidbits that are no longer in the sheet (a cell or a whole row deleted).
  `DELETE FROM bot_member_tidbits
   WHERE source_ref = 'sheet' AND json_array_length(?1) > 0 AND ?2 IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM json_each(?1) j JOIN json_each(j.value, '$.tidbits') t
       JOIN bot_members m ON m.user_id = json_extract(j.value, '$.id')
       WHERE m.id = bot_member_tidbits.member_id AND lower(t.value) = lower(bot_member_tidbits.text))`,
  // Add the new ones, skipping any the member already has from anywhere, or that someone removed in Discord.
  `INSERT INTO bot_member_tidbits (member_id, text, source, added_by, source_ref, created_at)
   SELECT m.id, t.value, 'admin', NULL, 'sheet', ?2
   FROM json_each(?1) j
   JOIN bot_members m ON m.user_id = json_extract(j.value, '$.id') AND m.forgotten = 0
   JOIN json_each(j.value, '$.tidbits') t
   -- Rows must come through withKeys, or removed tidbits couldn't be recognised.
   WHERE json_array_length(j.value, '$.keys') = json_array_length(j.value, '$.tidbits')
     AND NOT EXISTS (SELECT 1 FROM bot_member_tidbits x WHERE x.member_id = m.id AND lower(x.text) = lower(t.value))
     AND NOT EXISTS (
       SELECT 1 FROM bot_member_tidbit_removals r
       WHERE r.member_id = m.id AND r.text_key = json_extract(j.value, '$.keys[' || t.key || ']'))
   ORDER BY j.key, t.key`,
] as const;

/**
 * Run in order, each with ?1 = JSON.stringify(rows) and ?2 = an ISO timestamp. Safe to re-run.
 * Sheet tidbits keep their # across syncs: only ones that left the sheet are deleted and only new ones are added.
 * Members wiped with /roster forget are never touched. An empty real-name cell leaves the stored name alone,
 * and so does a name set with /me or /roster name (only names from the sheet or from Discord brackets are replaced). A sheet tidbit someone removed in Discord stays removed.
 * Armies follow the same rule (only armies the sheet set are replaced), except that an empty Armies cell clears
 * armies the sheet set, and so does deleting the member's row. A sheet with no Armies column leaves everyone's armies alone.
 * Sheet tidbits only stop at the LIMITS.tidbitsPerMember safety limit, and don't count toward the /roster add limit.
 */
export const SHEET_SYNC_SQL = [
  // Real names.
  `UPDATE bot_members
   SET real_name_source = 'sheet',
       real_name = (SELECT json_extract(j.value, '$.name') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_members.user_id),
       updated_at = ?2
   WHERE forgotten = 0 AND (real_name_source IS NULL OR real_name_source IN ('sheet', 'discord'))
     AND user_id IN (SELECT json_extract(value, '$.id') FROM json_each(?1) WHERE json_extract(value, '$.name') IS NOT NULL)
     AND real_name IS NOT (SELECT json_extract(j.value, '$.name') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_members.user_id)`,
  // Armies. json_type is NULL when the row has no armies key (no Armies column), 'null' for an empty cell.
  `UPDATE bot_members
   SET armies = (SELECT json_extract(j.value, '$.armies') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_members.user_id),
       armies_source = CASE WHEN (SELECT json_extract(j.value, '$.armies') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_members.user_id) IS NULL
                            THEN NULL ELSE 'sheet' END,
       updated_at = ?2
   WHERE forgotten = 0 AND (armies_source IS NULL OR armies_source = 'sheet')
     AND user_id IN (SELECT json_extract(value, '$.id') FROM json_each(?1) WHERE json_type(value, '$.armies') IS NOT NULL)
     AND armies IS NOT (SELECT json_extract(j.value, '$.armies') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_members.user_id)`,
  // Rows deleted from a sheet that has an Armies column take the armies the sheet gave them along. Like the tidbit
  // DELETE below, this relies on scripts/sheet-to-json.ts refusing to output anything when a row was skipped for a
  // bad or repeated id, so a skipped row can't look deleted.
  `UPDATE bot_members SET armies = NULL, armies_source = NULL, updated_at = ?2
   WHERE armies_source = 'sheet' AND forgotten = 0 AND ?2 IS NOT NULL
     AND EXISTS (SELECT 1 FROM json_each(?1) WHERE json_type(value, '$.armies') IS NOT NULL)
     AND user_id NOT IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`,
  ...SHEET_TIDBIT_STATEMENTS,
] as const;
