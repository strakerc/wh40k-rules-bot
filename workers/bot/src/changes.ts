// Answers "what changed?" questions ("biggest changes in the dataslate", "what changed for Space Wolves?", "did
// Guilliman go up?") from the changelog: rule_changes, written by indexing/changelog.ts (what each new version of an
// official download changed, by army and section) and indexing/updateArticles.ts (Warhammer Community articles
// about the update). The changes go to Claude as extra sources beside the usual rules search.

import { FACTIONS } from "./glossaryData";
import type { Glossary } from "./glossary";
import type { Source } from "./retrieve";

export interface ChangeRow {
  id: number;
  source: "document" | "article";
  ref: string;
  version: string;
  title: string;
  url: string;
  released: string;
  faction: string | null;
  heading: string | null;
  page: number | null;
  added: string;
  removed: string;
}

export interface ChangeStore {
  /** Changes released on or after `since` (YYYY-MM-DD), documents first, in reading order. */
  ruleChanges(since: string): Promise<ChangeRow[]>;
  /** The newest release date in the changelog, or null when it is empty. */
  latestRelease(): Promise<string | null>;
}

/** Changes released this many days before the newest one belong to the same update (previews come days early). */
export const UPDATE_WINDOW_DAYS = 21;
/** Most change text sent to Claude for one question. */
export const MAX_CHANGE_CHARS = 24_000;
/** Most change sources for one question. */
export const MAX_CHANGE_SOURCES = 30;
/** Per source: core and general changes get more room than one army's in an overview. */
const GENERAL_CHARS = 1_500;
const ARMY_CHARS = 900;
const OVERVIEW_ARMY_CHARS = 450;

const CHANGE_QUESTION = new RegExp(
  [
    "dataslate", "balance (?:update|pass|changes?)", "biggest changes", "big changes", "what(?:'s|’s| has| have)? changed",
    "changes? (?:to|for|in) ", "changed (?:for|in|with)", "nerf\\w*", "buff\\w*",
    "points? (?:changes?|increases?|decreases?|drops?|hikes?|cuts?|update)", "(?:go|goes|went|gone|going) (?:up|down) in points",
    "(?:cost|costs) (?:more|less)", "(?:latest|newest|new|recent|december|this|last) (?:update|errata|faqs?|changes)",
    "rules updates?", "patch notes",
  ].map((p) => `\\b${p}`).join("|"),
  "i",
);

/** Whether a question asks what an update changed, rather than how a rule works. */
export function isChangeQuestion(question: string): boolean {
  return CHANGE_QUESTION.test(question);
}

const FACTION_BY_KEY = new Map(FACTIONS.map((f) => [f.key, f]));

/**
 * The armies a question is about: armies it names (by name or shorthand), and the army of a unit or character only
 * one army has ("Guilliman"). A chapter brings its main army, whose changes apply to it too (Space Wolves → Space
 * Marines).
 */
export function questionFactions(question: string, glossary: Glossary): Set<string> {
  const keys = new Set(glossary.factionsIn(question).map((f) => f.key));
  for (const hit of glossary.find(question)) {
    const armies = new Set(hit.meanings.filter((m) => m.kind !== "lore").map((m) => m.faction));
    const [only] = [...armies];
    if (armies.size === 1 && only) {
      const f = FACTIONS.find((x) => x.name === only);
      if (f) keys.add(f.key);
    }
  }
  for (const k of [...keys]) {
    const parent = FACTION_BY_KEY.get(k)?.parent;
    if (parent) keys.add(parent);
  }
  return keys;
}

const STOP = new Set([
  "what", "which", "where", "when", "does", "have", "with", "from", "that", "this", "there", "their", "they", "biggest",
  "changes", "changed", "change", "dataslate", "balance", "update", "updates", "points", "point", "about", "army", "armies",
  "rules", "rule", "latest", "december", "anything", "were", "been", "into", "more", "less", "cost", "costs", "went",
  "nerfed", "buffed", "nerf", "buff", "nerfs", "buffs", "biggest", "major", "important", "list", "tell", "give",
]);

/** Words of army names: the army filter already uses them, and as keywords they'd only favour rows that repeat them. */
const ARMY_WORDS = new Set(FACTIONS.flatMap((f) => [f.name, ...f.names]).flatMap((n) => n.toLowerCase().split(/\s+/)));

/** Words in the question worth looking for in the changes: "Guilliman", "Thunderwolf", "Stealth". */
export function keywords(question: string): string[] {
  return [...new Set(question.toLowerCase().match(/[a-z][a-z'’-]{3,}/g) ?? [])].filter((w) => !STOP.has(w) && !ARMY_WORDS.has(w));
}

function mentions(row: ChangeRow, words: string[]): number {
  const hay = `${row.heading ?? ""} ${row.added} ${row.removed}`.toLowerCase();
  return words.filter((w) => hay.includes(w)).length;
}

function namesArmy(row: ChangeRow, armies: Set<string>): boolean {
  if (row.faction) return armies.has(row.faction);
  const hay = `${row.heading ?? ""} ${row.added} ${row.removed}`.toLowerCase();
  return [...armies].some((k) => FACTION_BY_KEY.get(k)!.names.some((n) => new RegExp(`\\b${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(hay)));
}

export interface Picked {
  row: ChangeRow;
  chars: number;
}

/**
 * The changes to send for a question. About one army (or a unit only one army has): that army's changes, and general
 * ones that name it. Otherwise an overview: core and general changes first, then a little of every army's, taking
 * turns so each army gets a look-in. Rows that mention the question's own words ("Stealth", "Guilliman") go first.
 */
export function pickChanges(rows: ChangeRow[], armies: Set<string>, words: string[]): Picked[] {
  const score = (r: ChangeRow) => mentions(r, words);
  const byScore = (a: ChangeRow, b: ChangeRow) => score(b) - score(a);
  let ordered: { row: ChangeRow; cap: number }[];
  if (armies.size) {
    ordered = rows.filter((r) => namesArmy(r, armies)).sort(byScore).map((row) => ({ row, cap: ARMY_CHARS }));
  } else {
    const general = rows.filter((r) => !r.faction);
    const byArmy = new Map<string, ChangeRow[]>();
    for (const r of rows) if (r.faction) byArmy.set(r.faction, [...(byArmy.get(r.faction) ?? []), r]);
    const turns: ChangeRow[] = [];
    for (let i = 0; [...byArmy.values()].some((l) => l.length > i); i++) for (const l of byArmy.values()) if (l[i]) turns.push(l[i]!);
    const relevant = rows.filter((r) => score(r) > 0).sort(byScore);
    ordered = [
      ...relevant.map((row) => ({ row, cap: ARMY_CHARS })),
      ...general.map((row) => ({ row, cap: GENERAL_CHARS })),
      ...turns.map((row) => ({ row, cap: OVERVIEW_ARMY_CHARS })),
    ];
  }
  const out: Picked[] = [];
  const seen = new Set<number>();
  let total = 0;
  for (const { row, cap } of ordered) {
    if (seen.has(row.id) || out.length >= MAX_CHANGE_SOURCES || total >= MAX_CHANGE_CHARS) continue;
    seen.add(row.id);
    const chars = Math.min(cap, MAX_CHANGE_CHARS - total);
    if (chars < 150) break;
    out.push({ row, chars });
    total += chars;
  }
  return out;
}

function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1)).replace(/\s+\S*$/, "")}…`;
}

/** A change as a source Claude can cite: the document page or the article it came from. */
export function changeSource(p: Picked, key: string): Source {
  const { row } = p;
  const army = row.faction ? FACTION_BY_KEY.get(row.faction)?.name ?? null : null;
  // "Death Guard – DATASHEETS", but not "Death Guard – Death Guard" when the heading is the army's name.
  const own = army && row.heading && row.heading.toLowerCase() === army.toLowerCase();
  const heading = [own ? null : army, row.heading].filter(Boolean).join(" – ") || null;
  let text: string;
  if (row.source === "article") {
    text = clip(row.added, p.chars);
  } else {
    const parts: string[] = [];
    // Removed text matters less than the new wording, so it gets at most a third.
    const removedRoom = row.added ? Math.floor(p.chars / 3) : p.chars;
    const removed = row.removed ? `Removed: ${clip(row.removed, removedRoom)}` : "";
    if (row.added) parts.push(`Added or reworded: ${clip(row.added, p.chars - removed.length)}`);
    if (removed) parts.push(removed);
    text = parts.join("\n");
  }
  const page = row.source === "document" && row.page ? row.page : 0;
  return {
    key,
    chunkId: `change:${row.id}`,
    docId: row.ref,
    docTitle: row.source === "article" ? `Warhammer Community: ${row.title}` : row.title,
    docVersion: row.version,
    page,
    heading,
    text,
    url: page ? `${row.url.split("#")[0]}#page=${page}` : row.url,
    kind: row.source === "article" ? "update-article" : "change-log",
    updated: row.released,
  };
}

function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * 86400_000).toISOString().slice(0, 10);
}

/** The changelog sources for a "what changed?" question (keys C1, C2…, renumbered by the caller), or none. */
export async function changeSourcesFor(question: string, store: ChangeStore, glossary: Glossary): Promise<Source[]> {
  if (!isChangeQuestion(question)) return [];
  const latest = await store.latestRelease();
  if (!latest) return [];
  const rows = await store.ruleChanges(daysBefore(latest, UPDATE_WINDOW_DAYS));
  return pickChanges(rows, questionFactions(question, glossary), keywords(question)).map((p, i) => changeSource(p, `C${i + 1}`));
}

/** Reads the changelog from D1. */
export function d1ChangeStore(db: D1Database): ChangeStore {
  return {
    async ruleChanges(since) {
      const { results } = await db
        .prepare(
          `SELECT id, source, ref, version, title, url, released, faction, heading, page, added, removed FROM rule_changes
           WHERE released >= ?1 ORDER BY source = 'article', released DESC, ref, page, id LIMIT 800`,
        )
        .bind(since)
        .all<ChangeRow>();
      return results;
    },
    async latestRelease() {
      const row = await db.prepare("SELECT MAX(released) AS latest FROM rule_changes").first<{ latest: string | null }>();
      return row?.latest ?? null;
    },
  };
}
