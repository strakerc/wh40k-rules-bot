// Sync from the admin's private Google Sheet into the roster.
//
// The sheet lives only in the admin's Google Drive. Claude exports it as CSV, turns it into rows with
// scripts/sheet-to-json.ts, and runs SHEET_SYNC_SQL against D1 with ?1 = the rows as JSON and ?2 = now.
// The sheet is the source of truth for the real names it fills in and for every tidbit tagged source_ref = 'sheet'.

import { LIMITS } from "./members";

export interface SheetRow {
  id: string;
  name: string | null;
  tidbits: string[];
}

const DISCORD_ID = /^\d{17,20}$/;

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
 * Reads the sheet's CSV export. Columns are found by header: "Discord ID", "Real name", and any column whose
 * header starts with "Tidbit". Other columns (username, server name, notes) are for the admin and are ignored.
 */
export function sheetRows(csv: string): { rows: SheetRow[]; errors: string[] } {
  const [header, ...body] = parseCsv(csv.replace(/^﻿/, ""));
  const errors: string[] = [];
  if (!header) return { rows: [], errors: ["The sheet is empty."] };
  const h = header.map((s) => s.trim().toLowerCase());
  const idCol = h.findIndex((s) => s === "discord id");
  const nameCol = h.findIndex((s) => s === "real name");
  const tidbitCols = h.flatMap((s, i) => (s.startsWith("tidbit") ? [i] : []));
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
    const name = nameCol >= 0 ? (cells[nameCol] ?? "").trim() : "";
    if (name.length > LIMITS.realName) errors.push(`Row ${line}: real name cut to ${LIMITS.realName} characters.`);
    const tidbits = tidbitCols.map((i) => (cells[i] ?? "").trim()).filter(Boolean);
    if (tidbits.some((t) => t.length > LIMITS.tidbit)) errors.push(`Row ${line}: a tidbit was cut to ${LIMITS.tidbit} characters.`);
    rows.push({
      id,
      name: name ? name.slice(0, LIMITS.realName) : null,
      tidbits: [...new Set(tidbits.map((t) => t.slice(0, LIMITS.tidbit)))].slice(0, LIMITS.tidbitsPerMember),
    });
  });
  return { rows, errors };
}

/**
 * Run in order, each with ?1 = JSON.stringify(rows) and ?2 = an ISO timestamp.
 * Members who used /forget-me are never touched. An empty real-name cell leaves the stored name alone.
 */
export const SHEET_SYNC_SQL = [
  // Real names.
  `UPDATE bot_members
   SET real_name = (SELECT json_extract(j.value, '$.name') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_members.user_id),
       updated_at = ?2
   WHERE forgotten = 0
     AND user_id IN (SELECT json_extract(value, '$.id') FROM json_each(?1) WHERE json_extract(value, '$.name') IS NOT NULL)
     AND real_name IS NOT (SELECT json_extract(j.value, '$.name') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_members.user_id)`,
  // Replace every sheet tidbit, so deleting a cell or a row in the sheet deletes it here too.
  `DELETE FROM bot_member_tidbits WHERE source_ref = 'sheet' AND json_array_length(?1) > 0 AND ?2 IS NOT NULL`,
  `INSERT INTO bot_member_tidbits (member_id, text, source, added_by, source_ref, created_at)
   SELECT m.id, t.value, 'admin', NULL, 'sheet', ?2
   FROM json_each(?1) j
   JOIN bot_members m ON m.user_id = json_extract(j.value, '$.id') AND m.forgotten = 0
   JOIN json_each(j.value, '$.tidbits') t
   ORDER BY j.key, t.key`,
] as const;
