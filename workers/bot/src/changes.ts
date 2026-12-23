// Answers "what changed?" questions ("biggest changes in the dataslate", "what changed for Space Wolves?", "did
// Guilliman go up?") from the changelog: rule_changes, written by indexing/updateLog.ts (GW's official rules update
// log), indexing/changelog.ts (what each new version of an official download changed, by army and section) and
// indexing/updateArticles.ts (Warhammer Community articles about the update). The changes go to Claude as extra sources beside the usual rules search.

import { FACTIONS } from "./glossaryData";
import type { Glossary } from "./glossary";
import type { Source } from "./retrieve";

export interface ChangeRow {
  id: number;
  /** official-log: GW's rules update log; document: our comparison of two PDF versions; article: a preview article. */
  source: "official-log" | "document" | "article";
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

/** What the changelog holds: so an answer can say which update it is about, and when the newest isn't in yet. */
export interface ChangelogStatus {
  /** The current version of GW's official rules update log, when it has been read. */
  latestLog?: { version: string; released: string } | null;
  /** The newest update whose documents were compared: its date and the documents it changed. */
  latestDocuments: { released: string; titles: string[] } | null;
  /** The newest Warhammer Community update articles read, newest first. */
  latestArticles: { published: string | null; title: string }[];
}

export interface ChangeStore {
  /**
   * Changes released on or after `since` (YYYY-MM-DD), newest first: for the given armies and general changes only,
   * or every army's when none are given. Text is cut to what a source can hold.
   */
  ruleChanges(since: string, armies: string[]): Promise<ChangeRow[]>;
  changelogStatus(): Promise<ChangelogStatus>;
}

/** Changes released this many days before the newest one belong to the same update (previews come days early). */
export const UPDATE_WINDOW_DAYS = 21;
/** Most change text sent to Claude for one question. */
export const MAX_CHANGE_CHARS = 32_000;
/** Most change sources for one question. */
export const MAX_CHANGE_SOURCES = 80;
/** Per source: core and general changes get more room than one army's in an overview. */
const GENERAL_CHARS = 1_000;
/**
 * An update-log row is sent whole (indexing/updateLog.ts MAX_ROW_CHARS) for one army's changes, rows the question
 * names, and core errata. An overview clips each army's rows to fit every army in; the clip ends in "…".
 */
export const OFFICIAL_CHARS = 1_200;
const ARMY_CHARS = 900;
const OVERVIEW_ARMY_CHARS = 450;
/** An army's points changes in an overview: the header and its two or three biggest moves. */
const OVERVIEW_POINTS_CHARS = 300;

const CHANGE_QUESTION = new RegExp(
  [
    "data[ -]?slates?", "balance (?:update|pass|changes?)", "(?:biggest|big|main|major|key|largest) (?:\\S+ ){0,3}changes(?! when| if)",
    "what(?:s|'s|’s| is)? new(?: (?:for|with|after|since)\\b| in (?!\\d|the rules\\b|\\S+ edition\\b)|\\s*\\??\\s*$)", "what(?:s|'s|’s| has| have)? changed",
    "changes? (?:to|for|in) ", "changed (?:for|in|with)", "(?:nerfed|buffed)\\b", "(?:nerfs|buffs) (?:to|for|in)\\b",
    "(?:cost|costs) (?:more|less) (?:now|after|in the)", "(?:cheaper|more expensive) (?:now|after|in the)",
    "points? (?:changes?|increases?|decreases?|drops?|hikes?|cuts?|update)", "(?:go|goes|went|gone|going) (?:up|down) in points",
    "(?:latest|newest|new|recent|december|this|last) (?:update|errata|faqs?|changes)", "rules updates?", "patch notes",
    // Past-tense and "recently" phrasings: "how did CSM recently change?", "has Abaddon changed?", "did Orks change at
    // all?", "what got updated for Necrons?". Present tense ("how does Stealth change hit rolls?") stays a rules question.
    "how (?:did|has|have) (?:\\S+ ){1,6}chang(?:e|ed)\\b", "^(?:has|have) (?:\\S+ ){1,6}(?:been )?(?:changed|updated)\\b",
    "did (?:\\S+ ){1,6}(?:get )?(?:change|changed|updated?)(?= at all| recently| lately| in the| with the|\\s*[?!.]*\\s*$)",
    "recent(?:ly)? (?:\\S+ )?(?:changed?|changes|updated?|tweaked|errata'?d|nerfed|buffed)\\b",
    "(?:changed?|updated) (?:recently|lately)\\b", "got (?:changed|updated|reworked|tweaked)\\b",
    "what(?:s|'s|’s| is) different (?:now|after|since|in the (?:latest|new|recent))\\b",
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
  "changes", "changed", "change", "dataslate", "dataslates", "data", "slate", "slates", "balance", "main", "major", "largest", "key", "new", "whats", "what's", "what’s", "update", "updates", "points", "point", "about", "army", "armies",
  "rules", "rule", "latest", "december", "anything", "were", "been", "into", "more", "less", "cost", "costs", "went",
  "nerfed", "buffed", "nerf", "buff", "nerfs", "buffs", "biggest", "major", "important", "list", "tell", "give",
]);

/** Words of army names: the army filter already uses them, and as keywords they'd only favour rows that repeat them. */
const ARMY_WORDS = new Set(FACTIONS.flatMap((f) => [f.name, ...f.names]).flatMap((n) => n.toLowerCase().split(/\s+/)));

/** Words in the question worth looking for in the changes: "Guilliman", "Thunderwolf", "Stealth". */
export function keywords(question: string): string[] {
  return [...new Set(question.toLowerCase().match(/[a-z][a-z'’-]{3,}/g) ?? [])].filter((w) => !STOP.has(w) && !ARMY_WORDS.has(w));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Scores rows by how many of the question's words they mention, as whole words: "data" must not find "Datasheets". */
function mentionScorer(words: string[]): (row: ChangeRow) => number {
  // Whole words, give or take a plural: "stratagem" finds "Stratagems", "operatives" finds "Operative".
  const res = words.map((w) => {
    const forms = new Set([w, ...[w.replace(/ies$/, "y"), w.replace(/y$/, "ies"), w.replace(/es$/, ""), w.replace(/s$/, "")].filter((f) => f.length > 3)]);
    return new RegExp(`(?<![a-z])(?:${[...forms].map(escapeRe).join("|")})(?:s|es)?(?![a-z])`, "i");
  });
  const scores = new Map<number, number>();
  return (row) => {
    let n = scores.get(row.id);
    if (n === undefined) {
      const hay = `${row.heading ?? ""} ${row.added} ${row.removed}`;
      n = res.filter((re) => re.test(hay)).length;
      scores.set(row.id, n);
    }
    return n;
  };
}

/** Most armies a question's own words may point to before it counts as a general question ("Stealth"). */
const MAX_INFERRED_ARMIES = 2;

/**
 * The armies whose changes mention every one of the question's words (a unit or character name), and their main
 * armies, when there are only one or two; otherwise none.
 */
export function armiesNamedBy(rows: ChangeRow[], words: string[]): Set<string> {
  if (!words.length) return new Set();
  const score = mentionScorer(words);
  // A core change that mentions them too ("Overwatch") makes it a general question.
  if (rows.some((r) => !r.faction && score(r) === words.length)) return new Set();
  const found = new Set(rows.filter((r) => r.faction && score(r) === words.length).map((r) => r.faction!));
  if (!found.size || found.size > MAX_INFERRED_ARMIES) return new Set();
  for (const k of [...found]) {
    const parent = FACTION_BY_KEY.get(k)?.parent;
    if (parent) found.add(parent);
  }
  return found;
}

/** FAQs answer questions about rules; they change less than errata do, so an overview gives them the least room. */
export function isFaq(row: Pick<ChangeRow, "heading">): boolean {
  return /\bFAQs?\b|\bfrequently asked\b/i.test(row.heading ?? "");
}

/** An army's points changes from the Munitorum Field Manual (indexing/officialPoints.ts, heading "Points"). */
export function isPoints(row: Pick<ChangeRow, "heading" | "source">): boolean {
  return row.source === "official-log" && row.heading === "Points";
}

/**
 * How much a change says about an update's biggest changes. First the sections of GW's own articles, which pick out
 * the headline changes (for the core rules, and for each army); then errata from the official log; then our
 * comparisons of the documents and the articles' untitled intros; then FAQs. All of it is Games Workshop's; the
 * official log still wins on wording (SOURCE_RANK, and the prompt).
 */
function overviewRank(row: ChangeRow): number {
  if (isFaq(row)) return 3;
  if (row.source === "article") return row.heading ? 0 : 2;
  return row.source === "official-log" ? 1 : 2;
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
 * A document reissued twice inside one update has rows for each version. Rows from older versions are kept (they are
 * diffs, so the newer version may well still hold their change) but say which version they came from, and lose their
 * page, since pages move between versions. They are cited as the newest version, whose text they are part of now.
 */
export function newestFirst(rows: ChangeRow[]): ChangeRow[] {
  const newest = new Map<string, ChangeRow>();
  for (const r of rows) {
    if (r.source !== "document") continue;
    const n = newest.get(r.ref);
    if (!n || r.released > n.released || (r.released === n.released && r.id > n.id)) newest.set(r.ref, r);
  }
  return rows.map((r) => {
    const latest = r.source === "document" ? newest.get(r.ref) : undefined;
    if (!latest || r.version === latest.version) return r;
    const note = `(From the ${r.released} version; the ${latest.released} version may have changed this section again.) `;
    return { ...r, version: latest.version, page: null, added: r.added ? note + r.added : r.added, removed: r.added ? r.removed : note + r.removed };
  });
}

/**
 * Whether a comparison is of a terrain diagram. The Event Companion's layout pages have only labels and measurements for
 * text ("AB EF GH 4\""): what a row says is in its heading, which names the missions the layout is for.
 */
function isDiagram(row: ChangeRow): boolean {
  return row.source === "document" && /\blayout\b/i.test(row.heading ?? "") && !/\p{L}{3}/u.test(`${row.added} ${row.removed}`);
}

/** Each document's changed diagrams as one row that lists them: dozens of rows of labels would fill an overview. */
function mergeDiagrams(rows: ChangeRow[], diagrams: Set<number>): ChangeRow[] {
  const byDoc = new Map<string, ChangeRow[]>();
  for (const r of rows) if (diagrams.has(r.id)) byDoc.set(r.ref, [...(byDoc.get(r.ref) ?? []), r]);
  const merged = [...byDoc.values()].map((all): ChangeRow => {
    const names = new Map<string, string>();
    // The new version's headings first. A matchup's layouts A, B and C are one name.
    for (const r of [...all].sort((a, b) => Number(!a.added) - Number(!b.added))) {
      const name = r.heading!.replace(/\b(?:force disposition mission|layout [a-c])\b/gi, " ").replace(/\s+/g, " ").trim();
      if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    }
    const newest = all.reduce((a, b) => (b.released > a.released ? b : a));
    return { ...newest, heading: "Terrain layout diagrams", page: null, added: `Layout pages that differ from the version before: ${[...names.values()].join("; ")}`, removed: "" };
  });
  return [...rows.filter((r) => !diagrams.has(r.id)), ...merged];
}

/** The room a comparison needs to be sent whole, given how changeSource shares it: removed text gets at most a third. */
function documentChars(row: ChangeRow): number {
  const removed = row.removed ? row.removed.length + "Removed: ".length : 0;
  return row.added ? Math.max(row.removed.length * 3, row.added.length + removed) : row.removed.length;
}

/** GW's own update log first, then the PDF comparisons, then the previews: official text before commentary. */
const SOURCE_RANK: Record<ChangeRow["source"], number> = { "official-log": 0, document: 1, article: 2 };

/**
 * The changes to send for a question. About one army (or a unit only one army has): that army's changes, and general
 * ones that name it. Otherwise an overview: core and general changes first, then a little of every army's, taking
 * turns so each army gets a look-in, and general FAQs last. Rows that mention the question's own words ("Stealth",
 * "Guilliman") go first.
 */
export function pickChanges(rows: ChangeRow[], armies: Set<string>, words: string[]): Picked[] {
  // Told from the text as stored: newestFirst may put a note in front of it.
  const diagrams = new Set(rows.filter(isDiagram).map((r) => r.id));
  // Newest first; on the same day, official before commentary.
  rows = mergeDiagrams(newestFirst(rows), diagrams).sort((a, b) => (a.released < b.released ? 1 : a.released > b.released ? -1 : SOURCE_RANK[a.source] - SOURCE_RANK[b.source]));
  const score = mentionScorer(words);
  const byScore = (a: ChangeRow, b: ChangeRow) => score(b) - score(a);
  // whole: an update-log row may be sent whole (one army's changes, or ones the question names); an overview clips it.
  let ordered: { row: ChangeRow; cap: number; whole?: boolean; general?: boolean }[];
  if (armies.size) {
    ordered = rows.filter((r) => namesArmy(r, armies)).sort(byScore).map((row) => ({ row, cap: ARMY_CHARS, whole: true }));
  } else {
    // Overview: core and general changes, then every army's in turns, each army's most telling change first, and
    // general FAQs last. Stable sorts keep newest-first within a rank.
    const byRank = (a: ChangeRow, b: ChangeRow) => overviewRank(a) - overviewRank(b);
    const general = rows.filter((r) => !r.faction).sort(byRank);
    const byArmy = new Map<string, ChangeRow[]>();
    for (const r of rows) if (r.faction) byArmy.set(r.faction, [...(byArmy.get(r.faction) ?? []), r]);
    // Each army's first turn is its most telling rule change and the start of its points changes (biggest moves
    // first), so an overview can say which way every army's points went; the rest follow in later turns.
    const lists: ChangeRow[][] = [];
    const turns: { row: ChangeRow; cap: number }[] = [];
    for (const l of byArmy.values()) {
      const rest = l.filter((r) => !isPoints(r)).sort(byRank);
      const points = l.filter(isPoints);
      if (rest[0]) turns.push({ row: rest[0], cap: OVERVIEW_ARMY_CHARS });
      if (points[0]) turns.push({ row: points[0], cap: OVERVIEW_POINTS_CHARS });
      lists.push([...rest.slice(1), ...points.slice(1)]);
    }
    for (let i = 0; lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i]) turns.push({ row: l[i]!, cap: OVERVIEW_ARMY_CHARS });
    const relevant = rows.filter((r) => score(r) > 0).sort(byScore);
    ordered = [
      ...relevant.map((row) => ({ row, cap: ARMY_CHARS, whole: true })),
      // Core errata go whole, like a one-army question's: they are what an overview is mostly about.
      ...general.filter((r) => !isFaq(r)).map((row) => ({ row, cap: GENERAL_CHARS, whole: true, general: true })),
      ...turns,
      ...general.filter(isFaq).map((row) => ({ row, cap: OVERVIEW_ARMY_CHARS })),
    ];
  }
  const out: Picked[] = [];
  const seen = new Set<number>();
  let total = 0;
  let generalTotal = 0;
  for (const { row, cap, whole, general } of ordered) {
    if (seen.has(row.id) || out.length >= MAX_CHANGE_SOURCES || total >= MAX_CHANGE_CHARS) continue;
    // Core and general changes take at most half an overview, so every army still gets its turn.
    if (general && generalTotal >= MAX_CHANGE_CHARS / 2) continue;
    seen.add(row.id);
    const room = Math.min(whole && row.source === "official-log" ? Math.max(cap, OFFICIAL_CHARS) : cap, MAX_CHANGE_CHARS - total);
    if (room < 150) break;
    // A short change takes only the room it needs, leaving the rest for other armies.
    const chars = Math.min(room, row.source === "document" ? documentChars(row) : row.added.length);
    out.push({ row, chars });
    total += chars;
    if (general) generalTotal += chars;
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
  // "Death Guard – DATASHEETS", but not "Death Guard – Death Guard" or "Necrons – Codex: Necrons – Errata" when the
  // heading already names the army.
  const escaped = army?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const own = army && row.heading && new RegExp(`^(?:(?:codex|index)(?: supplement)?:\\s*)?${escaped}\\b`, "i").test(row.heading.replace(/[‘’]/g, "'"));
  const heading = [own ? null : army, row.heading].filter(Boolean).join(" – ") || null;
  let text: string;
  if (row.source !== "document") {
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
    kind: row.source === "article" ? "update-article" : row.source === "official-log" ? "update-log" : "change-log",
    updated: row.released,
  };
}

function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * 86400_000).toISOString().slice(0, 10);
}

export interface ChangeContext {
  sources: Source[];
  /** The changelog row behind each source, in the same order (for evals: workers/bot/evals/changes.ts). */
  rows: ChangeRow[];
  status: ChangelogStatus & { today: string };
}

/**
 * The changelog for a "what changed?" question: its sources (keys C1, C2…, renumbered by the caller) and what the
 * changelog holds, or null for any other question. The update is the one whose documents were compared last (or,
 * before any were, the newest articles); its previews from the weeks before it, and anything since, come with it.
 */
export async function changeSourcesFor(question: string, store: ChangeStore, glossary: Glossary, now = new Date()): Promise<ChangeContext | null> {
  if (!isChangeQuestion(question)) return null;
  const status = await store.changelogStatus();
  const today = now.toISOString().slice(0, 10);
  const official = [status.latestLog?.released, status.latestDocuments?.released].filter((d): d is string => !!d).sort().at(-1);
  const anchor = official ?? status.latestArticles.find((a) => a.published)?.published ?? (status.latestArticles.length ? today : null);
  if (!anchor) return { sources: [], rows: [], status: { ...status, today } };
  let armies = questionFactions(question, glossary);
  const words = keywords(question);
  const rows = await store.ruleChanges(daysBefore(anchor, UPDATE_WINDOW_DAYS), [...armies]);
  // "Did Logan Grimnar go up?" names no army the glossary knows, but the changes do: read it as about that army.
  if (!armies.size) armies = armiesNamedBy(rows, words);
  const picked = pickChanges(rows, armies, words);
  return { sources: picked.map((p, i) => changeSource(p, `C${i + 1}`)), rows: picked.map((p) => p.row), status: { ...status, today } };
}

/** Rows read for one question: far more than are sent, so the army filter in pickChanges has all it needs. */
export const MAX_CHANGE_ROWS = 1_000;

/** Reads the changelog from D1. */
export function d1ChangeStore(db: D1Database): ChangeStore {
  return {
    async ruleChanges(since, armies) {
      // An army question reads that army's rows and the general ones (which may name it), whole, so a general change
      // that names the army late in its text is still found. Each row's text is capped at indexing (4,000 characters).
      const only = armies.length ? `AND (faction IS NULL OR faction IN (${armies.map((_, i) => `?${i + 2}`).join(", ")}))` : "";
      const { results } = await db
        .prepare(
          `SELECT id, source, ref, version, title, url, released, faction, heading, page, added, removed
           FROM rule_changes WHERE released >= ?1 AND ref NOT LIKE '%#pending' ${only}
           ORDER BY released DESC, CASE source WHEN 'official-log' THEN 0 WHEN 'document' THEN 1 ELSE 2 END, ref, page, id
           LIMIT ${MAX_CHANGE_ROWS}`,
        )
        .bind(since, ...armies)
        .all<ChangeRow>();
      return results;
    },
    async changelogStatus() {
      const changed = "status IN ('compared', 'new-document') AND changes > 0";
      const { results: docs } = await db
        .prepare(
          `SELECT released, title FROM doc_releases
           WHERE ${changed} AND released = (SELECT MAX(released) FROM doc_releases WHERE ${changed}) ORDER BY title LIMIT 12`,
        )
        .all<{ released: string; title: string }>();
      const { results: articles } = await db
        .prepare("SELECT published, title FROM update_articles ORDER BY published DESC, fetched_at DESC LIMIT 4")
        .all<{ published: string | null; title: string }>();
      const log = await db
        .prepare("SELECT version, released FROM update_log_versions ORDER BY released DESC, fetched_at DESC LIMIT 1")
        .first<{ version: string; released: string }>();
      return {
        latestLog: log ?? null,
        latestDocuments: docs.length ? { released: docs[0]!.released, titles: docs.map((d) => d.title) } : null,
        latestArticles: articles,
      };
    },
  };
}
