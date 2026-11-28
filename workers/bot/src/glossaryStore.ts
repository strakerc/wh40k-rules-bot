// Members' shorthand (bot_glossary_terms).

import { termKey, type GlossaryEntry } from "./glossary";

export interface MemberTermRow {
  id: number;
  term: string;
  meaning: string;
  faction: string;
  author_id: string;
  author_name: string;
  status: "active" | "verified" | "rejected";
  reviewed_by: string | null;
  created_at: string;
}

/** Plenty for a server; keeps loading them to read a question one cheap query. */
export const MAX_MEMBER_TERMS = 500;
/** New terms one member can add in a day, so nobody can flood the glossary. */
export const TERMS_PER_DAY = 20;

export interface GlossaryStore {
  /** Every term not rejected, verified first, newest first. */
  activeTerms(): Promise<MemberTermRow[]>;
  /** null: that term already has that meaning (or it was rejected before). */
  addTerm(t: { term: string; meaning: string; faction: string | null; authorId: string; authorName: string; createdAt: string }): Promise<number | null>;
  addedSince(authorId: string, since: string): Promise<number>;
  getTerm(id: number): Promise<MemberTermRow | null>;
  reviewTerm(id: number, status: "verified" | "rejected", reviewerId: string, at: string): Promise<boolean>;
}

export function toEntry(r: MemberTermRow): GlossaryEntry {
  return {
    term: r.term, meaning: r.meaning, kind: "member", factions: r.faction ? [r.faction] : [], source: "member",
    verified: r.status === "verified", id: r.id,
  };
}

const COLUMNS = "id, term, meaning, faction, author_id, author_name, status, reviewed_by, created_at";

export function d1GlossaryStore(db: D1Database): GlossaryStore {
  return {
    async activeTerms() {
      const { results } = await db
        .prepare(`SELECT ${COLUMNS} FROM bot_glossary_terms WHERE status != 'rejected' ORDER BY status = 'verified' DESC, id DESC LIMIT ?1`)
        .bind(MAX_MEMBER_TERMS)
        .all<MemberTermRow>();
      return results;
    },

    async addTerm(t) {
      const row = await db
        .prepare(
          `INSERT INTO bot_glossary_terms (term, term_key, meaning, meaning_key, faction, author_id, author_name, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT (term_key, meaning_key, faction) DO NOTHING RETURNING id`,
        )
        .bind(t.term, termKey(t.term), t.meaning, termKey(t.meaning), t.faction ?? "", t.authorId, t.authorName, t.createdAt)
        .first<{ id: number }>();
      return row?.id ?? null;
    },

    async addedSince(authorId, since) {
      const row = await db
        .prepare("SELECT COUNT(*) AS n FROM bot_glossary_terms WHERE author_id = ?1 AND created_at >= ?2")
        .bind(authorId, since)
        .first<{ n: number }>();
      return row?.n ?? 0;
    },

    async getTerm(id) {
      return db.prepare(`SELECT ${COLUMNS} FROM bot_glossary_terms WHERE id = ?1`).bind(id).first<MemberTermRow>();
    },

    async reviewTerm(id, status, reviewerId, at) {
      const res = await db
        .prepare("UPDATE bot_glossary_terms SET status = ?2, reviewed_by = ?3, reviewed_at = ?4 WHERE id = ?1")
        .bind(id, status, reviewerId, at)
        .run();
      return (res.meta.changes ?? 0) > 0;
    },
  };
}
