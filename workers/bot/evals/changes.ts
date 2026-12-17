// Evals for "what changed?" questions: which changelog rows the bot hands Claude for a question, checked against
// what a good answer needs. They run two ways:
// - in CI on a made-up update shaped like GW's December 2026 one (workers/bot/test/changeEvals.test.ts);
// - against the live D1 changelog after each indexing run (workers/bot/scripts/eval-changes.ts, "Eval changelog" workflow).
// Failures name cases, kinds and headings only, never rules text: the live eval's logs are public.

import { changeSourcesFor, isChangeQuestion, isFaq, UPDATE_WINDOW_DAYS, type ChangeContext, type ChangeRow, type ChangeStore } from "../src/changes";
import type { Glossary } from "../src/glossary";

/** A row the sources must include: by source, army (null = core/general) and heading. */
export interface Expect {
  source?: ChangeRow["source"];
  faction?: string | null;
  heading?: RegExp;
  /** A rule name the row should mention (a few words, never quoted rules text). */
  mentions?: RegExp;
  /** Rows like this for at least this many armies, not just one. */
  armies?: number;
}

export interface ChangeEval {
  name: string;
  question: string;
  /** Whether it is a "what changed?" question at all. */
  change: boolean;
  /** One-army questions: the armies the sources may cover (plus core/general rows). */
  armies?: string[];
  /** Overviews: at least this many armies covered. */
  minArmies?: number;
  /** Overviews: core and general changes come before army changes, and FAQs after both. */
  ordered?: boolean;
  /** Rows that must be among the sources. */
  include?: Expect[];
  /** Only checked when the official update log's current version is this one: known answers for that update. */
  logVersion?: string;
}

/** Page furniture that must never be a change: other articles' cards, link lists, share buttons. */
const JUNK = /^(?:read more|share\b|revealed\b|christmas countdown|sunday preview|saturday pre-?orders|new edition of)/i;


export const CHANGE_EVALS: ChangeEval[] = [
  // Phrasing: which questions are about an update.
  { name: "the question members asked: biggest data slate changes", question: "what are the biggest data slate changes?", change: true },
  { name: "dataslate as one word", question: "What's in the new dataslate?", change: true },
  { name: "balance update", question: "Summarise the balance update", change: true },
  { name: "what's new", question: "what's new in the December update?", change: true },
  { name: "just what's new", question: "What's new?", change: true },
  { name: "whats new, no apostrophe", question: "whats new for orks", change: true },
  { name: "a rules question that says what is new", question: "What is new to me: how does overwatch work with big guns?", change: false },
  { name: "a rules question about what's new in an edition", question: "What's new in 10th edition charging?", change: false },
  { name: "what's new for an army", question: "What's new in Space Wolves?", change: true },
  { name: "the main changes", question: "What are the main changes?", change: true },
  { name: "a rules question about key rule changes", question: "What are the key rule changes when a unit is Battle-shocked?", change: false },
  { name: "army changes", question: "What changed for Necrons?", change: true },
  { name: "nerfs", question: "Did Tyranids get nerfed?", change: true },
  { name: "points", question: "Did Guilliman go up in points?", change: true },
  { name: "a rules question", question: "Can Orks fire overwatch after a charge?", change: false },
  { name: "a rules question that names data", question: "Where is the data on a datasheet for Lone Operative?", change: false },
  { name: "another rules question", question: "How does Deep Strike work?", change: false },
  { name: "past tense with recently (asked 2026-12-17)", question: "how did CSM recently change?", change: true },
  { name: "has an army changed", question: "Has Abaddon changed?", change: true },
  { name: "did an army change at all", question: "Did Orks change at all?", change: true },
  { name: "what got updated", question: "what got updated for Necrons?", change: true },
  { name: "a rules question about how something changes a roll", question: "How does Stealth change the hit roll?", change: false },
  { name: "a rules question with changed in the middle", question: "If a unit has made a Normal move and changed its formation, can it shoot?", change: false },

  // Points: the Munitorum Field Manual's marked changes (indexing/officialPoints.ts).
  {
    name: "points for one army, December 2026: Necrons' Chronomancer down 10",
    question: "What were the points changes for Necrons?",
    change: true,
    logVersion: "v1.7",
    armies: ["necrons"],
    include: [{ source: "official-log", faction: "necrons", heading: /^Points$/, mentions: /CHRONOMANCER: 60 pts \(down 10\)/ }],
  },
  {
    name: "points for a character in a chapter, December 2026: Logan Grimnar up 20",
    question: "Did Logan Grimnar go up in points?",
    change: true,
    logVersion: "v1.7",
    armies: ["space-wolves", "space-marines"],
    include: [{ source: "official-log", faction: "space-wolves", heading: /^Points$/, mentions: /LOGAN GRIMNAR: 170 pts \(up 20\)/ }],
  },
  {
    name: "an overview includes points changes for most armies",
    question: "What are the biggest changes in the balance update?",
    change: true,
    logVersion: "v1.7",
    include: [{ source: "official-log", heading: /^Points$/, armies: 20 }],
  },

  // Overviews.
  {
    name: "overview: biggest changes cover the core rules first, then every army, FAQs last",
    question: "what are the biggest data slate changes?",
    change: true,
    minArmies: 25,
    ordered: true,
    include: [{ faction: null, source: "official-log", heading: /^Core Rules – Errata/ }, { faction: null, source: "article" }],
  },
  {
    name: "overview, December 2026: GW's core rules article and the core errata",
    question: "What are the biggest changes in the December balance update?",
    change: true,
    logVersion: "v1.7",
    minArmies: 25,
    ordered: true,
    include: [
      { faction: null, source: "article", heading: /stealth/i },
      { faction: null, source: "official-log", heading: /^Core Rules – Errata/ },
    ],
  },

  // One army.
  {
    name: "one army, December 2026: Necrons get Strategic Commander",
    question: "What changed for Necrons?",
    change: true,
    logVersion: "v1.7",
    armies: ["necrons"],
    include: [
      { source: "official-log", faction: "necrons", heading: /^Codex: Necrons – Errata/, mentions: /Strategic Commander/ },
      { source: "document", faction: "necrons" },
    ],
  },
  {
    name: "one army, December 2026: Tyranids",
    question: "What changed for Tyranids in the dataslate?",
    change: true,
    logVersion: "v1.7",
    armies: ["tyranids"],
    include: [{ source: "official-log", faction: "tyranids" }, { source: "document", faction: "tyranids" }],
  },
  {
    name: "one army by its other name, December 2026: Imperial Agents",
    question: "Any changes for Imperial Agents?",
    change: true,
    logVersion: "v1.7",
    armies: ["agents-of-the-imperium"],
    include: [{ faction: "agents-of-the-imperium" }],
  },
  {
    name: "one army by acronym, asked as how it recently changed (2026-12-17)",
    question: "how did CSM recently change?",
    change: true,
    logVersion: "v1.7",
    armies: ["chaos-space-marines"],
    include: [{ source: "official-log", faction: "chaos-space-marines" }, { source: "document", faction: "chaos-space-marines" }],
  },
  {
    name: "a chapter brings its main army",
    question: "What changed for Space Wolves?",
    change: true,
    armies: ["space-wolves", "space-marines"],
  },
];

/** What is wrong with the sources for one case: an empty list when it passes. */
export function checkChangeEval(c: ChangeEval, ctx: ChangeContext | null): string[] {
  const fails: string[] = [];
  if (isChangeQuestion(c.question) !== c.change) fails.push(`taken as ${c.change ? "not " : ""}a change question`);
  if (!c.change) {
    if (ctx) fails.push("got changelog sources for a rules question");
    return fails;
  }
  if (!ctx) return [...fails, "no changelog context"];
  const rows = ctx.rows;
  if (!rows.length) return [...fails, "no changes picked"];

  // Only the latest update: nothing from before its window, measured as changeSourcesFor does, from the official log
  // or the newest compared documents (articles for a later update may come after it).
  const official = [ctx.status.latestLog?.released, ctx.status.latestDocuments?.released].filter((d): d is string => !!d).sort().at(-1);
  const latest = official ?? rows.map((r) => r.released).sort().at(-1)!;
  const from = new Date(Date.parse(`${latest}T00:00:00Z`) - UPDATE_WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
  const stale = rows.filter((r) => r.released < from);
  if (stale.length) fails.push(`${stale.length} change(s) from before the latest update (${stale.map((r) => r.released).join(", ")})`);
  const junk = rows.filter((r) => JUNK.test(r.heading ?? "") || (r.source === "article" && r.added.trim().length < 20 && !r.removed.trim()));
  if (junk.length) fails.push(`page furniture as changes: ${junk.map((r) => r.heading ?? "(no heading)").join("; ")}`);

  if (c.armies) {
    const off = rows.filter((r) => r.faction && !c.armies!.includes(r.faction));
    if (off.length) fails.push(`other armies' changes: ${[...new Set(off.map((r) => r.faction))].join(", ")}`);
  }
  if (c.minArmies) {
    const armies = new Set(rows.map((r) => r.faction).filter(Boolean));
    if (armies.size < c.minArmies) fails.push(`covers ${armies.size} armies, wanted at least ${c.minArmies}`);
  }
  if (c.ordered) {
    const firstArmy = rows.findIndex((r) => r.faction);
    const lastCore = rows.map((r) => !r.faction && !isFaq(r)).lastIndexOf(true);
    if (firstArmy >= 0 && lastCore > firstArmy) fails.push("core changes after army changes");
    const firstFaq = rows.findIndex((r) => !r.faction && isFaq(r));
    if (firstFaq >= 0 && firstFaq < lastCore) fails.push("core FAQs before core errata");
    const armies = new Set(rows.map((r) => r.faction).filter(Boolean));
    if (firstFaq >= 0 && [...armies].some((a) => rows.findIndex((r) => r.faction === a) > firstFaq)) {
      fails.push("core FAQs crowd out an army's changes");
    }
  }
  for (const e of c.include ?? []) {
    const hits = rows.filter(
      (r) =>
        (e.source === undefined || r.source === e.source) &&
        (e.faction === undefined || r.faction === e.faction) &&
        (!e.heading || e.heading.test(r.heading ?? "")) &&
        (!e.mentions || e.mentions.test(`${r.added} ${r.removed}`)),
    );
    const want = JSON.stringify({ source: e.source, faction: e.faction, heading: e.heading?.source, mentions: e.mentions?.source });
    if (!hits.length) fails.push(`missing ${want}`);
    else if (e.armies && new Set(hits.map((r) => r.faction)).size < e.armies) {
      fails.push(`${want} for ${new Set(hits.map((r) => r.faction)).size} armies, wanted at least ${e.armies}`);
    }
  }
  return fails;
}

export interface EvalResult {
  name: string;
  skipped?: string;
  fails: string[];
}

/** Runs every case against a changelog. Known-answer cases for another update than the current one are skipped. */
export async function runChangeEvals(store: ChangeStore, glossary: Glossary, now: Date, cases = CHANGE_EVALS): Promise<EvalResult[]> {
  const status = await store.changelogStatus();
  const out: EvalResult[] = [];
  for (const c of cases) {
    if (c.logVersion && status.latestLog?.version !== c.logVersion) {
      out.push({ name: c.name, skipped: `the update log is at ${status.latestLog?.version ?? "no version"}`, fails: [] });
      continue;
    }
    const ctx = await changeSourcesFor(c.question, store, glossary, now);
    out.push({ name: c.name, fails: checkChangeEval(c, ctx) });
  }
  return out;
}
