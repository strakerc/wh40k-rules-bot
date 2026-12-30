// Entry point for the "Index rules PDFs" workflow (.github/workflows/index.yml).

import { appendFileSync } from "node:fs";
import { Cloudflare } from "./cloudflare";
import { pdfLoader, r2Archive, restCardStore, restDeps, restJobStore } from "./deps";
import { CATEGORY as FP_CATEGORY, updatesAndFaqPages, keptWhole } from "./factionPacks";
import { CATEGORY as RI_CATEGORY, cardLoader, checkRapidIngress, type Card } from "./rapidIngress";
import { checkCommunity, communitySummary, restCommunityStore } from "./community";
import { changelogSummary, updateChangelog } from "./changelog";
import { articlesSummary, checkUpdateArticles } from "./updateArticles";
import { checkUpdateLog, logSummary } from "./updateLog";
import { checkCoreRules, coreRulesLoader, coreRulesSummary, forgetPrevious, type CoreRules, type Undo } from "./coreRulesPage";
import { ONLINE_CORE_RULES_DOC } from "../workers/shared/coreRules";
import { checkOfficialPoints, pointsSummary } from "./officialPoints";
import { dailyCapFrom, restLedger, utcDay } from "./embeddingBudget";
import { runIndexing, summary } from "./run";
import { CATEGORY as WP_CATEGORY } from "./wahapedia";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

const USUAL_BUDGET = 850;
const budget = Number(process.env.CHUNK_BUDGET || USUAL_BUDGET);
if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error("CHUNK_BUDGET must be a positive whole number");
// Shared with the other indexing workflow: both together stay under Workers AI's free daily allowance.
const dailyCap = dailyCapFrom(process.env.DAILY_CHUNK_CAP);
const force = process.env.FORCE?.trim() || undefined;
if (force && force !== "all" && force !== "faction-packs" && !/^(entry::[0-9a-f-]+::[a-z]+|ri::[a-z0-9-]+|gw::[a-z0-9-]+)$/i.test(force)) throw new Error("FORCE must be \"all\", \"faction-packs\" or a document id");

const cf = new Cloudflare({
  apiToken: required("CLOUDFLARE_API_TOKEN"),
  accountId: required("CLOUDFLARE_ACCOUNT_ID"),
  databaseId: required("D1_DATABASE_ID"),
  vectorizeIndex: required("VECTORIZE_INDEX"),
  bucket: required("R2_BUCKET"),
});

// One line per message: a newline in a title or error can't start a workflow command.
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");
const warnings: string[] = [];
const warn = (line: string) => {
  warnings.push(oneLine(line));
  console.log(`::warning::${oneLine(line)}`);
};
// Mission summaries first (at most daily). A failure here never stops the rules PDFs.
let cards = new Map<string, Card>();
let missions = "";
// Off until the ingest Worker that ignores these rows is deployed; otherwise its feed
// comparison would report every mission card as "removed" in the Discord changelog.
if (process.env.RAPID_INGRESS !== "on") missions = "- Rapid Ingress missions: switched off\n";
else try {
  const checked = await checkRapidIngress(restCardStore(cf), { force: force === "all", log: (line) => console.log(oneLine(line)) });
  cards = checked.cards;
  const r = checked.report;
  missions = r.skipped ? "- Rapid Ingress missions: checked within the last day\n" : `- Rapid Ingress missions: ${r.checked} checked, ${r.changed.length} new or changed, ${r.removed} removed\n`;
  for (const f of r.failed) warn(`Rapid Ingress page failed: ${f}`);
} catch (err) {
  warn(`Rapid Ingress check failed: ${err instanceof Error ? err.message : String(err)}`);
}
// Community matchup articles for /matchup (at most daily). Searched as text, never embedded, so they use none of
// the daily embedding cap. A failure here never stops the rules PDFs.
let community = "";
if (process.env.COMMUNITY_ARTICLES !== "on") community = "- Community matchup articles: switched off\n";
else try {
  const r = await checkCommunity(restCommunityStore(cf), { force: force === "all", log: (line) => console.log(oneLine(line)) });
  community = communitySummary(r);
  for (const f of r.failed) warn(`Community articles failed: ${f}`);
} catch (err) {
  warn(`Community articles check failed: ${err instanceof Error ? err.message : String(err)}`);
}
const query = <Row>(sql: string, params?: unknown[]) => cf.query<Row>(sql, params);
// Games Workshop's update log, before the Core Rules: it says when the version they show was released.
let updateLog = "";
try {
  updateLog = logSummary(await checkUpdateLog(query, { log: (line) => console.log(oneLine(line)) }));
} catch (err) {
  warn(`Official update log check failed: ${err instanceof Error ? err.message : String(err)}`);
}
// Games Workshop's online Core Rules, which have the errata the PDF lacks. A failure keeps the copy indexed before.
const ledger = restLedger(cf);
let coreRules: CoreRules | null = null;
const forceCore = force === "all" || force === ONLINE_CORE_RULES_DOC;
const chunks = restDeps(cf, () => Promise.reject(new Error("opens nothing")));
const remove = async (ids: string[]) => {
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500);
    await chunks.deleteVectors(batch); // vectors first: their rows are how they are found
    await chunks.deleteChunks(batch);
  }
};
let undoCore: Undo | undefined;
let core = "";
try {
  const left = dailyCap - (await ledger.used(utcDay(new Date())).catch(() => dailyCap)); // unknown: as if none were left
  const checked = await checkCoreRules(query, { room: Math.min(budget, left), most: Math.min(USUAL_BUDGET, dailyCap), force: forceCore, remove });
  coreRules = checked.rules;
  if (checked.report.waiting && forceCore) warn("Not enough embeddings left to rebuild the online Core Rules; run FORCE again once there are");
  undoCore = checked.undo;
  if (checked.report.gaveUp) warn("Gave up on the changed online Core Rules after repeated failures; the version before stays in use");
  core = coreRulesSummary(checked.report);
} catch (err) {
  warn(`Online Core Rules check failed: ${err instanceof Error ? err.message : String(err)}`);
}
const openCore = coreRulesLoader(coreRules);
const openPdf = pdfLoader({ archive: r2Archive(cf, warn), warn });
const openCard = cardLoader(cards);
// Faction packs are out of date apart from their Rules Updates and FAQs (see factionPacks.ts).
const open: Parameters<typeof restDeps>[1] = async (doc) =>
  doc.category === RI_CATEGORY ? openCard(doc)
  : doc.objectId === ONLINE_CORE_RULES_DOC ? openCore(doc)
  : doc.category === FP_CATEGORY && !keptWhole(doc.title) ? updatesAndFaqPages(await openPdf(doc))
  : openPdf(doc);

let report: Awaited<ReturnType<typeof runIndexing>>;
try {
  report = await runIndexing({
    ...restDeps(cf, open),
    async otherVersionIds(id, keep) {
      if (id === ONLINE_CORE_RULES_DOC) await forgetPrevious(query);
      return chunks.otherVersionIds(id, keep);
    },
  }, restJobStore(cf, { category: WP_CATEGORY, only: false, ...(coreRules ? {} : { except: ONLINE_CORE_RULES_DOC }) }), {
    chunkBudget: budget,
    dailyCap: { ledger, cap: dailyCap },
    force,
    first: ONLINE_CORE_RULES_DOC,
    log: (line) => console.log(oneLine(line)),
  });
} finally {
  // A new version of the Core Rules that couldn't be finished: the one before goes back in use until the next run.
  try {
    if (await undoCore?.()) {
      warn(`The online Core Rules could not be indexed in full; the version before stays in use, and ${forceCore ? "FORCE has to be run again" : "the next run tries again"}`);
    }
  } catch (err) {
    warn(`Could not put the Core Rules' version before back: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// The changelog after indexing, so a version finished this run is compared this run. Text only: no embeddings, so no
// draw on the daily cap. A failure here never fails the run; the next run carries on.
let changelog = "";
try {
  changelog = changelogSummary(await updateChangelog(query, { log: (line) => console.log(oneLine(line)) }));
} catch (err) {
  warn(`Changelog failed: ${err instanceof Error ? err.message : String(err)}`);
}
changelog += updateLog;
try {
  const r = await checkOfficialPoints(query, { log: (line) => console.log(oneLine(line)) });
  changelog += pointsSummary(r);
  for (const f of r.failed) warn(`Official points page failed: ${f}`);
} catch (err) {
  warn(`Official points check failed: ${err instanceof Error ? err.message : String(err)}`);
}
try {
  const r = await checkUpdateArticles(query, { log: (line) => console.log(oneLine(line)) });
  changelog += articlesSummary(r);
  for (const f of r.failed) warn(`Update article failed: ${f}`);
} catch (err) {
  warn(`Update articles check failed: ${err instanceof Error ? err.message : String(err)}`);
}

const md = summary(report, cf.requests) + core + missions + community + changelog + (warnings.length ? `\n### Warnings\n${warnings.map((w) => `- ${w}`).join("\n")}\n` : "");
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
else console.log(md);
// A failed document is retried next run; only fail the workflow when nothing worked at all.
if (report.failed.length && !report.done.length && !report.paused.length) process.exitCode = 1;
