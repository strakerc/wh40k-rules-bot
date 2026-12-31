// Follow-up answers. When members correct an answer (the Correct this button, the message command, or a reply the
// bot sorted as a correction), the bot answers the question again with their corrections and posts the new ruling
// as a reply under the old answer.
//
// Corrections that arrive within WINDOW_MS of the first one on an answer are answered together: the cron (every
// 5 minutes) claims the batch once that window has closed and queues it; the queue consumer, which has the time for
// a Claude call, writes and posts the follow-up. A follow-up is an answer of its own, so it can be corrected in turn.

import { RefusedError, storedAnswerText, type Answer, type FollowUp } from "./answer";
import { DiscordHttpError, RateLimitedError } from "./botApi";
import type { DiscordMessageBody } from "./discord";
import type { Budget } from "./feedback";
import { Glossary } from "./glossary";
import { toEntry, type GlossaryStore } from "./glossaryStore";
import { renderAnswer } from "./render";
import { isOutdated, NOTES_TOP_K, retrieve, type Context, type Note, type Search } from "./retrieve";
import { askWithSecondLook, SECOND_LOOK_BEFORE_MS } from "./secondLook";
import type { CorrectionRow, SourceRef, Store } from "./store";

/** Corrections this close together are answered in one follow-up. */
export const WINDOW_MS = 5 * 60 * 1000;
/** A correction older than this (the bot was down, say) gets no follow-up: the conversation has moved on. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** New follow-ups queued per cron run, and failed ones tried again (each run does both). */
export const MAX_PER_RUN = 1;
export const MAX_RETRIES_PER_RUN = 1;
export const MAX_ATTEMPTS = 3;
/** Answers past a limit whose corrections are set aside per run. */
const MAX_SKIPS_PER_RUN = 2;
/**
 * Limits, since a button correction counts at once with no review: an answer gets at most this many follow-ups,
 * and the bot posts at most MAX_PER_DAY in any 24 hours. Corrections past a limit are kept as notes but get no
 * follow-up. A follow-up is an answer of its own, so a chain of corrections on follow-ups is held by the daily limit.
 */
export const MAX_PER_ANSWER = 2;
export const MAX_PER_DAY = 20;
/**
 * A follow-up still queued or being written after this long was dropped (the consumer died, or couldn't run it).
 * Longer than the consumer can take: two Claude attempts of 4 minutes, retrieval and the post.
 */
export const STALE_MS = 20 * 60 * 1000;
/** Corrections read per run to find the batches, and answered in one follow-up at most. */
const PENDING_LIMIT = 100;
export const MAX_BATCH = 20;
/**
 * The most a run spends on follow-ups, so the jobs after it keep most of the budget. Enough for all of a run's
 * work: finding dropped ones and the corrections (2 queries), a retry (3 with putting it back), a claim (5 with
 * undoing it) and the skips (1 each).
 */
export const FOLLOWUP_BUDGET: Budget = { requests: MAX_PER_RUN + MAX_RETRIES_PER_RUN, queries: 2 + 3 * MAX_RETRIES_PER_RUN + 5 * MAX_PER_RUN + MAX_SKIPS_PER_RUN };
/** Mentions named in a follow-up's first line; the rest are counted. */
const MAX_NAMED = 5;

export interface FollowupJob {
  kind: "followup";
  followupId: number;
}

export function isFollowupJob(job: unknown): job is FollowupJob {
  return typeof job === "object" && job !== null && (job as { kind?: unknown }).kind === "followup";
}

export interface PendingCorrection {
  id: number;
  answer_id: string;
  created_at: string;
  /** Follow-ups members may have seen under this answer (posted, or uncertain once written): its limit counts these. */
  followups: number;
  /** Follow-ups made since `sinceIso` (any outcome but skipped), the same on every row. */
  today: number;
}

export interface FollowupTarget {
  id: number;
  status: string;
  attempts: number;
  answer_id: string;
  question: string;
  answer: string | null;
  guild_id: string | null;
  channel_id: string | null;
  user_id: string;
  message_id: string | null;
  is_private: number;
  /** The ruling of the newest follow-up members may have seen under this answer, if any: what they take as current. */
  latest_ruling: string | null;
}

export type FollowupOutcome = "posted" | "failed" | "skipped" | "uncertain";

/** Members who asked to be forgotten are left out of everything follow-ups read. */
const NOT_FORGOTTEN = "NOT EXISTS (SELECT 1 FROM bot_members m WHERE m.user_id = c.author_id AND m.forgotten = 1)";

export interface FollowupStore {
  /**
   * Corrections with no follow-up yet, oldest first, made since `sinceIso`, on public answers that were posted.
   * Only ones members can see: a correction read from a reply counts once its review card is shown, and a
   * rejected one, or one from a member who asked to be forgotten, never counts. Answers with a follow-up still on
   * the way (queued, being written, or failed with tries left and made since `sinceIso`) are left out, so one follow-up at a time is written
   * against the one before it, and at most `perAnswer` corrections are read per answer, so one busy answer can't
   * take every row and hold back the others.
   */
  pendingCorrections(sinceIso: string, limit: number, perAnswer: number): Promise<PendingCorrection[]>;
  /** Creates a queued follow-up for these corrections. null if another run took them all first. */
  claim(answerId: string, correctionIds: number[], at: string): Promise<number | null>;
  /** Marks corrections that will never get a follow-up (past a limit). */
  skip(correctionIds: number[]): Promise<void>;
  /** Undoes a claim whose job couldn't be queued, so the next run tries again. */
  release(followupId: number): Promise<void>;
  /**
   * Follow-ups dropped on the way (still queued or posting at `beforeIso`): failed, so they are tried again, unless
   * the follow-up was already written, when it may have been posted: uncertain, never retried (or posted, when its
   * answer row has the message, and only the last step was lost). Returns how many.
   */
  recoverStale(beforeIso: string, at: string): Promise<number>;
  /**
   * Failed follow-ups to try again: fewer than maxAttempts failures, the last one before `beforeIso`, made since
   * `sinceIso` (an older one is left: the conversation has moved on).
   */
  retryable(maxAttempts: number, beforeIso: string, sinceIso: string, limit: number): Promise<number[]>;
  /** failed → queued. false if it wasn't failed any more. */
  requeue(followupId: number, at: string): Promise<boolean>;
  /** queued → failed when its job couldn't be sent, without counting an attempt (none was made). */
  unqueue(followupId: number, at: string): Promise<void>;
  get(followupId: number): Promise<FollowupTarget | null>;
  /** The corrections a follow-up answers, oldest first (rejected ones and forgotten members' left out). */
  corrections(followupId: number): Promise<CorrectionRow[]>;
  /** Corrections to the same answer that earlier follow-ups members may have seen answered (same filters). */
  earlierCorrections(answerId: string, followupId: number): Promise<CorrectionRow[]>;
  /** queued → posting. false if another delivery of the job got there first. */
  start(followupId: number, at: string): Promise<boolean>;
  finish(followupId: number, outcome: FollowupOutcome, at: string, extra?: { newAnswerId?: string; messageId?: string }): Promise<void>;
}

/** The follow-up's own row in bot_answers. Interaction ids are numbers, so this can't clash with one. */
export function followupAnswerId(followupId: number): string {
  return `fu${followupId}`;
}

export function d1FollowupStore(db: D1Database): FollowupStore {
  // A reply correction whose card went up but whose note couldn't be indexed stays correction_unshown and gets no
  // follow-up: accepted, since that needs the index to fail for about 45 minutes, and the card says it was saved.
  const shown = `c.status != 'rejected' AND ${NOT_FORGOTTEN}
    AND (c.source = 'button' OR EXISTS (SELECT 1 FROM bot_replies r WHERE r.correction_id = c.id AND r.kind = 'correction'))`;
  // A follow-up members may have seen: posted, or uncertain (the post got no answer) once its ruling was written.
  // Taken as seen, so the next one builds on it rather than restating or contradicting it.
  const seen = (p: string) => `(${p}.status = 'posted' OR (${p}.status = 'uncertain'
    AND EXISTS (SELECT 1 FROM bot_answers w WHERE w.id = ${p}.new_answer_id AND w.answer IS NOT NULL)))`;
  return {
    async pendingCorrections(sinceIso, limit, perAnswer) {
      const { results } = await db
        .prepare(
          `SELECT id, answer_id, created_at, followups,
             (SELECT COUNT(*) FROM bot_followups f WHERE f.created_at >= ?1 AND f.status != 'skipped') AS today
           FROM (
             SELECT c.id, c.answer_id, c.created_at,
               (SELECT COUNT(*) FROM bot_followups f WHERE f.answer_id = c.answer_id AND ${seen("f")}) AS followups,
               ROW_NUMBER() OVER (PARTITION BY c.answer_id ORDER BY c.created_at, c.id) AS n
             FROM bot_corrections c JOIN bot_answers a ON a.id = c.answer_id
             WHERE c.followup_id IS NULL AND c.created_at >= ?1 AND ${shown}
               AND a.is_private = 0 AND a.message_id IS NOT NULL AND a.channel_id IS NOT NULL AND a.answer IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM bot_followups f WHERE f.answer_id = c.answer_id
                 AND (f.status IN ('queued', 'posting') OR (f.status = 'failed' AND f.attempts < ?3 AND f.created_at >= ?1)))
           ) WHERE n <= ?4
           ORDER BY created_at, id LIMIT ?2`,
        )
        .bind(sinceIso, limit, MAX_ATTEMPTS, perAnswer)
        .all<PendingCorrection>();
      return results;
    },

    async claim(answerId, correctionIds, at) {
      // One batch (a transaction), so a run that dies part way never leaves a follow-up with no corrections: it
      // would count against the limits. The follow-up is created, takes the corrections no other run took first
      // (one JSON parameter, so a big batch can't pass D1's limit on bound parameters), and is deleted again if
      // it got none.
      const [inserted, claimed] = await db.batch([
        db.prepare("INSERT INTO bot_followups (answer_id, status, created_at, updated_at) VALUES (?1, 'queued', ?2, ?2)").bind(answerId, at),
        db.prepare(
          `UPDATE bot_corrections SET followup_id = last_insert_rowid()
           WHERE id IN (SELECT value FROM json_each(?1)) AND followup_id IS NULL`,
        ).bind(JSON.stringify(correctionIds)),
        db.prepare(
          `DELETE FROM bot_followups WHERE id = last_insert_rowid()
             AND NOT EXISTS (SELECT 1 FROM bot_corrections WHERE followup_id = last_insert_rowid())`,
        ),
      ]);
      return claimed?.meta.changes ? Number(inserted!.meta.last_row_id) : null;
    },

    async skip(correctionIds) {
      if (!correctionIds.length) return;
      await db
        .prepare("UPDATE bot_corrections SET followup_id = 0 WHERE id IN (SELECT value FROM json_each(?1)) AND followup_id IS NULL")
        .bind(JSON.stringify(correctionIds))
        .run();
    },

    async release(followupId) {
      await db.batch([
        // Only while it is still queued: if a delivery of the job started it meanwhile, its corrections stay claimed.
        db.prepare(
          `UPDATE bot_corrections SET followup_id = NULL
           WHERE followup_id = ?1 AND EXISTS (SELECT 1 FROM bot_followups WHERE id = ?1 AND status = 'queued')`,
        ).bind(followupId),
        db.prepare("DELETE FROM bot_followups WHERE id = ?1 AND status = 'queued'").bind(followupId),
      ]);
    },

    async recoverStale(beforeIso, at) {
      // One statement (every SET reads the old row): posted when its answer row has the message, so only the last
      // step was lost; uncertain when the ruling was written, since the post comes right after and may have gone
      // out; otherwise failed, to be tried again.
      const fu = "SELECT 1 FROM bot_answers a WHERE a.id = 'fu' || bot_followups.id";
      const posted = `status = 'posting' AND EXISTS (${fu} AND a.message_id IS NOT NULL)`;
      const written = `status = 'posting' AND EXISTS (${fu} AND a.answer IS NOT NULL)`;
      const res = await db
        .prepare(
          `UPDATE bot_followups SET
             status = CASE WHEN ${posted} THEN 'posted' WHEN ${written} THEN 'uncertain' ELSE 'failed' END,
             attempts = attempts + CASE WHEN ${written} THEN 0 ELSE 1 END,
             new_answer_id = CASE WHEN ${written} THEN 'fu' || id ELSE new_answer_id END,
             message_id = CASE WHEN ${posted} THEN (SELECT a.message_id FROM bot_answers a WHERE a.id = 'fu' || bot_followups.id)
                          ELSE message_id END,
             updated_at = ?2
           WHERE status IN ('queued', 'posting') AND updated_at < ?1`,
        )
        .bind(beforeIso, at)
        .run();
      return res.meta.changes;
    },

    async retryable(maxAttempts, beforeIso, sinceIso, limit) {
      const { results } = await db
        .prepare(
          `SELECT id FROM bot_followups WHERE status = 'failed' AND attempts < ?1 AND updated_at < ?2 AND created_at >= ?3
           ORDER BY updated_at LIMIT ?4`,
        )
        .bind(maxAttempts, beforeIso, sinceIso, limit)
        .all<{ id: number }>();
      return results.map((r) => r.id);
    },

    async requeue(followupId, at) {
      const res = await db
        .prepare("UPDATE bot_followups SET status = 'queued', updated_at = ?2 WHERE id = ?1 AND status = 'failed'")
        .bind(followupId, at)
        .run();
      return res.meta.changes > 0;
    },

    async unqueue(followupId, at) {
      await db
        .prepare("UPDATE bot_followups SET status = 'failed', updated_at = ?2 WHERE id = ?1 AND status = 'queued'")
        .bind(followupId, at)
        .run();
    },

    async get(followupId) {
      return db
        .prepare(
          `SELECT f.id, f.status, f.attempts, f.answer_id, a.question, a.answer, a.guild_id, a.channel_id, a.user_id,
                  a.message_id, a.is_private,
                  (SELECT na.answer FROM bot_followups p JOIN bot_answers na ON na.id = p.new_answer_id
                   WHERE p.answer_id = f.answer_id AND ${seen("p")} AND p.id != f.id
                   ORDER BY p.id DESC LIMIT 1) AS latest_ruling
           FROM bot_followups f JOIN bot_answers a ON a.id = f.answer_id WHERE f.id = ?1`,
        )
        .bind(followupId)
        .first<FollowupTarget>();
    },

    async corrections(followupId) {
      const { results } = await db
        .prepare(`SELECT c.* FROM bot_corrections c WHERE c.followup_id = ?1 AND ${shown} ORDER BY c.created_at, c.id`)
        .bind(followupId)
        .all<CorrectionRow>();
      return results;
    },

    async earlierCorrections(answerId, followupId) {
      const { results } = await db
        .prepare(
          `SELECT c.* FROM bot_corrections c
           WHERE c.answer_id = ?1 AND c.followup_id > 0 AND c.followup_id != ?2 AND ${shown}
             AND EXISTS (SELECT 1 FROM bot_followups p WHERE p.id = c.followup_id AND ${seen("p")})
           ORDER BY c.created_at, c.id`,
        )
        .bind(answerId, followupId)
        .all<CorrectionRow>();
      return results;
    },

    async start(followupId, at) {
      const [res] = await db.batch([
        db.prepare("UPDATE bot_followups SET status = 'posting', updated_at = ?2 WHERE id = ?1 AND status = 'queued'").bind(followupId, at),
        // A ruling left by an earlier try that was never posted: cleared, so a dropped retry isn't taken for one
        // that may have posted (recoverStale).
        db.prepare(
          `UPDATE bot_answers SET answer = NULL WHERE id = ?3 AND message_id IS NULL
             AND EXISTS (SELECT 1 FROM bot_followups WHERE id = ?1 AND status = 'posting' AND updated_at = ?2)`,
        ).bind(followupId, at, followupAnswerId(followupId)),
      ]);
      return (res?.meta.changes ?? 0) > 0;
    },

    async finish(followupId, outcome, at, extra = {}) {
      const update = db
        .prepare(
          `UPDATE bot_followups SET status = ?2, updated_at = ?3, attempts = attempts + ?4,
             new_answer_id = COALESCE(?5, new_answer_id), message_id = COALESCE(?6, message_id)
           WHERE id = ?1`,
        )
        .bind(followupId, outcome, at, outcome === "failed" ? 1 : 0, extra.newAnswerId ?? null, extra.messageId ?? null);
      if (outcome !== "posted" || !extra.newAnswerId || !extra.messageId) {
        await update.run();
        return;
      }
      // Its answer row gets the message too, in the same batch, so the follow-up can always be corrected in turn.
      await db.batch([
        update,
        db.prepare("UPDATE bot_answers SET message_id = ?2 WHERE id = ?1").bind(extra.newAnswerId, extra.messageId),
      ]);
    },
  };
}

// ---- the cron's part: find closed windows and queue them ----

export interface QueueDeps {
  followups: FollowupStore;
  send(job: FollowupJob): Promise<void>;
  now(): string;
  nowMs(): number;
  /** What the cron run may still spend; this job stops before it would go below zero. */
  budget: Budget;
}

/** The corrections answered together: those made within WINDOW_MS of the first. null while that window is open. */
export function closedBatch(pending: Pick<PendingCorrection, "id" | "created_at">[], nowMs: number): number[] | null {
  if (!pending.length) return null;
  const first = Date.parse(pending[0]!.created_at);
  if (Number.isNaN(first) || nowMs - first < WINDOW_MS) return null;
  return pending.filter((c) => Date.parse(c.created_at) < first + WINDOW_MS).map((c) => c.id);
}

function log(event: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ event, ...data }));
}

/**
 * Never throws: a problem is logged and the next run carries on. Returns how many new follow-ups it queued.
 * Spends at most FOLLOWUP_BUDGET of the run's budget.
 */
export async function queueFollowups(d: QueueDeps): Promise<number> {
  let queued = 0;
  let skips = 0;
  const share: Budget = {
    requests: Math.min(FOLLOWUP_BUDGET.requests, d.budget.requests),
    queries: Math.min(FOLLOWUP_BUDGET.queries, d.budget.queries),
  };
  const can = (requests: number, queries: number) => share.requests >= requests && share.queries >= queries;
  const take = (requests: number, queries: number) => {
    share.requests -= requests;
    share.queries -= queries;
    d.budget.requests -= requests;
    d.budget.queries -= queries;
  };
  try {
    // Dropped follow-ups first, so they can be retried below.
    if (!can(0, 2)) return 0;
    take(0, 1);
    const recovered = await d.followups.recoverStale(new Date(d.nowMs() - STALE_MS).toISOString(), d.now());
    if (recovered) log("followup_recovered", { count: recovered });
    const since = new Date(d.nowMs() - MAX_AGE_MS).toISOString();

    // Failed ones before new ones, so a busy day can't keep a failed follow-up (and its answer) waiting.
    if (can(1, 3)) {
      take(0, 1);
      const before = new Date(d.nowMs() - WINDOW_MS).toISOString();
      for (const id of await d.followups.retryable(MAX_ATTEMPTS, before, since, MAX_RETRIES_PER_RUN)) {
        // Requeueing is 1 query; putting it back when the job can't be sent is 1 more.
        if (!can(1, 2)) break;
        take(0, 1);
        if (!(await d.followups.requeue(id, d.now()))) continue;
        take(1, 0);
        try {
          await d.send({ kind: "followup", followupId: id });
          log("followup_requeued", { followup: id });
        } catch (err) {
          // Back to failed, without counting an attempt, so the next run sends it again.
          take(0, 1);
          await d.followups.unqueue(id, d.now());
          log("followup_queue_failed", { followup: id, error: String(err) });
          return queued;
        }
      }
    }

    if (!can(0, 1)) return queued;
    take(0, 1);
    const pending = await d.followups.pendingCorrections(since, PENDING_LIMIT, MAX_BATCH);
    let today = pending[0]?.today ?? 0;
    const byAnswer = new Map<string, PendingCorrection[]>();
    for (const c of pending) byAnswer.set(c.answer_id, [...(byAnswer.get(c.answer_id) ?? []), c]);

    for (const [answerId, corrections] of byAnswer) {
      if (queued >= MAX_PER_RUN) break;
      const batch = closedBatch(corrections, d.nowMs())?.slice(0, MAX_BATCH);
      if (!batch) continue;
      if (corrections[0]!.followups >= MAX_PER_ANSWER || today >= MAX_PER_DAY) {
        if (skips >= MAX_SKIPS_PER_RUN || !can(0, 1)) continue;
        skips++;
        take(0, 1);
        await d.followups.skip(batch);
        log("followup_limited", { answer: answerId, corrections: batch, reason: today >= MAX_PER_DAY ? "day" : "answer" });
        continue;
      }
      // Claiming is 3 queries (one batch); undoing a claim that couldn't be queued is 2 more.
      if (!can(1, 5)) break;
      take(0, 3);
      const id = await d.followups.claim(answerId, batch, d.now());
      if (id === null) continue;
      take(1, 0);
      try {
        await d.send({ kind: "followup", followupId: id });
        queued++;
        today++;
        // `offered`: claim takes the ones no other run took first; corrections(id) lists what it answers.
        log("followup_queued", { followup: id, answer: answerId, offered: batch });
      } catch (err) {
        take(0, 2);
        await d.followups.release(id);
        log("followup_queue_failed", { followup: id, error: String(err) });
        break;
      }
    }
  } catch (err) {
    log("followup_queue_job_failed", { error: String(err) });
  }
  return queued;
}

// ---- the queue consumer's part: write and post the follow-up ----

export interface FollowupDeps {
  followups: FollowupStore;
  store: Store;
  search: Search;
  glossary: GlossaryStore;
  ask(question: string, ctx: Context, followUp: FollowUp): Promise<Answer>;
  /** Posts in a channel as the bot, with no pings. */
  post(channelId: string, body: DiscordMessageBody & { message_reference?: unknown }): Promise<{ id: string }>;
  now(): string;
}

/**
 * Notes in this order, numbered N1, N2…: the new corrections, the ones earlier follow-ups answered, then the other
 * notes retrieval found. `keys` are the new corrections' keys.
 */
export function withCorrections(
  ctx: Context,
  fresh: CorrectionRow[],
  earlier: CorrectionRow[],
  current: Record<string, string>,
): { ctx: Context; keys: string[] } {
  const ids = new Set([...fresh, ...earlier].map((r) => r.id));
  const fromRows: Omit<Note, "key">[] = [...fresh, ...earlier].map((r) => ({
    id: r.id, question: r.question, correction: r.correction, reference: r.reference, verified: r.status === "verified",
    authorName: r.author_name, outdated: isOutdated(r, current),
  }));
  const others = ctx.notes.filter((n) => !ids.has(n.id)).slice(0, NOTES_TOP_K);
  const notes = [...fromRows, ...others].map((n, i) => ({ ...n, key: `N${i + 1}` }));
  return { ctx: { ...ctx, notes }, keys: notes.slice(0, fresh.length).map((n) => n.key) };
}

/**
 * The previous ruling without its [S1]/[N2] citations: those numbered the sources of another answer, and in this
 * one the same keys mean something else.
 */
export function withoutCitations(text: string): string {
  return text.replace(/ ?(?:\[\s*[SN]\d+(?:\s*(?:[,;&]|and|[-–—]|to)\s*[SN]\d+)*\s*\])+/g, "");
}

/**
 * "after corrections from <@1> and <@2>", one id per correction (mentions never ping: every post is sent with no
 * allowed mentions).
 */
export function followupHeader(authorIds: string[]): string {
  const all = [...new Set(authorIds)];
  const who = all.slice(0, MAX_NAMED).map((id) => `<@${id}>`);
  const rest = all.length - MAX_NAMED;
  if (rest > 0) who.push(rest === 1 ? "1 other" : `${rest} others`);
  const list = who.length <= 1 ? who.join("") : `${who.slice(0, -1).join(", ")} and ${who.at(-1)}`;
  return `🔄 **Second look**, after ${authorIds.length === 1 ? "a correction" : "corrections"} from ${list}:`;
}

/** Runs in the queue consumer. Never throws. */
export async function followupJob(job: FollowupJob, d: FollowupDeps): Promise<void> {
  const id = job.followupId;
  const fail = async (outcome: FollowupOutcome, reason: string, extra?: { newAnswerId?: string }) => {
    log("followup_" + outcome, { followup: id, reason });
    await d.followups.finish(id, outcome, d.now(), extra)
      .catch((err) => log("followup_finish_failed", { followup: id, error: String(err) }));
  };
  let target: FollowupTarget | null;
  try {
    target = await d.followups.get(id);
    // Queues deliver at least once: only the delivery that moves it from queued to posting carries on.
    if (!target || target.status !== "queued" || !(await d.followups.start(id, d.now()))) return;
  } catch (err) {
    log("followup_start_failed", { followup: id, error: String(err) });
    return;
  }
  if (target.is_private || !target.channel_id || !target.message_id || !target.answer) return fail("skipped", "not a public posted answer");

  const newAnswerId = followupAnswerId(id);
  const startedMs = Date.parse(d.now());
  let body: DiscordMessageBody;
  try {
    // Corrections rejected since, or whose author asked to be forgotten, drop out here.
    const fresh = await d.followups.corrections(id);
    if (!fresh.length) return fail("skipped", "its corrections were withdrawn");
    const earlier = await d.followups.earlierCorrections(target.answer_id, id);
    const memberTerms = await d.glossary.activeTerms().catch(() => []);
    const verified = memberTerms.filter((t) => t.status === "verified").map(toEntry);
    const found = await retrieve(target.question, d.search, d.store, Glossary.withMemberTerms(verified));
    const rows = [...fresh, ...earlier];
    const docIds = [...new Set(rows.flatMap((r) => Object.keys(JSON.parse(r.doc_versions || "{}") as Record<string, string>)))];
    const { ctx: first, keys } = withCorrections(found, fresh, earlier, await d.store.currentFiles(docIds));
    // What members see as the ruling now: the last follow-up's, if one was posted, else the answer's.
    const previousAnswer = withoutCitations(target.latest_ruling ?? target.answer);
    const question = target.question;
    let answer: Answer, ctx: Context;
    try {
      ({ answer, ctx } = await askWithSecondLook((c) => d.ask(question, c, { previousAnswer, noteKeys: keys }), first, {
        search: d.search, store: d.store, hasTime: () => Date.parse(d.now()) - startedMs < SECOND_LOOK_BEFORE_MS,
      }));
    } catch (err) {
      // Claude won't answer it: trying again gets the same, so it is never retried.
      if (err instanceof RefusedError) return fail("skipped", String(err));
      throw err;
    }
    await d.store.startAnswer({
      id: newAnswerId, guildId: target.guild_id ?? undefined, channelId: target.channel_id, userId: target.user_id,
      question: target.question, isPrivate: false, createdAt: d.now(),
    });
    const sources: SourceRef[] = ctx.sources
      .filter((s) => answer.sourceKeys.includes(s.key))
      .map((s) => ({ chunk_id: s.chunkId, doc_id: s.docId, doc_version: s.docVersion, page: s.page, ...(s.unofficial ? { unofficial: true as const } : {}) }));
    const noteIds = ctx.notes.filter((n) => answer.noteKeys.includes(n.key)).map((n) => n.id);
    await d.store.finishAnswer({ id: newAnswerId, answer: storedAnswerText(answer.answer, (ctx.lore ?? []).map((l) => l.key)), sources, noteIds, confidence: answer.confidence, model: answer.model });
    body = { ...renderAnswer(newAnswerId, answer, ctx), content: followupHeader(fresh.map((r) => r.author_id)) };
  } catch (err) {
    return fail("failed", String(err));
  }

  let messageId: string;
  try {
    messageId = (await d.post(target.channel_id, {
      ...body,
      // Under the corrected answer; still posted if that message was deleted.
      message_reference: { message_id: target.message_id, fail_if_not_exists: false },
    })).id;
  } catch (err) {
    // Refused (4xx or a rate limit): nothing went out, so it can be tried again. Otherwise it may have posted.
    const refused = err instanceof RateLimitedError || (err instanceof DiscordHttpError && err.status >= 400 && err.status < 500);
    return fail(refused ? "failed" : "uncertain", String(err), { newAnswerId });
  }
  // The answer row first, on its own: if finishing fails, recoverStale finds the message there and marks it posted.
  await d.store.setAnswerMessage(newAnswerId, messageId)
    .catch((err) => log("followup_save_message_failed", { followup: id, error: String(err) }));
  await d.followups.finish(id, "posted", d.now(), { newAnswerId, messageId })
    .catch((err) => log("followup_finish_failed", { followup: id, error: String(err) }));
  log("followup_posted", { followup: id, answer: target.answer_id, message: messageId });
}
