// Entry point for the "Refresh Wahapedia rules" workflow, which lives in the private data
// repository (see the README's "Faction rules and missions (Wahapedia)"). It checks out this
// repo for the code and runs this with DATA_DIR pointing at its own checkout:
//
// 1. Refresh the documents in DATA_DIR from Wahapedia (at most daily; see wahapediaSync.ts).
// 2. Make D1's Wahapedia document rows match them.
// 3. Index new and changed documents into D1 and Vectorize, within this run's chunk budget.
//
// The workflow then commits DATA_DIR. Its logs are private, but keep rules text out of them anyway.

import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { Cloudflare } from "./cloudflare";
import { restDeps, restJobStore } from "./deps";
import { dailyCapFrom, restLedger } from "./embeddingBudget";
import { runIndexing, summary } from "./run";
import { CATEGORY } from "./wahapedia";
import { docLoader, reconcile, restWahaStore, syncWahapedia } from "./wahapediaSync";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

const budget = Number(process.env.CHUNK_BUDGET || "2000");
if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error("CHUNK_BUDGET must be a positive whole number");
// Shared with the other indexing workflow: both together stay under Workers AI's free daily allowance.
const dailyCap = dailyCapFrom(process.env.DAILY_CHUNK_CAP);
// "sync": read Wahapedia now and allow large removals; "reindex": also re-embed every Wahapedia document.
const force = process.env.FORCE?.trim() || "";
if (force && force !== "sync" && force !== "reindex" && !/^wp::[a-z]+::[A-Za-z0-9-]+$/.test(force)) {
  throw new Error('FORCE must be "sync", "reindex" or a Wahapedia document id');
}
const dataDir = resolve(required("DATA_DIR"));

const cf = new Cloudflare({
  apiToken: required("CLOUDFLARE_API_TOKEN"),
  accountId: required("CLOUDFLARE_ACCOUNT_ID"),
  databaseId: required("D1_DATABASE_ID"),
  vectorizeIndex: required("VECTORIZE_INDEX"),
  bucket: required("R2_BUCKET"),
});

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");
const warnings: string[] = [];
const warn = (line: string) => {
  warnings.push(oneLine(line));
  console.log(`::warning::${oneLine(line)}`);
};

const { manifest, report: sync } = await syncWahapedia(dataDir, { force: force === "sync" || force === "reindex", log: (l) => console.log(oneLine(l)) });
for (const w of sync.warnings) warn(w);

let rows = "";
try {
  const r = await reconcile(manifest, restWahaStore(cf), new Date().toISOString(), force === "sync" || force === "reindex");
  rows = `- D1 document rows written: ${r.upserted}, removed: ${r.removed}\n`;
  if (r.heldBack) warn(`Held back the removal of ${r.heldBack} Wahapedia documents (too many at once); run the workflow with force "sync" if Wahapedia really dropped them`);
} catch (err) {
  warn(`Could not update Wahapedia document rows: ${err instanceof Error ? err.message : String(err)}`);
}

const report = await runIndexing(restDeps(cf, docLoader(dataDir, manifest)), restJobStore(cf, { category: CATEGORY, only: true }), {
  chunkBudget: budget,
  dailyCap: { ledger: restLedger(cf), cap: dailyCap },
  force: force === "reindex" ? "all" : force.startsWith("wp::") ? force : undefined,
  log: (line) => console.log(oneLine(line)),
});

const list = (label: string, items: string[]) => (items.length ? `- ${label} (${items.length}): ${items.slice(0, 30).join(", ")}${items.length > 30 ? ", …" : ""}\n` : "");
const md =
  summary(report, cf.requests).replace("## Rules indexing", "## Wahapedia") +
  (sync.skipped ? "- Wahapedia: checked within the last day\n" : `- Faction export: ${sync.factions}; mission deck: ${sync.missions}; core rules: ${sync.coreRules}; rules appendix: ${sync.rulesAppendix}\n`) +
  list("New", sync.added) + list("Changed", sync.changed) + list("Removed", sync.removed) + rows +
  `- Documents on record: ${Object.keys(manifest.docs).length}\n` +
  (warnings.length ? `\n### Warnings\n${warnings.map((w) => `- ${w}`).join("\n")}\n` : "");
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
else console.log(md);
if (report.failed.length && !report.done.length && !report.paused.length) process.exitCode = 1;
