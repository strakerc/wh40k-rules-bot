// Data access for the bot. Reads the ingest Worker's tables (documents, chunks) and owns bot_* tables.

import { d1ChangeStore, type ChangeStore } from "./changes";
import { ONLINE_CORE_RULES_DOC } from "../../shared/coreRules";

export interface ChunkRow {
  id: string;
  doc_id: string;
  page: number;
  heading: string | null;
  text: string;
  doc_version: string;
  title: string;
  url: string;
  current_file: string;
  category: string;
  /** The document's date on the downloads page (YYYY-MM-DD), when known. */
  last_updated: string | null;
  /** 1 when the chunk comes after a "Rules updates" or "FAQs" heading on its page, so it is part of that section. */
  on_update_page: number;
}

export interface CorrectionRow {
  id: number;
  answer_id: string | null;
  question: string;
  correction: string;
  reference: string | null;
  author_id: string;
  author_name: string;
  status: "active" | "verified" | "rejected";
  /**
   * Discord id of the moderator; "forgotten" when the author was wiped with /roster forget; "screen" when Claude
   * found it wasn't a serious rules claim; "pending" while its review card isn't up yet; "expired" when it couldn't
   * be screened in time; "audit" when a maintainer rejected it by hand. All but a moderator's id mean rejected.
   */
  reviewed_by?: string | null;
  /** How Claude sorted it before it counted (a kind from classify.ts); null for older and private corrections. */
  screen?: string | null;
  doc_versions: string; // JSON {doc_id: file}
  created_at: string;
}

export interface AnswerRow {
  id: string;
  user_id: string;
  question: string;
  is_private: number;
  answer: string | null;
  sources: string; // JSON SourceRef[]
  message_id: string | null;
}

export interface SourceRef {
  chunk_id: string;
  doc_id: string;
  doc_version: string;
  /** Summaries are web pages with no real page number; their page is a placeholder. */
  page: number;
  unofficial?: true;
}

export interface NewCorrection {
  answerId: string | null;
  question: string;
  correction: string;
  reference: string | null;
  authorId: string;
  authorName: string;
  docVersions: Record<string, string>;
  createdAt: string;
  /** "reply" when the bot read it from a member's reply; defaults to "button". */
  source?: "button" | "reply";
  /** How Claude sorted it (a kind from classify.ts). Unset when it wasn't screened. */
  screen?: string;
  /**
   * Saved as rejected and never used, with this as reviewed_by: "screen" (Claude found it isn't a serious rules
   * claim), "pending" (accepted, waiting for its review card: activateCorrection makes it count) or "expired" (it
   * couldn't be screened in time). Unset: saved active.
   */
  heldAs?: "screen" | "pending" | "expired";
  /**
   * The Correct this form it came from: one correction per form, however often the job runs. When a correction
   * from this form is already saved, nothing is written and its id is returned.
   */
  interactionId?: string;
}

/**
 * The document versions an answer's cited sources came from, for a note made about it: a note is outdated once one
 * of them is reissued. Warhammer Community articles aren't documents (their id is their address), so they are left
 * out; otherwise a note would count as outdated the moment it was made.
 */
export function docVersionsOf(refs: Pick<SourceRef, "doc_id" | "doc_version">[]): Record<string, string> {
  return Object.fromEntries(refs.filter((s) => !/^https?:/i.test(s.doc_id)).map((s) => [s.doc_id, s.doc_version]));
}

export interface Store extends Partial<ChangeStore> {
  getChunks(ids: string[]): Promise<ChunkRow[]>;
  /** Every live chunk on the given pages, each named by its id prefix ("doc:ver:62:"), in no particular order. */
  chunksOnPages(pagePrefixes: string[]): Promise<ChunkRow[]>;
  /**
   * Every live chunk that may be a rules update, erratum or FAQ, newest documents first. A superset: callers check
   * each with classifyChunk. Cached for a while, since it reads the whole chunks table.
   */
  amendmentCandidates(): Promise<ChunkRow[]>;
  /**
   * The headings of the live Core Rules' chunks (id and heading), the app-only section 25 and Rules Appendix included,
   * so a rule the question names can be looked up by name and the Core Rules searched on their own. Cached for a while;
   * an id from a re-issued document simply isn't found by getChunks.
   */
  coreRuleHeadings(): Promise<{ id: string; heading: string; doc_id: string; doc_version: string }[]>;
  /** Every chunk of GW's online Core Rules in reading order, once they are fully indexed and have replaced the PDFs; else none. */
  onlineCoreRules(): Promise<ChunkRow[]>;
  /** The live chunks that say which Primary Mission each Force Disposition plays against each other (see pairings.ts). */
  missionRows(): Promise<ChunkRow[]>;
  /** The live chunks that are a step of a battle, in the Event Companion and the mission deck (see battleSteps.ts). */
  battleStepRows(): Promise<ChunkRow[]>;
  currentFiles(docIds: string[]): Promise<Record<string, string>>;
  getCorrections(ids: number[]): Promise<CorrectionRow[]>;
  getCorrection(id: number): Promise<CorrectionRow | null>;
  /** The correction made from this Correct this form, if it was saved already. */
  getCorrectionByInteraction(interactionId: string): Promise<CorrectionRow | null>;
  startAnswer(a: { id: string; guildId?: string; channelId?: string; userId: string; question: string; isPrivate: boolean; createdAt: string }): Promise<void>;
  finishAnswer(a: { id: string; answer: string; sources: SourceRef[]; noteIds: number[]; confidence: string; model: string }): Promise<void>;
  setAnswerMessage(id: string, messageId: string): Promise<void>;
  getAnswer(id: string): Promise<AnswerRow | null>;
  getAnswerByMessage(messageId: string): Promise<AnswerRow | null>;
  addCorrection(c: NewCorrection): Promise<number>;
  /** pending → active, once its review card is up. false if it isn't pending any more (a moderator got there first). */
  activateCorrection(id: number): Promise<boolean>;
  /** false if nothing changed: the note was withdrawn (its author asked to be forgotten) and stays rejected. */
  reviewCorrection(id: number, status: "verified" | "rejected", reviewerId: string, at: string): Promise<boolean>;
  vote(answerId: string, userId: string, vote: 1 | -1, at: string): Promise<void>;
}

/**
 * Core Rules section 25 (Muster Armies: battle sizes, the enhancement limit, unit limits), which Games Workshop
 * publishes only in the app. It is read from Wahapedia (indexing/wahapedia.ts) and counts as part of the Core Rules.
 */
export const APP_ONLY_CORE_RULES_DOC = "wp::rules::core-rules-app-only";
/**
 * The Rules Appendix entries that explain the Core Rules ("05.02.01 Multiple Toughness Characteristics"), which Games
 * Workshop publishes only in the app; read from Wahapedia too, and searched with the Core Rules (coreSearch.ts).
 */
export const RULES_APPENDIX_DOC = "wp::rules::rules-appendix";

/**
 * Games Workshop's online Core Rules (indexing/coreRulesPage.ts) hold the whole current text: the PDF's rules with their
 * errata merged in, section 25, the Rules Appendix's entries and the Universal Rules Updates. Once they are indexed, the
 * older copies are left out everywhere, so no answer rules from wording an erratum replaced: the Core Rules and Universal
 * Rules Updates PDFs (unless GW has reissued one since), and Wahapedia's two Core Rules documents (unless their text
 * changed after GW's page was last read, as when it can't be read any more). While the online copy
 * isn't there or is being re-indexed, they are used as before, and so is the updates PDF if the online copy has no
 * Universal Rules Updates. For a statement where the document is `d`.
 */
export const NOT_SUPERSEDED = `NOT (
  (d.object_id IN ('${APP_ONLY_CORE_RULES_DOC}', '${RULES_APPENDIX_DOC}')
    OR (d.category = 'core-rules-and-key-downloads' AND d.object_id LIKE 'entry::%' AND d.title IN ('Core Rules', 'Universal Rules Updates')))
  AND EXISTS (SELECT 1 FROM documents o JOIN index_jobs oj ON oj.object_id = o.object_id AND oj.file = o.file AND oj.status = 'done'
    WHERE o.object_id = '${ONLINE_CORE_RULES_DOC}' AND o.removed_at IS NULL
      AND CASE WHEN d.object_id LIKE 'entry::%' THEN COALESCE(o.last_updated, '') >= COALESCE(d.last_updated, '') ELSE o.fetched_at >= d.fetched_at END
      AND (d.title != 'Universal Rules Updates' OR EXISTS (SELECT 1 FROM chunks oc
        WHERE oc.doc_id = o.object_id AND oc.doc_version = o.file AND oc.heading LIKE 'Universal Rules Updates%'))))`;

const CHUNK_COLUMNS = `c.id, c.doc_id, c.page, c.heading, c.text, c.doc_version, d.title, d.url, d.file AS current_file, d.category,
  d.last_updated`;

/** Headings that open a "Rules updates" or "FAQs" section of a document. */
export const UPDATE_SECTION_HEADING = /RULES UPDATES|PRODUCT UPDATES|^UPDATES\b|^FAQS?$/i;

const isUpdateHeading = (h: string) => UPDATE_SECTION_HEADING.test(h.replace(/[\u0000-\u001f\ufffd]+/g, " ").trim());

/** "doc:ver:7:3" → ["doc:ver:7:", 3]. Chunk ids end in ":<page>:<n>", in reading order. */
function pageSlot(id: string): [string, number] {
  const cut = id.lastIndexOf(":") + 1;
  return [id.slice(0, cut), Number(id.slice(cut))];
}

/**
 * Sets on_update_page for chunks that come after a "Rules updates" or "FAQs" heading on their page, so text that
 * continues there (a datasheet change split over two chunks) still counts as part of the update. The chunks on a page
 * are one primary-key range, "…:7:" up to "…:7;" (';' follows ':'), so this reads a handful of rows per page.
 */
async function markUpdatePages(db: D1Database, rows: Omit<ChunkRow, "on_update_page">[]): Promise<ChunkRow[]> {
  const prefixes = [...new Set(rows.map((r) => pageSlot(r.id)[0]))];
  const markers = new Map<string, number>(); // page prefix → first update heading's chunk number
  if (prefixes.length) {
    const ranges = prefixes.map((_, i) => `(id >= ?${2 * i + 1} AND id < ?${2 * i + 2})`).join(" OR ");
    const { results } = await db
      .prepare(`SELECT id, heading FROM chunks WHERE heading IS NOT NULL AND (${ranges})`)
      .bind(...prefixes.flatMap((p) => [p, `${p.slice(0, -1)};`]))
      .all<{ id: string; heading: string }>();
    for (const m of results) {
      if (!isUpdateHeading(m.heading)) continue;
      const [prefix, n] = pageSlot(m.id);
      markers.set(prefix, Math.min(markers.get(prefix) ?? Infinity, n));
    }
  }
  return rows.map((r) => {
    const [prefix, n] = pageSlot(r.id);
    return { ...r, on_update_page: n >= (markers.get(prefix) ?? Infinity) ? 1 : 0 };
  });
}

/**
 * A LIKE superset of classifyChunk's amendment tests on title, heading and text (authority.ts): SQLite's LIKE ignores
 * ASCII case, so each line catches at least what its regex does. Keep the two in step. It leaves out the page test
 * (on_update_page) for chunks with no other sign: a continuation chunk rarely names the rule it changes anyway.
 */
const AMENDMENT_PREFILTER_SQL = `d.title LIKE '%update%' OR d.title LIKE '%dataslate%' OR d.title LIKE '%errata%'
  OR d.title LIKE '%faq%' OR d.title LIKE '%commentary%'
  OR c.heading LIKE '%update%' OR c.heading LIKE '%faq%' OR c.heading LIKE '%errata%' OR c.heading LIKE '%dataslate%'
  OR c.heading LIKE '%commentary%'
  OR c.text LIKE '%Change to%' OR c.text LIKE '%Change the following%' OR c.text LIKE '%Q:%'
  OR c.text LIKE '%Add ''%' OR c.text LIKE '%Add ‘%' OR c.text LIKE '%Delete ''%' OR c.text LIKE '%Delete ‘%'`;

/** A safety cap: the live data has a few hundred such chunks. */
const MAX_AMENDMENT_CANDIDATES = 3000;
/**
 * The candidate scan reads every chunk (LIKE can't use an index), a few thousand D1 rows. Caching it per isolate keeps
 * that to a couple of scans an hour instead of one per question; a re-indexed document shows up within this time.
 */
export const AMENDMENT_CACHE_MS = 30 * 60 * 1000;
const amendmentCache = new WeakMap<D1Database, { at: number; rows: Promise<ChunkRow[]> }>();
/** The online Core Rules' text by the version it is from and when that was indexed: a forced re-index keeps the version. */
const coreRulesCache = new WeakMap<D1Database, { file: string; indexed: string; rows: ChunkRow[] }>();
type HeadingRow = { id: string; heading: string; doc_id: string; doc_version: string };
const headingCache = new WeakMap<D1Database, { at: number; ttl: number; rows: Promise<HeadingRow[]> }>();
/**
 * How long a heading scan without section 25 is kept. Section 25 may be mid re-index (its new version set before its
 * chunks arrive), which stillLive can't see, as no row is from it; or not indexed at all, when scanning for every
 * question would be wasted.
 */
const PARTIAL_HEADINGS_MS = 5 * 60 * 1000;

async function scanAmendments(db: D1Database): Promise<ChunkRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${CHUNK_COLUMNS}
       FROM chunks c JOIN documents d ON d.object_id = c.doc_id
       WHERE d.removed_at IS NULL AND c.doc_version = d.file AND ${NOT_SUPERSEDED}
         AND d.category NOT IN ('rapid-ingress', 'wahapedia', 'event-companions', 'legends')
         AND (${AMENDMENT_PREFILTER_SQL})
       ORDER BY d.last_updated DESC, c.id
       LIMIT ${MAX_AMENDMENT_CANDIDATES}`,
    )
    .all<Omit<ChunkRow, "on_update_page">>();
  return markWithin(results);
}

/**
 * Whether every document in the cached rows is still live at the same file, and not superseded since. Reads the documents table (one row per
 * download, so small) rather than binding one parameter per document: D1 caps a statement at 100 parameters.
 */
async function stillLive(db: D1Database, rows: Pick<ChunkRow, "doc_id" | "doc_version">[]): Promise<boolean> {
  const docs = new Map(rows.map((r) => [r.doc_id, r.doc_version]));
  if (!docs.size) return true;
  const { results } = await db
    .prepare(`SELECT d.object_id, d.file FROM documents d WHERE d.removed_at IS NULL AND ${NOT_SUPERSEDED}`)
    .all<{ object_id: string; file: string }>();
  const live = new Map(results.map((r) => [r.object_id, r.file]));
  return [...docs].every(([id, file]) => live.get(id) === file);
}

/** markUpdatePages for rows that already include their pages' section headings, as the candidate scan does. */
function markWithin(rows: Omit<ChunkRow, "on_update_page">[]): ChunkRow[] {
  const markers = new Map<string, number>();
  for (const r of rows) {
    if (!r.heading || !isUpdateHeading(r.heading)) continue;
    const [prefix, n] = pageSlot(r.id);
    markers.set(prefix, Math.min(markers.get(prefix) ?? Infinity, n));
  }
  return rows.map((r) => {
    const [prefix, n] = pageSlot(r.id);
    return { ...r, on_update_page: n >= (markers.get(prefix) ?? Infinity) ? 1 : 0 };
  });
}

function placeholders(n: number): string {
  return Array.from({ length: n }, (_, i) => `?${i + 1}`).join(", ");
}

/**
 * See Store.missionRows: Rapid Ingress' primary missions, the Event Companions' layout pages and Wahapedia's Force
 * Disposition cards. Read for each question, not cached: a few dozen small documents. Those documents
 * are picked first (CROSS JOIN keeps SQLite to that order), so it never reads the whole chunks table.
 */
export async function missionRows(db: D1Database): Promise<ChunkRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${CHUNK_COLUMNS}, 0 AS on_update_page
       FROM documents d CROSS JOIN chunks c ON c.doc_id = d.object_id
       WHERE d.removed_at IS NULL AND c.doc_version = d.file
         AND (d.category IN ('rapid-ingress', 'event-companions') OR d.object_id LIKE 'wp::mission::%')
         AND ((d.category = 'rapid-ingress' AND c.text LIKE '%Primary mission%')
           OR (d.category = 'event-companions' AND c.heading LIKE '%layout%')
           OR (d.object_id LIKE 'wp::mission::%' AND c.heading LIKE 'Force Disposition Cards:%'))
       ORDER BY c.id`,
    )
    .all<ChunkRow>();
  return results;
}

/** See Store.battleStepRows: the Event Companions' numbered headings (and one chunk each, so one
 * without any still shows it is there) and the mission deck's sequence. Read like missionRows. */
export async function battleStepRows(db: D1Database): Promise<ChunkRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${CHUNK_COLUMNS}, 0 AS on_update_page
       FROM documents d CROSS JOIN chunks c ON c.doc_id = d.object_id
       WHERE d.removed_at IS NULL AND c.doc_version = d.file
         AND (d.category = 'event-companions' OR d.object_id LIKE 'wp::mission::%')
         AND ((d.category = 'event-companions' AND (c.heading GLOB '[0-9]*'
             OR c.id IN (SELECT MIN(x.id) FROM documents e CROSS JOIN chunks x ON x.doc_id = e.object_id
               WHERE e.category = 'event-companions' AND x.doc_version = e.file GROUP BY e.object_id)))
           OR (d.object_id LIKE 'wp::mission::%' AND c.heading LIKE 'Chapter Approved Battles:%'))
       ORDER BY c.id`,
    )
    .all<ChunkRow>();
  return results;
}

export function d1Store(db: D1Database): Store {
  return {
    ...d1ChangeStore(db),
    async getChunks(ids) {
      if (!ids.length) return [];
      const { results } = await db
        .prepare(
          `SELECT ${CHUNK_COLUMNS}
           FROM chunks c JOIN documents d ON d.object_id = c.doc_id
           WHERE c.id IN (${placeholders(ids.length)}) AND d.removed_at IS NULL AND c.doc_version = d.file AND ${NOT_SUPERSEDED}`,
        )
        .bind(...ids)
        .all<Omit<ChunkRow, "on_update_page">>();
      return markUpdatePages(db, results);
    },

    async chunksOnPages(pagePrefixes) {
      const prefixes = [...new Set(pagePrefixes)].filter((p) => p.endsWith(":"));
      if (!prefixes.length) return [];
      // A page's chunks are one primary-key range, "…:62:" up to "…:62;" (see markUpdatePages).
      const ranges = prefixes.map((_, i) => `(c.id >= ?${2 * i + 1} AND c.id < ?${2 * i + 2})`).join(" OR ");
      const { results } = await db
        .prepare(
          `SELECT ${CHUNK_COLUMNS}
           FROM chunks c JOIN documents d ON d.object_id = c.doc_id
           WHERE (${ranges}) AND d.removed_at IS NULL AND c.doc_version = d.file AND ${NOT_SUPERSEDED}`,
        )
        .bind(...prefixes.flatMap((p) => [p, `${p.slice(0, -1)};`]))
        .all<Omit<ChunkRow, "on_update_page">>();
      return markUpdatePages(db, results);
    },

    async amendmentCandidates() {
      const hit = amendmentCache.get(db);
      if (hit && Date.now() - hit.at < AMENDMENT_CACHE_MS) {
        const rows = await hit.rows;
        // A document re-issued or withdrawn since the scan: scan again rather than serve replaced wording.
        if (await stillLive(db, rows)) return rows;
        if (amendmentCache.get(db) === hit) amendmentCache.delete(db);
      }
      const fresh = amendmentCache.get(db);
      if (fresh && fresh !== hit) return fresh.rows;
      // Cache the promise, so questions arriving together share one scan.
      const rows = scanAmendments(db);
      const entry = { at: Date.now(), rows };
      amendmentCache.set(db, entry);
      rows.catch(() => { if (amendmentCache.get(db) === entry) amendmentCache.delete(db); });
      return rows;
    },

    missionRows: () => missionRows(db),
    battleStepRows: () => battleStepRows(db),

    async coreRuleHeadings() {
      const hit = headingCache.get(db);
      if (hit && Date.now() - hit.at < hit.ttl) {
        const rows = await hit.rows;
        // The Core Rules re-issued since the scan: its chunk ids changed, so scan again.
        if (await stillLive(db, rows)) return rows;
        if (headingCache.get(db) === hit) headingCache.delete(db);
      }
      const fresh = headingCache.get(db);
      if (fresh && fresh !== hit) return fresh.rows;
      // A few hundred rows, by the documents' title (the Core Rules is one document), and section 25's and the Rules
      // Appendix's few first, so the limit can only cut the PDF's, as before.
      const rows = db
        .prepare(
          `SELECT c.id, c.heading, c.doc_id, c.doc_version FROM chunks c JOIN documents d ON d.object_id = c.doc_id
           WHERE d.removed_at IS NULL AND c.doc_version = d.file AND c.heading IS NOT NULL AND ${NOT_SUPERSEDED}
             AND ((d.category = 'core-rules-and-key-downloads' AND d.title LIKE 'Core Rules%'
                   AND d.title NOT LIKE '%update%' AND d.title NOT LIKE '%faq%' AND d.title NOT LIKE '%commentary%'
                   AND d.title NOT LIKE '%errata%' AND d.title NOT LIKE '%dataslate%')
               OR d.object_id IN (?1, ?2))
             -- The online Core Rules' FAQs, errata and universal updates aren't rules to look up: they are found as updates.
             AND NOT (d.object_id = ?3 AND (c.heading LIKE '%: FAQs' OR c.heading LIKE '%: Errata' OR c.heading LIKE 'Universal Rules Updates%'))
           ORDER BY d.object_id IN (?1, ?2) DESC, c.id
           LIMIT 2100`,
        )
        .bind(APP_ONLY_CORE_RULES_DOC, RULES_APPENDIX_DOC, ONLINE_CORE_RULES_DOC)
        .all<HeadingRow>()
        .then((r) => r.results);
      const entry = { at: Date.now(), ttl: AMENDMENT_CACHE_MS, rows };
      headingCache.set(db, entry);
      // A scan without the PDF Core Rules (mid re-index, say) isn't kept: the next question scans again. The app-only
      // rows alone don't count, and stillLive can't tell, since it only checks the documents the rows came from. One
      // without section 25 or the Rules Appendix is kept only briefly.
      rows.then((r) => {
        const appOnly = [APP_ONLY_CORE_RULES_DOC, RULES_APPENDIX_DOC];
        if (r.some((x) => x.doc_id === ONLINE_CORE_RULES_DOC)) return; // the whole Core Rules in one document
        if (!r.some((x) => !appOnly.includes(x.doc_id))) { if (headingCache.get(db) === entry) headingCache.delete(db); }
        else if (!appOnly.every((d) => r.some((x) => x.doc_id === d))) entry.ttl = PARTIAL_HEADINGS_MS;
      },
        () => { if (headingCache.get(db) === entry) headingCache.delete(db); });
      return rows;
    },

    async onlineCoreRules() {
      // One small query to see which version is live; the text is read again only when that changes.
      const doc = await db
        .prepare(`SELECT x.file, j.updated_at AS indexed, j.chunks FROM documents x JOIN index_jobs j ON j.object_id = x.object_id AND j.file = x.file AND j.status = 'done'
           WHERE x.object_id = ?1 AND x.removed_at IS NULL
             -- A PDF still in use beside the online copy (updated since, or with updates it lacks) has rules the online copy
             -- doesn't, so its contents can't go to Claude as those of the current rules.
             AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.object_id LIKE 'entry::%' AND d.category = 'core-rules-and-key-downloads'
               AND d.title IN ('Core Rules', 'Universal Rules Updates') AND d.removed_at IS NULL AND ${NOT_SUPERSEDED})`)
        .bind(ONLINE_CORE_RULES_DOC)
        .first<{ file: string; indexed: string; chunks: number | null }>();
      if (!doc) return [];
      const hit = coreRulesCache.get(db);
      if (hit?.file === doc.file && hit.indexed === doc.indexed) return hit.rows;
      const { results } = await db
        .prepare(`SELECT ${CHUNK_COLUMNS}, 0 AS on_update_page FROM chunks c JOIN documents d ON d.object_id = c.doc_id
           WHERE c.doc_id = ?1 AND c.doc_version = ?2 AND d.file = ?2`)
        .bind(ONLINE_CORE_RULES_DOC, doc.file)
        .all<ChunkRow>();
      // More is fine: a forced re-index of the same version leaves chunks of the old cut behind, with the same text.
      if (results.length < (doc.chunks ?? 0)) {
        console.error(JSON.stringify({ event: "core_rules_incomplete", chunks: results.length, indexed: doc.chunks }));
        return [];
      }
      const rows = results.sort((a, b) => a.page - b.page || pageSlot(a.id)[1] - pageSlot(b.id)[1]);
      if (rows.length) coreRulesCache.set(db, { file: doc.file, indexed: doc.indexed, rows });
      return rows;
    },

    async currentFiles(docIds) {
      if (!docIds.length) return {};
      const { results } = await db
        .prepare(`SELECT d.object_id, d.file FROM documents d
           WHERE d.object_id IN (${placeholders(docIds.length)}) AND d.removed_at IS NULL AND ${NOT_SUPERSEDED}`)
        .bind(...docIds)
        .all<{ object_id: string; file: string }>();
      return Object.fromEntries(results.map((r) => [r.object_id, r.file]));
    },

    async getCorrections(ids) {
      if (!ids.length) return [];
      const { results } = await db
        // Corrections to private answers are never shown to Claude for anyone else's question.
        .prepare(
          `SELECT c.* FROM bot_corrections c LEFT JOIN bot_answers a ON a.id = c.answer_id
           WHERE c.id IN (${placeholders(ids.length)}) AND c.status != 'rejected' AND COALESCE(a.is_private, 0) = 0`,
        )
        .bind(...ids)
        .all<CorrectionRow>();
      return results;
    },

    async getCorrection(id) {
      return db.prepare("SELECT * FROM bot_corrections WHERE id = ?1").bind(id).first<CorrectionRow>();
    },

    async getCorrectionByInteraction(interactionId) {
      return db.prepare("SELECT * FROM bot_corrections WHERE interaction_id = ?1").bind(interactionId).first<CorrectionRow>();
    },

    async startAnswer(a) {
      await db
        .prepare("INSERT OR IGNORE INTO bot_answers (id, guild_id, channel_id, user_id, question, is_private, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
        .bind(a.id, a.guildId ?? null, a.channelId ?? null, a.userId, a.question, a.isPrivate ? 1 : 0, a.createdAt)
        .run();
    },

    async finishAnswer(a) {
      await db
        .prepare("UPDATE bot_answers SET answer = ?2, sources = ?3, note_ids = ?4, confidence = ?5, model = ?6 WHERE id = ?1")
        .bind(a.id, a.answer, JSON.stringify(a.sources), JSON.stringify(a.noteIds), a.confidence, a.model)
        .run();
    },

    async setAnswerMessage(id, messageId) {
      await db.prepare("UPDATE bot_answers SET message_id = ?2 WHERE id = ?1").bind(id, messageId).run();
    },

    async getAnswer(id) {
      return db.prepare("SELECT id, user_id, question, is_private, answer, sources, message_id FROM bot_answers WHERE id = ?1").bind(id).first<AnswerRow>();
    },

    async getAnswerByMessage(messageId) {
      return db
        .prepare("SELECT id, user_id, question, is_private, answer, sources, message_id FROM bot_answers WHERE message_id = ?1")
        .bind(messageId)
        .first<AnswerRow>();
    },

    async addCorrection(c) {
      const row = await db
        .prepare(
          `INSERT INTO bot_corrections (answer_id, question, correction, reference, author_id, author_name, doc_versions, created_at, source,
             screen, interaction_id, status, reviewed_by, reviewed_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
           ON CONFLICT (interaction_id) DO NOTHING RETURNING id`,
        )
        .bind(
          c.answerId, c.question, c.correction, c.reference, c.authorId, c.authorName, JSON.stringify(c.docVersions), c.createdAt, c.source ?? "button",
          c.screen ?? null, c.interactionId ?? null,
          c.heldAs ? "rejected" : "active", c.heldAs ?? null, c.heldAs ? c.createdAt : null,
        )
        .first<{ id: number }>();
      if (row) return row.id;
      // Another delivery of the same form saved it first.
      const existing = c.interactionId
        ? await db.prepare("SELECT id FROM bot_corrections WHERE interaction_id = ?1").bind(c.interactionId).first<{ id: number }>()
        : null;
      if (!existing) throw new Error("insert into bot_corrections returned no id");
      return existing.id;
    },

    async activateCorrection(id) {
      const res = await db
        .prepare("UPDATE bot_corrections SET status = 'active', reviewed_by = NULL, reviewed_at = NULL WHERE id = ?1 AND status = 'rejected' AND reviewed_by = 'pending'")
        .bind(id)
        .run();
      return (res.meta.changes ?? 0) > 0;
    },

    async reviewCorrection(id, status, reviewerId, at) {
      const res = await db
        // A note its author withdrew (they asked to be forgotten) stays rejected.
        .prepare(
          `UPDATE bot_corrections SET status = ?2, reviewed_by = ?3, reviewed_at = ?4
           WHERE id = ?1 AND NOT (status = 'rejected' AND COALESCE(reviewed_by, '') = 'forgotten')`,
        )
        .bind(id, status, reviewerId, at)
        .run();
      return (res.meta.changes ?? 0) > 0;
    },

    async vote(answerId, userId, vote, at) {
      await db
        .prepare(
          `INSERT INTO bot_feedback (answer_id, user_id, vote, created_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (answer_id, user_id) DO UPDATE SET vote = excluded.vote, created_at = excluded.created_at`,
        )
        .bind(answerId, userId, vote, at)
        .run();
    },
  };
}
