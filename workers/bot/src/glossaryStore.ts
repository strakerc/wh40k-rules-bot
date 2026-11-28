// Members' shorthand (bot_glossary_terms).

import { meaningKey, rejectionForms, termKey, type GlossaryEntry } from "./glossary";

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
  /**
   * null when it wasn't added: that term already has that meaning, a moderator rejected that meaning before (for any
   * army), the member has added `perDay` terms since `since`, or they asked the bot to forget them. Checked in the insert itself, so parallel adds can't
   * get past it.
   */
  addTerm(t: {
    term: string; meaning: string; faction: string | null; authorId: string; authorName: string; createdAt: string; since: string; perDay: number;
  }): Promise<number | null>;
  addedSince(authorId: string, since: string): Promise<number>;
  /** An admin wiped them (/roster forget) and they haven't come back with /me since. */
  isForgotten(userId: string): Promise<boolean>;
  /** A moderator withdraws every member meaning of a term, verified ones too. How many were rejected. */
  rejectTerm(term: string, reviewerId: string, at: string): Promise<number>;
  getTerm(id: number): Promise<MemberTermRow | null>;
  /** false if it was already reviewed, or (verifying) its meaning was rejected before, which rejects it too. */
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
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
           WHERE NOT EXISTS (
               SELECT 1 FROM bot_glossary_terms
               WHERE term_key IN (SELECT value FROM json_each(?11)) AND meaning_key = ?4 AND status = 'rejected')
             -- After a wipe (/roster forget) the bot keeps nothing from them (and their old terms no longer count towards the limit).
             AND NOT EXISTS (SELECT 1 FROM bot_members WHERE user_id = ?6 AND forgotten = 1)
             AND (SELECT COUNT(*) FROM bot_glossary_terms WHERE author_id = ?6 AND created_at >= ?9) < ?10
           ON CONFLICT (term_key, meaning_key, faction) DO NOTHING RETURNING id`,
        )
        .bind(
          t.term, termKey(t.term), t.meaning, meaningKey(t.meaning), t.faction ?? "", t.authorId, t.authorName, t.createdAt, t.since, t.perDay,
          JSON.stringify(rejectionForms(t.term)), // "PB", "PBs" and "PBS" read the same words, so a rejection covers them all
        )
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

    async isForgotten(userId) {
      const row = await db.prepare("SELECT forgotten FROM bot_members WHERE user_id = ?1").bind(userId).first<{ forgotten: number }>();
      return row?.forgotten === 1;
    },

    async rejectTerm(term, reviewerId, at) {
      const res = await db
        // Its singular and plural too ("PB" and "PBs"): questions read those words by either.
        .prepare(
          `UPDATE bot_glossary_terms SET status = 'rejected', reviewed_by = ?2, reviewed_at = ?3
           WHERE term_key IN (SELECT value FROM json_each(?1)) AND status != 'rejected'`,
        )
        .bind(JSON.stringify(rejectionForms(term)), reviewerId, at)
        .run();
      return res.meta.changes ?? 0;
    },

    async getTerm(id) {
      return db.prepare(`SELECT ${COLUMNS} FROM bot_glossary_terms WHERE id = ?1`).bind(id).first<MemberTermRow>();
    },

    async reviewTerm(id, status, reviewerId, at) {
      const row = await db.prepare("SELECT term, meaning_key FROM bot_glossary_terms WHERE id = ?1").bind(id).first<{ term: string; meaning_key: string }>();
      if (!row) return false;
      const forms = JSON.stringify(rejectionForms(row.term));
      if (status === "rejected") {
        // Only once: a second moderator pressing the other button at the same moment changes nothing. A rejected
        // meaning is rejected for every army and spelling, so the same meaning still waiting on other cards goes too.
        const [own] = await db.batch([
          db.prepare(
            "UPDATE bot_glossary_terms SET status = 'rejected', reviewed_by = ?2, reviewed_at = ?3 WHERE id = ?1 AND status = 'active'",
          ).bind(id, reviewerId, at),
          db.prepare(
            `UPDATE bot_glossary_terms SET status = 'rejected', reviewed_by = ?2, reviewed_at = ?3
             WHERE status = 'active' AND meaning_key = ?4 AND term_key IN (SELECT value FROM json_each(?1))
               AND EXISTS (SELECT 1 FROM bot_glossary_terms WHERE id = ?5 AND status = 'rejected')`,
          ).bind(forms, reviewerId, at, row.meaning_key, id),
        ]);
        return (own!.meta.changes ?? 0) > 0;
      }
      const res = await db
        // Never verifies a meaning a moderator already rejected (for any army or spelling).
        .prepare(
          `UPDATE bot_glossary_terms SET status = 'verified', reviewed_by = ?2, reviewed_at = ?3
           WHERE id = ?1 AND status = 'active' AND NOT EXISTS (
             SELECT 1 FROM bot_glossary_terms r
             WHERE r.status = 'rejected' AND r.term_key IN (SELECT value FROM json_each(?4)) AND r.meaning_key = ?5)`,
        )
        .bind(id, reviewerId, at, forms, row.meaning_key)
        .run();
      if ((res.meta.changes ?? 0) > 0) return true;
      // Refused because that meaning was rejected before: it stays out, so close it as rejected too.
      await db
        .prepare(
          `UPDATE bot_glossary_terms SET status = 'rejected', reviewed_by = ?2, reviewed_at = ?3
           WHERE id = ?1 AND status = 'active' AND EXISTS (
             SELECT 1 FROM bot_glossary_terms r
             WHERE r.status = 'rejected' AND r.term_key IN (SELECT value FROM json_each(?4)) AND r.meaning_key = ?5)`,
        )
        .bind(id, reviewerId, at, forms, row.meaning_key)
        .run();
      return false;
    },
  };
}
