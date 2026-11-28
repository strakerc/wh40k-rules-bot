// Data access for the bot. Reads the ingest Worker's tables (documents, chunks) and owns bot_* tables.

import { likePattern } from "./authority";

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
  /** Discord id of the moderator, or "forgotten" when the author asked the bot to forget them. */
  reviewed_by?: string | null;
  doc_versions: string; // JSON {doc_id: file}
  created_at: string;
}

export interface AnswerRow {
  id: string;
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
}

export interface Store {
  getChunks(ids: string[]): Promise<ChunkRow[]>;
  /**
   * Live chunks that may be rules updates, errata or FAQs and mention any of the terms (rule names or section numbers),
   * newest documents first. A superset: callers check each with classifyChunk.
   */
  findAmendmentCandidates(terms: string[], limit: number): Promise<ChunkRow[]>;
  currentFiles(docIds: string[]): Promise<Record<string, string>>;
  getCorrections(ids: number[]): Promise<CorrectionRow[]>;
  getCorrection(id: number): Promise<CorrectionRow | null>;
  startAnswer(a: { id: string; guildId?: string; channelId?: string; userId: string; question: string; isPrivate: boolean; createdAt: string }): Promise<void>;
  finishAnswer(a: { id: string; answer: string; sources: SourceRef[]; noteIds: number[]; confidence: string; model: string }): Promise<void>;
  setAnswerMessage(id: string, messageId: string): Promise<void>;
  getAnswer(id: string): Promise<AnswerRow | null>;
  getAnswerByMessage(messageId: string): Promise<AnswerRow | null>;
  addCorrection(c: NewCorrection): Promise<number>;
  /** false if nothing changed: the note was withdrawn (its author asked to be forgotten) and stays rejected. */
  reviewCorrection(id: number, status: "verified" | "rejected", reviewerId: string, at: string): Promise<boolean>;
  vote(answerId: string, userId: string, vote: 1 | -1, at: string): Promise<void>;
}

const CHUNK_COLUMNS = `c.id, c.doc_id, c.page, c.heading, c.text, c.doc_version, d.title, d.url, d.file AS current_file, d.category,
  d.last_updated`;

/** Headings that open a "Rules updates" or "FAQs" section of a document. */
export const UPDATE_SECTION_HEADING = /RULES UPDATES|PRODUCT UPDATES|^UPDATES\b|^FAQS?$/i;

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
      if (!UPDATE_SECTION_HEADING.test(m.heading.replace(/[\u0000-\u001f\ufffd]+/g, " ").trim())) continue;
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
 * (on_update_page), which needs a second query: a continuation chunk rarely names the rule it changes anyway.
 */
const AMENDMENT_PREFILTER_SQL = `d.title LIKE '%update%' OR d.title LIKE '%dataslate%' OR d.title LIKE '%errata%'
  OR d.title LIKE '%faq%' OR d.title LIKE '%commentary%'
  OR c.heading LIKE '%update%' OR c.heading LIKE '%faq%' OR c.heading LIKE '%errata%' OR c.heading LIKE '%dataslate%'
  OR c.heading LIKE '%commentary%'
  OR c.text LIKE '%Change to%' OR c.text LIKE '%Change the following%' OR c.text LIKE '%Q:%'
  OR c.text LIKE '%Add ''%' OR c.text LIKE '%Add ‘%' OR c.text LIKE '%Delete ''%' OR c.text LIKE '%Delete ‘%'`;

/** D1 allows 100 bound parameters per query; terms are bound once each. */
export const MAX_AMENDMENT_TERMS = 20;

function placeholders(n: number): string {
  return Array.from({ length: n }, (_, i) => `?${i + 1}`).join(", ");
}

export function d1Store(db: D1Database): Store {
  return {
    async getChunks(ids) {
      if (!ids.length) return [];
      const { results } = await db
        .prepare(
          `SELECT ${CHUNK_COLUMNS}
           FROM chunks c JOIN documents d ON d.object_id = c.doc_id
           WHERE c.id IN (${placeholders(ids.length)}) AND d.removed_at IS NULL AND c.doc_version = d.file`,
        )
        .bind(...ids)
        .all<Omit<ChunkRow, "on_update_page">>();
      return markUpdatePages(db, results);
    },

    async findAmendmentCandidates(terms, limit) {
      const patterns = terms.slice(0, MAX_AMENDMENT_TERMS).map(likePattern);
      if (!patterns.length) return [];
      const match = patterns.map((_, i) => `c.text LIKE ?${i + 2} ESCAPE '\\' OR c.heading LIKE ?${i + 2} ESCAPE '\\'`).join(" OR ");
      const { results } = await db
        .prepare(
          `SELECT ${CHUNK_COLUMNS}
           FROM chunks c JOIN documents d ON d.object_id = c.doc_id
           WHERE d.removed_at IS NULL AND c.doc_version = d.file
             AND d.category NOT IN ('rapid-ingress', 'event-companions', 'legends')
             AND (${match}) AND (${AMENDMENT_PREFILTER_SQL})
           ORDER BY d.last_updated DESC, c.id
           LIMIT ?1`,
        )
        .bind(limit, ...patterns)
        .all<Omit<ChunkRow, "on_update_page">>();
      return markUpdatePages(db, results);
    },

    async currentFiles(docIds) {
      if (!docIds.length) return {};
      const { results } = await db
        .prepare(`SELECT object_id, file FROM documents WHERE object_id IN (${placeholders(docIds.length)}) AND removed_at IS NULL`)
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
      return db.prepare("SELECT id, question, is_private, answer, sources, message_id FROM bot_answers WHERE id = ?1").bind(id).first<AnswerRow>();
    },

    async getAnswerByMessage(messageId) {
      return db
        .prepare("SELECT id, question, is_private, answer, sources, message_id FROM bot_answers WHERE message_id = ?1")
        .bind(messageId)
        .first<AnswerRow>();
    },

    async addCorrection(c) {
      const row = await db
        .prepare(
          `INSERT INTO bot_corrections (answer_id, question, correction, reference, author_id, author_name, doc_versions, created_at, source)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id`,
        )
        .bind(c.answerId, c.question, c.correction, c.reference, c.authorId, c.authorName, JSON.stringify(c.docVersions), c.createdAt, c.source ?? "button")
        .first<{ id: number }>();
      if (!row) throw new Error("insert into bot_corrections returned no id");
      return row.id;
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
