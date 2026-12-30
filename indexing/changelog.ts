// The changelog: what each new version of an official GW download changed, by army, so the bot can answer "what are
// the biggest changes in the dataslate?" and "what changed for Orks?". Run by the rules indexing workflow after the
// PDFs are indexed (indexing/main.ts).
//
// Re-indexing a document deletes its old chunks, so each fully indexed version's chunks are first copied to
// chunk_archive. A new version is then compared with the one before it, section by section and sentence by sentence
// (so text that only reflowed onto other lines doesn't count as changed), and every section with added or removed
// text becomes a rule_changes row. A document that appears for the first time (a new Balance Dataslate) is all new,
// so each of its sections is a change. Nothing is embedded: this uses none of the Workers AI allowance.
//
// The Actions logs are public: log titles and counts only, never rules text.

import { ONLINE_CORE_RULES_DOC } from "../workers/shared/coreRules";
import { FACTIONS, type Faction } from "../workers/bot/src/glossaryData";
import { resolveFactionByName } from "../workers/bot/src/glossary";

type Query = <Row>(sql: string, params?: unknown[]) => Promise<Row[]>;

/**
 * Documents first seen on or after this day are new documents, so all their text is a change. Anything older that has
 * no earlier version archived was already there when the changelog started, and is a baseline to compare against.
 */
export const TRACKING_START = "2026-12-09";
/** Categories whose documents are not compared: community text and terrain maps. */
export const SKIPPED_CATEGORIES = ["wahapedia", "rapid-ingress", "terrain-area-footprints"];
/**
 * The online Core Rules aren't compared either: GW's update log lists every change to them, and a first copy of the
 * whole text isn't a change.
 */
export const SKIPPED_DOCS = [ONLINE_CORE_RULES_DOC];
/** Each row's added and removed text is cut to this, so one rewritten codex can't fill the table. */
export const MAX_CHANGE_CHARS = 4_000;
/** Versions compared per run: a first run after many updates finishes over several runs. */
export const MAX_VERSIONS_PER_RUN = 40;

export interface ArchivedChunk {
  chunk_id: string;
  page: number;
  heading: string | null;
  text: string;
}

export interface ChangeEntry {
  faction: string | null;
  heading: string | null;
  page: number | null;
  added: string;
  removed: string;
}

// ---- factions ----

/** Words around an army's name in a heading: "ADEPTA SORORITAS UPDATES", "Faction Pack: Orks", "CODEX: NECRONS". */
const FACTION_NOISE = /\b(?:faction\s+pack|codex(?:\s+supplement)?|index|rules?\s+updates?|updates?|errata|faqs?|points|balance|dataslate|changes?|legends)\b|[:–—-]/gi;

/** The army a heading (or a document title) names, and nothing else: "SPACE WOLVES" or "Faction Pack: Space Wolves". */
export function factionOfHeading(heading: string | null | undefined): Faction | null {
  if (!heading) return null;
  const bare = heading.replace(/[‘’]/g, "'").replace(FACTION_NOISE, " ").replace(/\s+/g, " ").trim();
  if (bare.length < 3 || bare.length > 40) return null;
  return resolveFactionByName(bare);
}

/** Headings that end an army's part of a multi-army document: the core and general rules after it aren't that army's. */
export const GENERAL_HEADING = /^(?:core rules|universal|general|introduction|missions?|matched play|pariah nexus|chapter approved|force dispositions?|terrain|designer'?s notes?|balance dataslate|contents)\b/i;

/** The army a whole document is about, from its title ("Faction Pack: Orks", "Space Marines"), if it is about one. */
export function documentFaction(title: string): string | null {
  return factionOfHeading(title)?.key ?? null;
}

// ---- comparing ----

/** One section of a document version: a heading and the sentences under it, in reading order. */
export interface Section {
  key: string;
  faction: string | null;
  heading: string | null;
  page: number;
  sentences: string[];
}

const chunkOrder = (a: ArchivedChunk, b: ArchivedChunk) => {
  const [, , pa, na] = a.chunk_id.split(":").map(Number);
  const [, , pb, nb] = b.chunk_id.split(":").map(Number);
  return a.page - b.page || (pa ?? 0) - (pb ?? 0) || (na ?? 0) - (nb ?? 0);
};

/** Text as compared: one kind of quote and dash, single spaces, no soft hyphens. */
export function normalize(s: string): string {
  return s
    // Text indexed before cleaning has a replacement character where the PDF had a full stop, and control characters
    // between words.
    .replace(/\ufffd(?=\s|$)/g, ".")
    .replace(/\ufffd/g, " ")
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, " ")
    .replace(/[­​]/g, "")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‑‐–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Sentences and bullet points, so a reworded paragraph changes only the sentences that were reworded, and text that
 * merely reflowed onto other lines is the same text.
 */
export function sentences(text: string): string[] {
  const joined = normalize(text.replace(/-\n(?=[a-z])/g, "").replace(/\n/g, " "));
  return joined
    .split(/\s*[▪•■]\s*|(?<=[.!?:'"])\s+(?=["'(]?[A-Z0-9])/)
    .map((s) => s.trim())
    .filter((s) => /[A-Za-z].*[A-Za-z]/.test(s));
}

/**
 * A document version as sections. A heading that names an army (in a document about many) starts that army's part;
 * a general heading ends it. A section's key is its army and heading, so "DATASHEETS" under each army are told apart;
 * a heading used more than once for the same army gives several sections with one key (see compareVersions).
 */
export function sectionsOf(chunks: ArchivedChunk[], docFaction: string | null): Section[] {
  const out: Section[] = [];
  let army: string | null = docFaction;
  let last = null as Section | null;
  for (const c of [...chunks].sort(chunkOrder)) {
    const heading = c.heading ? normalize(c.heading) : null;
    if (!docFaction && heading !== last?.heading) {
      const named = factionOfHeading(heading);
      if (named) army = named.key;
      else if (heading && GENERAL_HEADING.test(heading)) army = null;
    }
    if (!last || heading !== last.heading || army !== last.faction) {
      last = { key: `${army ?? ""}|${(heading ?? "").toLowerCase()}`, faction: army, heading, page: c.page, sentences: [] };
      out.push(last);
    }
    last.sentences.push(...sentences(c.text));
  }
  return out;
}

/**
 * What two sentences are compared by: without spaces and sentence punctuation, which text indexed before cleaning
 * gets wrong (stray characters where the new text has full stops). Symbols that carry rules (+, -, ") still count.
 */
export const compareKey = (s: string) => s.toLowerCase().replace(/[\s.,;:!?]+/g, "");

/** The sentences of `a` that `b` lacks, counting repeats, in `a`'s order. */
function missingFrom(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const s of b) left.set(compareKey(s), (left.get(compareKey(s)) ?? 0) + 1);
  return a.filter((x) => {
    const s = compareKey(x);
    const n = left.get(s) ?? 0;
    if (n > 0) {
      left.set(s, n - 1);
      return false;
    }
    return true;
  });
}

function cut(parts: string[]): string {
  const s = parts.join(" ");
  return s.length <= MAX_CHANGE_CHARS ? s : `${s.slice(0, MAX_CHANGE_CHARS - 1).replace(/\s+\S*$/, "")}…`;
}

/**
 * What changed between two versions of a document, one entry per section with text added or removed. Sections are
 * matched by army and heading; one whose heading changed counts as removed and added.
 */
export function compareVersions(previous: ArchivedChunk[], current: ArchivedChunk[], docFaction: string | null): ChangeEntry[] {
  const before = sectionsOf(previous, docFaction);
  const after = sectionsOf(current, docFaction);
  // Pairs of old and new sections with the same army and heading, those sharing the most sentences first, so a new
  // section with a repeated heading ("UPDATES") can't shift every later one onto the wrong partner. What is left of
  // each heading is then paired in reading order (a section reworded through and through still has one partner).
  const partner = new Map<Section, Section>();
  const used = new Set<Section>();
  const pairs: { o: Section; n: Section; shared: number }[] = [];
  for (const n of after) {
    for (const o of before) {
      if (o.key !== n.key) continue;
      const shared = o.sentences.length - missingFrom(o.sentences, n.sentences).length;
      if (shared > 0) pairs.push({ o, n, shared });
    }
  }
  pairs.sort((a, b) => b.shared - a.shared);
  for (const { o, n } of pairs) {
    if (used.has(o) || partner.has(n)) continue;
    partner.set(n, o);
    used.add(o);
  }
  for (const n of after) {
    if (partner.has(n)) continue;
    const o = before.find((x) => x.key === n.key && !used.has(x));
    if (o) {
      partner.set(n, o);
      used.add(o);
    }
  }
  const out: ChangeEntry[] = [];
  for (const s of after) {
    const old = partner.get(s) ?? null;
    const added = missingFrom(s.sentences, old?.sentences ?? []);
    const removed = old ? missingFrom(old.sentences, s.sentences) : [];
    if (added.length || removed.length) out.push({ faction: s.faction, heading: s.heading, page: s.page, added: cut(added), removed: cut(removed) });
  }
  for (const o of before) {
    if (!used.has(o) && o.sentences.length) out.push({ faction: o.faction, heading: o.heading, page: null, added: "", removed: cut(o.sentences) });
  }
  return out;
}

/** A document seen for the first time: every section is new. */
export function wholeDocument(current: ArchivedChunk[], docFaction: string | null): ChangeEntry[] {
  return sectionsOf(current, docFaction)
    .filter((s) => s.sentences.length)
    .map((s) => ({ faction: s.faction, heading: s.heading, page: s.page, added: cut(s.sentences), removed: "" }));
}

// ---- the job ----

export interface ChangelogReport {
  archived: number;
  compared: { title: string; changes: number }[];
  newDocuments: { title: string; changes: number }[];
  baselines: number;
}

interface PendingVersion {
  doc_id: string;
  doc_version: string;
  title: string;
  url: string;
  category: string;
  created_at: string | null;
  last_updated: string | null;
  current_file: string;
}

const ROWS_PER_INSERT = 8;

/**
 * Archives every fully indexed official document version, then compares each newly archived version with the one
 * before it and records what changed.
 */
export async function updateChangelog(query: Query, opts: { now?: Date; log?: (line: string) => void } = {}): Promise<ChangelogReport> {
  const now = (opts.now ?? new Date()).toISOString();
  const log = opts.log ?? (() => {});
  // Our own constants, written into the SQL so both statements below can share it; checked, never rewritten.
  for (const c of SKIPPED_CATEGORIES) if (!/^[a-z0-9_-]+$/.test(c)) throw new Error(`Unexpected category name ${c}`);
  for (const d of SKIPPED_DOCS) if (!/^[a-z0-9:_-]+$/.test(d)) throw new Error(`Unexpected document id ${d}`);
  const skipped = SKIPPED_CATEGORIES.map((c) => `'${c}'`).join(", ");
  // Only versions whose indexing finished: a half-indexed version would look like it had lost most of its text.
  const live = `SELECT d.object_id, d.file FROM documents d
     JOIN index_jobs j ON j.object_id = d.object_id AND j.file = d.file AND j.status = 'done'
     WHERE d.category NOT IN (${skipped}) AND d.object_id NOT IN (${SKIPPED_DOCS.map((d) => `'${d}'`).join(", ")})`;
  // A live version re-indexed by hand (FORCE) may be chunked differently now. Its archive follows the chunks, so the
  // next version is compared with the text as it is now chunked: chunks that are gone leave the archive, and changed
  // ones are rewritten. A version with no chunks at all keeps its archive whole: that is what the archive is for.
  await query(
    `DELETE FROM chunk_archive WHERE (doc_id, doc_version) IN (${live})
       AND NOT EXISTS (SELECT 1 FROM chunks c WHERE c.id = chunk_archive.chunk_id)
       AND EXISTS (SELECT 1 FROM chunks c WHERE c.doc_id = chunk_archive.doc_id AND c.doc_version = chunk_archive.doc_version)`,
  );
  const archived = await query<{ n: number }>(
    `INSERT INTO chunk_archive (chunk_id, doc_id, doc_version, page, heading, text, archived_at)
     SELECT c.id, c.doc_id, c.doc_version, c.page, c.heading, c.text, ?1
     FROM chunks c
     JOIN (${live}) v ON v.object_id = c.doc_id AND v.file = c.doc_version
     WHERE true
     ON CONFLICT (chunk_id) DO UPDATE SET page = excluded.page, heading = excluded.heading, text = excluded.text
       WHERE chunk_archive.text IS NOT excluded.text OR chunk_archive.heading IS NOT excluded.heading OR chunk_archive.page IS NOT excluded.page
     RETURNING 1 AS n`,
    [now],
  );
  const report: ChangelogReport = { archived: archived.length, compared: [], newDocuments: [], baselines: 0 };

  const pending = await query<PendingVersion>(
    `SELECT a.doc_id, a.doc_version, d.title, d.url, d.category, d.created_at, d.last_updated, d.file AS current_file
     FROM (SELECT doc_id, doc_version, MIN(archived_at) AS first_at FROM chunk_archive GROUP BY doc_id, doc_version) a
     JOIN documents d ON d.object_id = a.doc_id
     WHERE NOT EXISTS (SELECT 1 FROM doc_releases r WHERE r.doc_id = a.doc_id AND r.doc_version = a.doc_version)
     ORDER BY a.first_at, a.doc_id
     LIMIT ${MAX_VERSIONS_PER_RUN}`,
  );

  for (const v of pending) {
    const [prev] = await query<{ doc_version: string }>(
      "SELECT doc_version FROM doc_releases WHERE doc_id = ?1 AND doc_version != ?2 ORDER BY compared_at DESC, rowid DESC LIMIT 1",
      [v.doc_id, v.doc_version],
    );
    const released = (v.doc_version === v.current_file ? v.last_updated : null) ?? now.slice(0, 10);
    const docFaction = documentFaction(v.title);
    const current = await chunksOf(query, v.doc_id, v.doc_version);
    let status: "baseline" | "new-document" | "compared";
    let entries: ChangeEntry[] = [];
    if (prev) {
      status = "compared";
      entries = compareVersions(await chunksOf(query, v.doc_id, prev.doc_version), current, docFaction);
    } else if ((v.created_at ?? "") >= TRACKING_START) {
      status = "new-document";
      entries = wholeDocument(current, docFaction);
    } else {
      status = "baseline";
    }
    // Rows first: if a write fails part way, the version has no doc_releases row yet and is compared again next run.
    await query("DELETE FROM rule_changes WHERE source = 'document' AND ref = ?1 AND version = ?2", [v.doc_id, v.doc_version]);
    for (let i = 0; i < entries.length; i += ROWS_PER_INSERT) {
      const rows = entries.slice(i, i + ROWS_PER_INSERT);
      const params = rows.flatMap((e) => [v.doc_id, v.doc_version, v.title, v.url, released, e.faction, e.heading, e.page, e.added, e.removed, now]);
      const values = rows.map((_, j) => `('document', ${Array.from({ length: 11 }, (_, k) => `?${j * 11 + k + 1}`).join(", ")})`).join(", ");
      await query(
        `INSERT INTO rule_changes (source, ref, version, title, url, released, faction, heading, page, added, removed, created_at) VALUES ${values}`,
        params,
      );
    }
    await query(
      `INSERT INTO doc_releases (doc_id, doc_version, title, released, previous_version, status, changes, compared_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      [v.doc_id, v.doc_version, v.title, released, prev?.doc_version ?? null, status, entries.length, now],
    );
    if (status === "baseline") report.baselines++;
    else {
      (status === "compared" ? report.compared : report.newDocuments).push({ title: v.title, changes: entries.length });
      log(`${status === "compared" ? "Compared" : "New document"} ${v.title}: ${entries.length} changed section(s)`);
    }
  }
  return report;
}

async function chunksOf(query: Query, docId: string, version: string): Promise<ArchivedChunk[]> {
  return query<ArchivedChunk>("SELECT chunk_id, page, heading, text FROM chunk_archive WHERE doc_id = ?1 AND doc_version = ?2", [docId, version]);
}

/** A Markdown summary for the Actions run page. Titles and counts only. */
export function changelogSummary(r: ChangelogReport): string {
  const lines = [`- Changelog: ${r.archived} chunk(s) archived, ${r.baselines} baseline version(s)`];
  for (const c of r.compared) lines.push(`  - Updated: ${c.title} (${c.changes} changed section(s))`);
  for (const c of r.newDocuments) lines.push(`  - New: ${c.title} (${c.changes} section(s))`);
  return lines.join("\n") + "\n";
}

/** Every army key the changelog can tag, for tests and the bot. */
export const FACTION_KEYS = new Set(FACTIONS.map((f) => f.key));
