// Data access for the bot. Reads the ingest Worker's tables (documents, chunks) and owns bot_* tables.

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
  /** Discord id of the moderator, or "forgotten" when the author was wiped with /roster forget. */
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

function placeholders(n: number): string {
  return Array.from({ length: n }, (_, i) => `?${i + 1}`).join(", ");
}

export function d1Store(db: D1Database): Store {
  return {
    async getChunks(ids) {
      if (!ids.length) return [];
      const { results } = await db
        .prepare(
          `SELECT c.id, c.doc_id, c.page, c.heading, c.text, c.doc_version, d.title, d.url, d.file AS current_file, d.category
           FROM chunks c JOIN documents d ON d.object_id = c.doc_id
           WHERE c.id IN (${placeholders(ids.length)}) AND d.removed_at IS NULL AND c.doc_version = d.file`,
        )
        .bind(...ids)
        .all<ChunkRow>();
      return results;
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
