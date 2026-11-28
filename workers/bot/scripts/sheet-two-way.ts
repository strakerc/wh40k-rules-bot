// Works out a two-way sync between the roster sheet and D1 (see src/sheetSync.ts for the steps).
// Usage: node workers/bot/scripts/sheet-two-way.ts grid.json snapshot.json [outDir]
//   grid.json: the get_values result (or just its `values` array). snapshot.json: SNAPSHOT_SQL's `snapshot` cell.
// Writes writes.json, plan.json and rows.json to outDir (default: next to grid.json). Keep them out of the repo.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mergeSheet, type Snapshot } from "../src/sheetSync.ts";

const [gridPath, snapPath, outArg] = process.argv.slice(2);
if (!gridPath || !snapPath) {
  console.error("Usage: node workers/bot/scripts/sheet-two-way.ts <grid.json> <snapshot.json> [outDir]");
  process.exit(1);
}
const rawGrid = JSON.parse(readFileSync(gridPath, "utf8"));
const grid: string[][] = (Array.isArray(rawGrid) ? rawGrid : rawGrid.values ?? []).map((r: unknown[]) => r.map((c) => String(c ?? "")));
const rawSnap = JSON.parse(readFileSync(snapPath, "utf8"));
// Accepts the snapshot itself, the {snapshot} row, a results array of that row, or any of these JSON-encoded.
function unwrap(v: unknown): unknown {
  if (typeof v === "string") return unwrap(JSON.parse(v));
  if (Array.isArray(v)) return unwrap(v[0]);
  if (v && typeof v === "object" && "snapshot" in v) return unwrap((v as { snapshot: unknown }).snapshot);
  if (v && typeof v === "object" && "results" in v) return unwrap((v as { results: unknown }).results);
  return v;
}
const snap = unwrap(rawSnap) as Snapshot;
if (!Array.isArray(snap?.members) || !Array.isArray(snap.tidbits) || !Array.isArray(snap.removals)) {
  console.error("snapshot.json isn't SNAPSHOT_SQL's result.");
  process.exit(1);
}

const result = await mergeSheet(grid, snap);
if (result.errors.length) {
  for (const e of result.errors) console.error(e);
  console.error("Fix the sheet first; nothing was planned.");
  process.exit(1);
}
const out = outArg ?? dirname(gridPath);
writeFileSync(join(out, "writes.json"), JSON.stringify(result.writes));
writeFileSync(join(out, "plan.json"), JSON.stringify(result.plan));
writeFileSync(join(out, "rows.json"), JSON.stringify(result.rows));
for (const s of result.summary) console.log(s);
if (result.insertColumns) console.log(`Insert ${result.insertColumns.count} column(s) at 0-based index ${result.insertColumns.at} before writing.`);
const changed = result.writes.reduce((n, r) => n + r.filter((c) => c !== null).length, 0);
const cols = Math.max(...result.writes.map((r) => r.length));
console.log(`${changed} cell(s) to write: Roster!A1, ${result.writes.length} rows x ${cols} columns.`);
console.log(`plan.json ${readFileSync(join(out, "plan.json"), "utf8").length} chars, rows.json ${readFileSync(join(out, "rows.json"), "utf8").length} chars.`);
