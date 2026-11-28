// Scheduled job: reads what members did with the bot's answers outside the buttons.
// - replies to an answer are saved, then sorted by Claude; a correction becomes a community note
//   (unverified, with Verify/Reject for moderators), exactly like one sent through "Correct this";
// - emoji reactions on an answer are saved as counts.
// Workers can't hold a Gateway connection, so this polls Discord's REST API every 15 minutes.

import { compareSnowflakes, DiscordHttpError, RateLimitedError, type BotApi, type DiscordMessage } from "./botApi";
import type { ReplyVerdict } from "./classify";
import type { FeedbackStore, TrackedAnswer } from "./feedbackStore";
import { renderCorrectionPosted } from "./render";
import { noteEmbeddingText, type Search } from "./retrieve";
import type { SourceRef, Store } from "./store";

/** Answers older than this are no longer watched. */
export const WATCH_DAYS = 7;
const MAX_WATCHED = 200;
const REACTION_CHECKS_PER_RUN = 15;
const REPLIES_SORTED_PER_RUN = 5;
const MAX_REPLY_CHARS = 2000;
/** A correction shorter than this is not a ruling (same minimum as the Correct this form). */
const MIN_CORRECTION_CHARS = 10;
/** Discord message type REPLY. */
const REPLY_TYPE = 19;

export interface FeedbackDeps {
  store: Store;
  feedback: FeedbackStore;
  api: BotApi;
  search: Search;
  classify(question: string, answer: string, reply: string): Promise<ReplyVerdict>;
  now(): string;
  nowMs(): number;
  guildId?: string;
  /**
   * Calls to Discord and Claude this run may still make. The Workers Free plan allows 50 outbound
   * requests per invocation, so the job stops early and carries on next run.
   */
  budget: { left: number };
}

export interface FeedbackSummary {
  replies: number;
  reactionsChecked: number;
  sorted: number;
  corrections: number;
  stoppedEarly?: "rate_limited" | "budget";
}

class OutOfBudget extends Error {}

function spend(d: FeedbackDeps, n = 1): void {
  if (d.budget.left < n) throw new OutOfBudget();
  d.budget.left -= n;
}

function log(event: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ event, ...data }));
}

export async function collectFeedback(d: FeedbackDeps): Promise<FeedbackSummary> {
  const summary: FeedbackSummary = { replies: 0, reactionsChecked: 0, sorted: 0, corrections: 0 };
  const since = new Date(d.nowMs() - WATCH_DAYS * 24 * 60 * 60 * 1000).toISOString();
  try {
    await readReplies(d, since, summary);
    await readReactions(d, since, summary);
    await sortReplies(d, summary);
  } catch (err) {
    if (err instanceof RateLimitedError) summary.stoppedEarly = "rate_limited";
    else if (err instanceof OutOfBudget) summary.stoppedEarly = "budget";
    else throw err;
  }
  log("feedback_run", { ...summary });
  return summary;
}

function authorName(m: DiscordMessage): string {
  return m.author.global_name || m.author.username;
}

async function readReplies(d: FeedbackDeps, since: string, summary: FeedbackSummary): Promise<void> {
  const answers = await d.feedback.trackedAnswers(since, d.guildId, MAX_WATCHED);
  const byChannel = new Map<string, TrackedAnswer[]>();
  for (const a of answers) byChannel.set(a.channel_id, [...(byChannel.get(a.channel_id) ?? []), a]);

  for (const [channelId, list] of byChannel) {
    const byMessage = new Map(list.map((a) => [a.message_id, a]));
    // Replies always come after the answer, so never read further back than the oldest watched answer.
    const oldest = list.map((a) => a.message_id).sort(compareSnowflakes)[0]!;
    const saved = await d.feedback.getCursor(channelId);
    let cursor = saved && compareSnowflakes(saved, oldest) > 0 ? saved : oldest;
    try {
      // One page per channel per run keeps the job inside its request budget; a busy channel catches up over runs.
      spend(d);
      const page = await d.api.messagesAfter(channelId, cursor);
      for (const m of page) {
        const answer = m.message_reference?.message_id ? byMessage.get(m.message_reference.message_id) : undefined;
        if (answer && m.type === REPLY_TYPE && !m.author.bot) {
          await d.feedback.addReply({
            messageId: m.id, answerId: answer.id, channelId, authorId: m.author.id, authorName: authorName(m),
            content: (m.content ?? "").slice(0, MAX_REPLY_CHARS), createdAt: d.now(),
          });
          summary.replies++;
        }
        if (compareSnowflakes(m.id, cursor) > 0) cursor = m.id;
      }
      await d.feedback.setCursor(channelId, cursor, d.now());
    } catch (err) {
      // A channel the bot can't read (permissions changed, channel deleted) shouldn't stop the others.
      if (err instanceof DiscordHttpError) log("feedback_channel_failed", { channel: channelId, status: err.status });
      else throw err;
    }
  }
}

function emojiKey(e: { id: string | null; name: string | null }): string | null {
  if (e.id) return `${e.name ?? "custom"}:${e.id}`;
  return e.name;
}

async function readReactions(d: FeedbackDeps, since: string, summary: FeedbackSummary): Promise<void> {
  for (const a of await d.feedback.answersForReactionCheck(since, d.guildId, REACTION_CHECKS_PER_RUN)) {
    let msg: DiscordMessage | null;
    try {
      spend(d);
      msg = await d.api.getMessage(a.channel_id, a.message_id);
    } catch (err) {
      if (!(err instanceof DiscordHttpError)) throw err;
      log("feedback_reactions_failed", { answer: a.id, status: err.status });
      msg = null; // still mark it checked so one unreadable message can't hog every run
    }
    const counts = (msg?.reactions ?? []).flatMap((r) => {
      const emoji = emojiKey(r.emoji);
      return emoji && r.count > 0 ? [{ emoji, count: r.count }] : [];
    });
    await d.feedback.setReactions(a.id, counts, d.now());
    summary.reactionsChecked++;
  }
}

async function sortReplies(d: FeedbackDeps, summary: FeedbackSummary): Promise<void> {
  for (const r of await d.feedback.unsortedReplies(REPLIES_SORTED_PER_RUN)) {
    if (!r.content.trim()) {
      // Discord hides other people's text from bots without the Message Content intent.
      await d.feedback.markReply(r.message_id, "unreadable", d.now());
      continue;
    }
    // Room for the Claude call and, if it is a correction, posting it: never save a note we can't show.
    if (d.budget.left < 2) throw new OutOfBudget();
    spend(d);
    let verdict: ReplyVerdict;
    try {
      verdict = await d.classify(r.question, r.answer, r.content);
    } catch (err) {
      log("reply_sort_failed", { reply: r.message_id, error: String(err) });
      await d.feedback.markReply(r.message_id, "other", d.now());
      continue;
    }
    summary.sorted++;
    if (verdict.kind !== "correction" || verdict.correction.length < MIN_CORRECTION_CHARS) {
      await d.feedback.markReply(r.message_id, verdict.kind === "correction" ? "disagree" : verdict.kind, d.now());
      continue;
    }
    // Marked as sorted before the note is made, so a crash can lose a note but never post one twice.
    await d.feedback.markReply(r.message_id, "correction", d.now());
    const correction = verdict.correction.slice(0, 1500);
    const reference = verdict.reference ? verdict.reference.slice(0, 200) : null;
    const cited = JSON.parse(r.sources || "[]") as SourceRef[];
    const id = await d.store.addCorrection({
      answerId: r.answer_id, question: r.question, correction, reference, authorId: r.author_id, authorName: r.author_name,
      docVersions: Object.fromEntries(cited.map((s) => [s.doc_id, s.doc_version])), createdAt: d.now(), source: "reply",
    });
    await d.feedback.markReply(r.message_id, "correction", d.now(), id);
    summary.corrections++;
    try {
      await d.search.upsertNote(id, await d.search.embed(noteEmbeddingText(r.question, correction)));
    } catch (err) {
      log("note_index_failed", { id, error: String(err) });
    }
    // Show it under the member's reply with Verify/Reject, like a correction made with the button.
    try {
      spend(d);
      await d.api.postMessage(r.channel_id, {
        ...renderCorrectionPosted(id, r.author_name, r.question, correction, reference),
        message_reference: { message_id: r.message_id, fail_if_not_exists: false },
      });
    } catch (err) {
      // The note is saved and used either way; only the Verify/Reject card is missing.
      log("correction_post_failed", { id, error: String(err) });
    }
  }
}
