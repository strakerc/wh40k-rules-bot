// D1 access for the scheduled jobs: feedback read from Discord (reactions, replies) and release announcements.
// Tables are in migrations/0103_bot_feedback_loop.sql.

export interface TrackedAnswer {
  id: string;
  question: string;
  answer: string;
  sources: string; // JSON SourceRef[]
  channel_id: string;
  message_id: string;
}

export interface NewReply {
  messageId: string;
  answerId: string;
  channelId: string;
  authorId: string;
  authorName: string;
  content: string;
  createdAt: string;
}

export interface ReplyToSort {
  message_id: string;
  answer_id: string;
  channel_id: string;
  author_id: string;
  author_name: string;
  content: string;
  /** null until sorted; correction_unshown: a note was made but its review card couldn't be posted yet. */
  kind: ReplyKind | null;
  correction_id: number | null;
  question: string;
  answer: string;
  sources: string;
  /** The note made from it, for a correction_unshown reply. */
  correction: string | null;
  reference: string | null;
  correction_author: string | null;
  /** active | verified | rejected, for a correction_unshown reply. */
  correction_status: string | null;
}

export type ReplyKind = "correction" | "correction_unshown" | "joke" | "agree" | "disagree" | "question" | "other" | "unreadable";

export interface FeedbackStore {
  /** Answered, public answers with a Discord message, newest first. */
  trackedAnswers(sinceIso: string, guildId: string | undefined, limit: number): Promise<TrackedAnswer[]>;
  /**
   * Of those, outside channels the bot can't read for now and except deleted ones (checked at NEVER_AGAIN),
   * the ones whose reactions were read longest ago (never read first).
   */
  answersForReactionCheck(sinceIso: string, guildId: string | undefined, nowIso: string, limit: number): Promise<TrackedAnswer[]>;
  /** How far each channel has been read, and until when it is skipped (the bot couldn't read it). */
  channelStates(): Promise<Map<string, { cursor: string; pausedUntil: string | null }>>;
  pauseChannel(channelId: string, fromMessageId: string, untilIso: string, at: string): Promise<void>;
  /** Saves replies (ignoring ones already saved, and any from forgotten members) and the channel's new read position, in one batch. */
  saveReplies(channelId: string, replies: NewReply[], cursor: string, at: string): Promise<void>;
  setReactions(answerId: string, counts: { emoji: string; count: number }[], at: string): Promise<void>;
  /** Records a check that couldn't read the message, keeping the counts saved before. A far-future `at` stops the checks. */
  markReactionsChecked(answerId: string, at: string): Promise<void>;
  /** Replies not sorted yet, and corrections whose review card still has to be shown (fewer than maxAttempts failures). */
  unsortedReplies(limit: number, maxAttempts: number): Promise<ReplyToSort[]>;
  /** false if the reply is gone (its author asked to be forgotten). */
  markReply(messageId: string, kind: ReplyKind, at: string, correctionId?: number): Promise<boolean>;
  /** Marks every unsorted reply with no text (the Message Content intent is off) as unreadable. One query. */
  markEmptyRepliesUnreadable(at: string): Promise<void>;
  /** Counts a failed attempt to sort a reply; returns the attempts so far. */
  replySortFailed(messageId: string): Promise<number>;
  /** A token if this run now holds the lock, else null. A crashed holder's lock expires after ttlMs. */
  acquireLock(name: string, nowMs: number, ttlMs: number): Promise<number | null>;
  /** Releases the lock only if it is still the one this run took. */
  releaseLock(name: string, token: number): Promise<void>;
}

/** posting: the post is being sent. Treated as done, so a run that dies mid-post can lose a post but never repeat one. */
export type ReleaseStatus = "posting" | "announced" | "dry_run" | "failed" | "given_up" | "silent";

export interface ReleaseStore {
  releaseStatus(prNumbers: number[]): Promise<Map<number, { status: ReleaseStatus; attempts: number }>>;
  /** Titles and opening lines of recent posts, newest first, so new posts don't repeat them. */
  recentReleasePosts(limit: number): Promise<{ title: string; opening: string }[]>;
  /** Records changes with nothing to announce (keeps any status they already have). */
  markSilent(prNumbers: number[], at: string): Promise<void>;
  /** Marks the changes as being posted, before the post is sent. */
  markPosting(prNumbers: number[], at: string): Promise<void>;
  recordReleases(prNumbers: number[], r: { status: "announced" | "dry_run"; title: string; opening: string; messageId: string | null; at: string }): Promise<void>;
  /** Counts a failed attempt; after maxAttempts the change is given up on so it can't block later ones. */
  recordReleaseFailure(prNumbers: number[], at: string, maxAttempts: number): Promise<void>;
}

/** A "last checked" time that takes an answer out of the reaction checks for good (its message is gone). */
export const NEVER_AGAIN = "9999-12-31T23:59:59.999Z";

const TRACKED = `SELECT id, question, answer, sources, channel_id, message_id FROM bot_answers
  WHERE is_private = 0 AND answer IS NOT NULL AND message_id IS NOT NULL AND channel_id IS NOT NULL
    AND created_at >= ?1 AND (?2 IS NULL OR guild_id = ?2)`;

export function d1FeedbackStore(db: D1Database): FeedbackStore & ReleaseStore {
  return {
    async trackedAnswers(sinceIso, guildId, limit) {
      const { results } = await db.prepare(`${TRACKED} ORDER BY created_at DESC LIMIT ?3`).bind(sinceIso, guildId ?? null, limit).all<TrackedAnswer>();
      return results;
    },

    async answersForReactionCheck(sinceIso, guildId, nowIso, limit) {
      // SQLite sorts NULL first in ascending order, so never-checked answers come first.
      const { results } = await db
        .prepare(
          `${TRACKED} AND channel_id NOT IN (SELECT channel_id FROM bot_channel_cursors WHERE paused_until > ?4)
             AND (feedback_checked_at IS NULL OR feedback_checked_at < ?5)
           ORDER BY feedback_checked_at ASC, created_at DESC LIMIT ?3`,
        )
        .bind(sinceIso, guildId ?? null, limit, nowIso, NEVER_AGAIN)
        .all<TrackedAnswer>();
      return results;
    },

    async channelStates() {
      const { results } = await db
        .prepare("SELECT channel_id, last_message_id, paused_until FROM bot_channel_cursors")
        .all<{ channel_id: string; last_message_id: string; paused_until: string | null }>();
      return new Map(results.map((r) => [r.channel_id, { cursor: r.last_message_id, pausedUntil: r.paused_until }]));
    },

    async pauseChannel(channelId, fromMessageId, untilIso, at) {
      await db
        .prepare(
          `INSERT INTO bot_channel_cursors (channel_id, last_message_id, paused_until, updated_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (channel_id) DO UPDATE SET paused_until = excluded.paused_until, updated_at = excluded.updated_at`,
        )
        .bind(channelId, fromMessageId, untilIso, at)
        .run();
    },

    async saveReplies(channelId, replies, cursor, at) {
      await db.batch([
        ...replies.map((r) =>
          db
            .prepare(
              // Never from a member wiped with /roster forget.
              `INSERT OR IGNORE INTO bot_replies (message_id, answer_id, channel_id, author_id, author_name, content, created_at)
               SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
               WHERE NOT EXISTS (SELECT 1 FROM bot_members WHERE user_id = ?4 AND forgotten = 1)`,
            )
            .bind(r.messageId, r.answerId, r.channelId, r.authorId, r.authorName, r.content, r.createdAt),
        ),
        db
          .prepare(
            `INSERT INTO bot_channel_cursors (channel_id, last_message_id, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (channel_id) DO UPDATE SET last_message_id = excluded.last_message_id, paused_until = NULL, updated_at = excluded.updated_at`,
          )
          .bind(channelId, cursor, at),
      ]);
    },

    async setReactions(answerId, counts, at) {
      await db.batch([
        db.prepare("DELETE FROM bot_reactions WHERE answer_id = ?1").bind(answerId),
        ...counts.map((c) =>
          db.prepare("INSERT INTO bot_reactions (answer_id, emoji, count, updated_at) VALUES (?1, ?2, ?3, ?4)").bind(answerId, c.emoji, c.count, at),
        ),
        db.prepare("UPDATE bot_answers SET feedback_checked_at = ?2 WHERE id = ?1").bind(answerId, at),
      ]);
    },

    async markReactionsChecked(answerId, at) {
      await db.prepare("UPDATE bot_answers SET feedback_checked_at = ?2 WHERE id = ?1").bind(answerId, at).run();
    },

    async unsortedReplies(limit, maxAttempts) {
      const { results } = await db
        .prepare(
          `SELECT r.message_id, r.answer_id, r.channel_id, r.author_id, r.author_name, r.content, r.kind, r.correction_id,
                  a.question, a.answer, a.sources, c.correction, c.reference, c.author_name AS correction_author,
                  c.status AS correction_status
           FROM bot_replies r JOIN bot_answers a ON a.id = r.answer_id LEFT JOIN bot_corrections c ON c.id = r.correction_id
           WHERE r.classified_at IS NULL
              OR (r.kind = 'correction_unshown' AND r.sort_attempts < ?2 AND c.status IN ('active', 'verified'))
           -- New replies first: review cards waiting for a retry take only the room left, so cards that can't be
           -- posted never hold up sorting.
           ORDER BY r.classified_at IS NOT NULL, r.created_at ASC LIMIT ?1`,
        )
        .bind(limit, maxAttempts)
        .all<ReplyToSort>();
      return results;
    },

    async markReply(messageId, kind, at, correctionId) {
      const res = await db
        // A correction whose card still has to be shown starts its own count of attempts.
        .prepare(
          `UPDATE bot_replies SET kind = ?2, classified_at = ?3, correction_id = ?4,
             sort_attempts = CASE WHEN ?2 = 'correction_unshown' THEN 0 ELSE sort_attempts END
           WHERE message_id = ?1`,
        )
        .bind(messageId, kind, at, correctionId ?? null)
        .run();
      return (res.meta.changes ?? 0) > 0;
    },

    async markEmptyRepliesUnreadable(at) {
      await db
        .prepare("UPDATE bot_replies SET kind = 'unreadable', classified_at = ?1 WHERE classified_at IS NULL AND trim(content) = ''")
        .bind(at)
        .run();
    },

    async replySortFailed(messageId) {
      const row = await db
        .prepare("UPDATE bot_replies SET sort_attempts = sort_attempts + 1 WHERE message_id = ?1 RETURNING sort_attempts")
        .bind(messageId)
        .first<{ sort_attempts: number }>();
      return row?.sort_attempts ?? 0;
    },

    async acquireLock(name, nowMs, ttlMs) {
      const token = nowMs + ttlMs;
      const res = await db
        .prepare(
          `INSERT INTO bot_locks (name, expires_at) VALUES (?1, ?2)
           ON CONFLICT (name) DO UPDATE SET expires_at = excluded.expires_at WHERE bot_locks.expires_at < ?3`,
        )
        .bind(name, token, nowMs)
        .run();
      return (res.meta.changes ?? 0) > 0 ? token : null;
    },

    async releaseLock(name, token) {
      await db.prepare("DELETE FROM bot_locks WHERE name = ?1 AND expires_at = ?2").bind(name, token).run();
    },

    async releaseStatus(prNumbers) {
      if (!prNumbers.length) return new Map();
      // As JSON: D1 allows only 100 bound values, and a month can bring more changes than that.
      const { results } = await db
        .prepare("SELECT pr_number, status, attempts FROM bot_releases WHERE pr_number IN (SELECT value FROM json_each(?1))")
        .bind(JSON.stringify(prNumbers))
        .all<{ pr_number: number; status: ReleaseStatus; attempts: number }>();
      return new Map(results.map((r) => [r.pr_number, { status: r.status, attempts: r.attempts }]));
    },

    async recentReleasePosts(limit) {
      const { results } = await db
        .prepare(
          // With MAX() in the columns, SQLite takes opening from the newest row of each title.
          `SELECT title, opening, MAX(updated_at) AS latest FROM bot_releases WHERE title IS NOT NULL AND status IN ('announced', 'dry_run')
           GROUP BY title ORDER BY latest DESC LIMIT ?1`,
        )
        .bind(limit)
        .all<{ title: string; opening: string | null }>();
      return results.map((r) => ({ title: r.title, opening: r.opening ?? "" }));
    },

    // One statement per call whatever the number of changes (the list goes in as JSON), so each costs one query.
    async markSilent(prNumbers, at) {
      await db
        .prepare("INSERT OR IGNORE INTO bot_releases (pr_number, status, attempts, updated_at) SELECT value, 'silent', 0, ?2 FROM json_each(?1)")
        .bind(JSON.stringify(prNumbers), at)
        .run();
    },

    async markPosting(prNumbers, at) {
      await db
        .prepare(
          `INSERT INTO bot_releases (pr_number, status, attempts, updated_at)
           SELECT value, 'posting', 0, ?2 FROM json_each(?1) WHERE true
           ON CONFLICT (pr_number) DO UPDATE SET status = 'posting', updated_at = excluded.updated_at`,
        )
        .bind(JSON.stringify(prNumbers), at)
        .run();
    },

    async recordReleases(prNumbers, r) {
      await db
        .prepare(
          `INSERT INTO bot_releases (pr_number, status, attempts, title, opening, message_id, updated_at)
           SELECT value, ?2, 0, ?3, ?4, ?5, ?6 FROM json_each(?1) WHERE true
           ON CONFLICT (pr_number) DO UPDATE SET status = excluded.status,
             title = excluded.title, opening = excluded.opening, message_id = excluded.message_id, updated_at = excluded.updated_at`,
        )
        .bind(JSON.stringify(prNumbers), r.status, r.title, r.opening, r.messageId, r.at)
        .run();
    },

    async recordReleaseFailure(prNumbers, at, maxAttempts) {
      await db
        .prepare(
          `INSERT INTO bot_releases (pr_number, status, attempts, updated_at)
           SELECT value, CASE WHEN ?3 <= 1 THEN 'given_up' ELSE 'failed' END, 1, ?2 FROM json_each(?1) WHERE true
           ON CONFLICT (pr_number) DO UPDATE SET attempts = bot_releases.attempts + 1, updated_at = excluded.updated_at,
             status = CASE WHEN bot_releases.attempts + 1 >= ?3 THEN 'given_up' ELSE 'failed' END`,
        )
        .bind(JSON.stringify(prNumbers), at, maxAttempts)
        .run();
    },
  };
}
