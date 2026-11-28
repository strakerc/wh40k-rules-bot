// Turns the roster sheet's CSV export into the rows SHEET_SYNC_SQL takes as ?1.
// Usage: node workers/bot/scripts/sheet-to-json.ts roster.csv > rows.json   (problems are printed to stderr)
import { readFileSync } from "node:fs";
import { sheetRows, withKeys } from "../src/sheet.ts";

const path = process.argv[2];
if (!path) {
  console.error("Usage: node workers/bot/scripts/sheet-to-json.ts <sheet.csv>");
  process.exit(1);
}
const { rows, errors } = sheetRows(readFileSync(path, "utf8"));
for (const e of errors) console.error(e);
// A row with a bad id or a repeated id would look like a deleted row and lose that member's sheet tidbits.
if (errors.some((e) => e.includes("isn't a Discord user id") || e.includes("appears twice"))) {
  console.error("Fix the rows above in the sheet first; nothing was synced.");
  process.exit(1);
}
if (!rows.length) {
  console.error("No rows to sync; refusing, so an empty export can't wipe the sheet's tidbits.");
  process.exit(1);
}
console.error(`${rows.length} members, ${rows.reduce((n, r) => n + r.tidbits.length, 0)} tidbits, ${rows.filter((r) => r.armies).length} with armies.`);
console.log(JSON.stringify(await withKeys(rows)));
