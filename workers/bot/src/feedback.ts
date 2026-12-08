// Scheduled job: reads what members did with the bot's answers outside the buttons.
// - replies to an answer are saved, then sorted by Claude; a serious rules correction becomes a community note
//   (unverified, with Verify/Reject for moderators), exactly like one sent through "Correct this",
//   used in answers only once its review card is posted; a joke, troll or opinion gets a laugh and is never used;
// - emoji reactions on an answer are saved as counts.
// Workers can't hold a Gateway connection, so this polls Discord's REST API every 5 minutes.

import { compareSnowflakes, DiscordHttpError, RateLimitedError, type BotApi, type DiscordMessage } from "./botApi";
import { RefusedError } from "./answer";
import { Ids } from "./commands";
import type { ReplyVerdict } from "./classify";
import { NEVER_AGAIN, type FeedbackStore, type NewReply, type ReplyToSort, type TrackedAnswer } from "./feedbackStore";
import { renderCorrectionPosted, renderJokeRejected } from "./render";
import { noteEmbeddingText, type Search } from "./retrieve";
import type { SourceRef, Store } from "./store";

/** Answers older than this are no longer watched. */
export const WATCH_DAYS = 7;
const MAX_WATCHED = 200;
const REACTION_CHECKS_PER_RUN = 8;
/** Emoji kept per answer (one D1 statement each). */
const MAX_EMOJI = 10;
const REPLIES_SORTED_PER_RUN = 2;
/**
 * About 45 minutes of runs every 5 minutes, so a short Claude or Discord outage doesn't lose a reply. Review cards
 * that can't be posted (the bot lost access to a channel, say) are retried as long: accepted, since they only take
 * room new replies leave (unsortedReplies lists those first), and a 4xx from Discord can also be passing.
 */
const MAX_SORT_ATTEMPTS = 9;
/** How long a channel the bot can't read is skipped. */
const CHANNEL_PAUSE_MS = 6 * 60 * 60 * 1000;
const MAX_REPLY_CHARS = 2000;
/** A correction shorter than this is not a ruling (same minimum as the Correct this form). */
const MIN_CORRECTION_CHARS = 10;
/** Pages of messages after a reply searched for a card that may have been posted already. */
const CARD_SEARCH_PAGES = 3;
/** How often the cron runs. */
const RUN_INTERVAL_MS = 5 * 60 * 1000;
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
   * What this run may still spend. The Workers Free plan allows 50 outbound requests (Discord, Claude) and
   * 50 D1 queries per invocation, so the job stops early and carries on next run instead of failing.
   */
  budget: Budget;
  /** No new step starts after this time (ms), so a slow run ends before the next one can start. */
  deadlineMs?: number;
}

export interface Budget {
  requests: number;
  queries: number;
}

export interface FeedbackSummary {
  replies: number;
  reactionsChecked: number;
  sorted: number;
  corrections: number;
  stoppedEarly?: "rate_limited" | "budget" | "error";
}

class OutOfBudget extends Error {}

function has(d: FeedbackDeps, requests: number, queries: number): boolean {
  return d.budget.requests >= requests && d.budget.queries >= queries;
}

/** Stops the run (it carries on next time) unless the budget holds this much and there is time left. */
function ensure(d: FeedbackDeps, requests: number, queries: number): void {
  if (!has(d, requests, queries) || (d.deadlineMs !== undefined && d.nowMs() > d.deadlineMs)) throw new OutOfBudget();
}

/** Takes from the budget, or stops the run. */
function spend(d: FeedbackDeps, requests: number, queries: number): void {
  ensure(d, requests, queries);
  take(d, requests, queries);
}

/** Takes what an earlier `has` check already set aside, so a step under way is never cut off half done. */
function take(d: FeedbackDeps, requests: number, queries: number): void {
  d.budget.requests -= requests;
  d.budget.queries -= queries;
}

function log(event: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ event, ...data }));
}

/** Kept back while replies are read, so sorting them always gets a turn. */
const SORT_RESERVE: Budget = { requests: REPLIES_SORTED_PER_RUN * 3, queries: 2 + REPLIES_SORTED_PER_RUN * 5 };
/** Kept back while replies are read and sorted, so at least one reaction check gets a turn. */
const REACTIONS_RESERVE: Budget = { requests: 1, queries: 2 + MAX_EMOJI + 2 };

/**
 * Runs one stage with `reserve` held back for the stages after it. A stage that runs out of budget or time,
 * that Discord rate limits, or that fails stops there (it carries on next run), and the later stages still run.
 */
async function stage(d: FeedbackDeps, reserve: Budget, summary: FeedbackSummary, run: () => Promise<void>): Promise<void> {
  d.budget.requests -= reserve.requests;
  d.budget.queries -= reserve.queries;
  try {
    await run();
  } catch (err) {
    if (err instanceof OutOfBudget) summary.stoppedEarly ??= "budget";
    else if (err instanceof RateLimitedError) summary.stoppedEarly = "rate_limited";
    else {
      log("feedback_stage_failed", { error: String(err) });
      summary.stoppedEarly = "error";
    }
  } finally {
    d.budget.requests += reserve.requests;
    d.budget.queries += reserve.queries;
  }
}

export async function collectFeedback(d: FeedbackDeps): Promise<FeedbackSummary> {
  const summary: FeedbackSummary = { replies: 0, reactionsChecked: 0, sorted: 0, corrections: 0 };
  const since = new Date(d.nowMs() - WATCH_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const both: Budget = { requests: SORT_RESERVE.requests + REACTIONS_RESERVE.requests, queries: SORT_RESERVE.queries + REACTIONS_RESERVE.queries };
  await stage(d, both, summary, () => readReplies(d, since, summary));
  await stage(d, REACTIONS_RESERVE, summary, () => sortReplies(d, summary));
  await stage(d, { requests: 0, queries: 0 }, summary, () => readReactions(d, since, summary));
  log("feedback_run", { ...summary });
  return summary;
}

async function readReplies(d: FeedbackDeps, since: string, summary: FeedbackSummary): Promise<void> {
  spend(d, 0, 2);
  const answers = await d.feedback.trackedAnswers(since, d.guildId, MAX_WATCHED);
  const channels = await d.feedback.channelStates();
  const byChannel = new Map<string, TrackedAnswer[]>();
  for (const a of answers) byChannel.set(a.channel_id, [...(byChannel.get(a.channel_id) ?? []), a]);
  // When the budget can't cover every channel, each run starts at a different one, so none is always last.
  const order = [...byChannel.keys()].sort();
  const first = Math.floor(d.nowMs() / RUN_INTERVAL_MS) % Math.max(order.length, 1);

  for (const channelId of [...order.slice(first), ...order.slice(0, first)]) {
    const list = byChannel.get(channelId)!;
    const state = channels.get(channelId);
    if (state?.pausedUntil && state.pausedUntil > d.now()) continue;
    const byMessage = new Map(list.map((a) => [a.message_id, a]));
    // Replies always come after the answer, so never read further back than the oldest watched answer.
    const oldest = list.map((a) => a.message_id).sort(compareSnowflakes)[0]!;
    const start = state && compareSnowflakes(state.cursor, oldest) > 0 ? state.cursor : oldest;
    // One page per channel per run keeps the job inside its budget; a busy channel catches up over runs.
    // Room for the page and at least the cursor write, set aside before the call so a page read is never wasted.
    ensure(d, 1, 2); // a reply and the cursor
    take(d, 1, 0);
    let page: DiscordMessage[];
    try {
      page = await d.api.messagesAfter(channelId, start);
    } catch (err) {
      // A channel the bot can't read (permissions changed, channel deleted) shouldn't stop the others,
      // or cost a request every run: it is skipped for a while.
      if (!(err instanceof DiscordHttpError)) throw err;
      log("feedback_channel_failed", { channel: channelId, status: err.status });
      if (err.status === 403 || err.status === 404) {
        take(d, 0, 1);
        await d.feedback.pauseChannel(channelId, start, new Date(d.nowMs() + CHANNEL_PAUSE_MS).toISOString(), d.now());
      }
      continue;
    }
    // Save the replies and the new position in one batch. If the budget can't take every reply,
    // stop just before the first one left over, so the next run starts there.
    const replies: NewReply[] = [];
    let cursor = start;
    for (const m of page) {
      const answer = m.message_reference?.message_id ? byMessage.get(m.message_reference.message_id) : undefined;
      if (answer && m.type === REPLY_TYPE && !m.author.bot) {
        if (d.budget.queries < replies.length + 2) break; // +1 for the cursor
        replies.push({
          messageId: m.id, answerId: answer.id, channelId, authorId: m.author.id, authorName: m.author.global_name || m.author.username,
          content: (m.content ?? "").slice(0, MAX_REPLY_CHARS), createdAt: d.now(),
        });
      }
      cursor = m.id;
    }
    if (cursor === start && !state?.pausedUntil) continue; // nothing new: no write needed
    take(d, 0, replies.length + 1); // fits: the loop above stopped before it couldn't
    await d.feedback.saveReplies(channelId, replies, cursor, d.now());
    summary.replies += replies.length;
  }
}

function emojiKey(e: { id: string | null; name: string | null }): string | null {
  if (e.id) return `${e.name ?? "custom"}:${e.id}`;
  return e.name;
}

async function readReactions(d: FeedbackDeps, since: string, summary: FeedbackSummary): Promise<void> {
  spend(d, 0, 1);
  for (const a of await d.feedback.answersForReactionCheck(since, d.guildId, d.now(), REACTION_CHECKS_PER_RUN)) {
    ensure(d, 1, MAX_EMOJI + 2); // set aside before the call: whatever it answers is saved
    take(d, 1, 0);
    let msg: DiscordMessage | null;
    try {
      msg = await d.api.getMessage(a.channel_id, a.message_id); // null: the message was deleted
      if (!msg) {
        // Keep the last counts, and stop checking it.
        take(d, 0, 1);
        await d.feedback.markReactionsChecked(a.id, NEVER_AGAIN);
        continue;
      }
    } catch (err) {
      if (!(err instanceof DiscordHttpError)) throw err;
      log("feedback_reactions_failed", { answer: a.id, status: err.status });
      // Keep the counts saved before (this may be a passing error), and move it to the back of the queue.
      take(d, 0, 1);
      await d.feedback.markReactionsChecked(a.id, d.now());
      continue;
    }
    const counts = (msg.reactions ?? [])
      .flatMap((r) => {
        const emoji = emojiKey(r.emoji);
        return emoji && r.count > 0 ? [{ emoji, count: r.count }] : [];
      })
      .sort((x, y) => y.count - x.count)
      .slice(0, MAX_EMOJI);
    take(d, 0, counts.length + 2);
    await d.feedback.setReactions(a.id, counts, d.now());
    summary.reactionsChecked++;
  }
}

function parseSources(json: string): SourceRef[] {
  try {
    const v = JSON.parse(json || "[]") as unknown;
    return Array.isArray(v) ? (v as SourceRef[]) : [];
  } catch {
    return [];
  }
}

async function sortReplies(d: FeedbackDeps, summary: FeedbackSummary): Promise<void> {
  // Discord hides other people's text from bots without the Message Content intent: those are set aside
  // all at once, so they don't take the places of replies Claude can sort.
  spend(d, 0, 2);
  await d.feedback.markEmptyRepliesUnreadable(d.now());
  for (const r of await d.feedback.unsortedReplies(REPLIES_SORTED_PER_RUN, MAX_SORT_ATTEMPTS)) {
    if (r.kind === "correction_unshown") {
      await retryCard(d, r);
      continue;
    }
    if (!r.content.trim()) {
      // Discord hides other people's text from bots without the Message Content intent.
      spend(d, 0, 1);
      await d.feedback.markReply(r.message_id, "unreadable", d.now());
      continue;
    }
    // Room for the whole path of a correction (Claude, name lookup, card; up to five writes),
    // so a note is never left half made.
    if (!has(d, 3, 5)) throw new OutOfBudget();
    spend(d, 1, 1);
    let verdict: ReplyVerdict;
    try {
      verdict = await d.classify(r.question, r.answer, r.content);
    } catch (err) {
      log("reply_sort_failed", { reply: r.message_id, error: String(err) });
      // Claude may just be busy: try again on later runs, but don't retry a refusal or loop forever.
      const attempts = err instanceof RefusedError ? MAX_SORT_ATTEMPTS : await d.feedback.replySortFailed(r.message_id);
      if (attempts >= MAX_SORT_ATTEMPTS) {
        if (!(err instanceof RefusedError)) take(d, 0, 1);
        await d.feedback.markReply(r.message_id, "other", d.now());
      }
      continue;
    }
    summary.sorted++;
    if (verdict.kind === "joke") {
      // A joke, troll or opinion dressed up as a correction: laugh along under it, but it never becomes a note.
      if (!(await d.feedback.markReply(r.message_id, "joke", d.now()))) continue; // its author asked to be forgotten
      take(d, 1, 0); // set aside by the check before Claude
      await laughAlong(d, r, verdict.quip ?? "");
      continue;
    }
    if (verdict.kind !== "correction" || verdict.correction.length < MIN_CORRECTION_CHARS) {
      await d.feedback.markReply(r.message_id, verdict.kind === "correction" ? "disagree" : verdict.kind, d.now());
      continue;
    }
    // Marked as sorted before the note is made, so a crash can lose a note but never make one twice.
    // Gone if the member asked to be forgotten meanwhile: then nothing is made from it.
    if (!(await d.feedback.markReply(r.message_id, "correction", d.now()))) continue;
    take(d, 2, 1); // set aside by the check before Claude
    // Credit the member by their server nickname, like corrections made with the button.
    const name = (await d.api.memberName(r.author_id).catch(() => null)) || r.author_name;
    const correction = verdict.correction.slice(0, 1500);
    const reference = verdict.reference ? verdict.reference.slice(0, 200) : null;
    const cited = parseSources(r.sources);
    const id = await d.store.addCorrection({
      answerId: r.answer_id, question: r.question, correction, reference, authorId: r.author_id, authorName: name,
      docVersions: Object.fromEntries(cited.map((s) => [s.doc_id, s.doc_version])), createdAt: d.now(), source: "reply",
    });
    // Waiting for its card from here, so a run that stops now still shows it later. Checked once more: if the
    // member asked to be forgotten while the note was made, it is rejected and never shown or used.
    take(d, 0, 3); // this write, then the rejection or the card's own writes
    if (!(await d.feedback.markReply(r.message_id, "correction_unshown", d.now(), id))) {
      await d.store.reviewCorrection(id, "rejected", "forgotten", d.now());
      continue;
    }
    summary.corrections++;
    await showCard(d, { reply: r, id, name, correction, reference, retry: false });
  }
}

/**
 * Answers a joke correction under the member's reply. Marked sorted before posting, so a crash can lose the quip but
 * never post it twice; a failed post is only logged (it's a joke, not a ruling). One request.
 */
async function laughAlong(d: FeedbackDeps, r: ReplyToSort, quip: string): Promise<void> {
  try {
    await d.api.postMessage(r.channel_id, {
      ...renderJokeRejected(quip),
      message_reference: { message_id: r.message_id, fail_if_not_exists: false },
    });
  } catch (err) {
    log("joke_reply_failed", { reply: r.message_id, error: String(err) });
    if (err instanceof RateLimitedError) throw err;
  }
}

/**
 * Shows a reply correction under the member's reply with Verify/Reject, like one made with the button,
 * then lets answers use it. A note is only used once moderators can see it (and reject it), so if the card
 * can't be posted the reply is kept as correction_unshown and the card is tried again on later runs.
 * Costs one request and one query (the budget must already hold them).
 */
async function showCard(
  d: FeedbackDeps,
  c: { reply: ReplyToSort; id: number; name: string; correction: string; reference: string | null; retry: boolean },
): Promise<void> {
  const { reply: r, id } = c;
  try {
    await d.api.postMessage(r.channel_id, {
      ...renderCorrectionPosted(id, c.name, r.question, c.correction, c.reference),
      message_reference: { message_id: r.message_id, fail_if_not_exists: false },
    });
  } catch (err) {
    // With no answer or a 5xx the card may be there anyway: the retry looks for it before posting again.
    log("correction_post_failed", { id, error: String(err) });
    // Already correction_unshown; a retry counts the failure. Never shown, so never used in answers.
    if (c.retry) await cardFailed(d, r.message_id, id);
    if (err instanceof RateLimitedError) throw err;
    return;
  }
  await cardShown(d, r, id, c.correction);
}

/**
 * The card is up: lets answers use the note, then marks the reply done. Until both have worked the reply stays
 * correction_unshown, and a later run finds the card and tries again (a failed index counts as an attempt).
 * If the reply is gone, its author asked to be forgotten meanwhile: the note is rejected and taken out of the
 * index again (rejected notes are never used). Up to two queries.
 */
async function cardShown(d: FeedbackDeps, r: ReplyToSort, id: number, correction: string): Promise<void> {
  if (!(await indexNote(d, id, r.question, correction))) {
    await cardFailed(d, r.message_id, id, "index");
    return;
  }
  if (!(await d.feedback.markReply(r.message_id, "correction", d.now(), id))) {
    await d.store.reviewCorrection(id, "rejected", "forgotten", d.now());
    await d.search.deleteNote(id).catch((err) => log("note_delete_failed", { id, error: String(err) }));
  }
}

async function retryCard(d: FeedbackDeps, r: ReplyToSort): Promise<void> {
  if (r.correction_id === null || r.correction === null) return;
  const id = r.correction_id;
  if (r.correction_status === "verified") {
    // A moderator verified it, so its card is there (only a card has the button): use it.
    spend(d, 0, 2);
    await cardShown(d, r, id, r.correction);
    return;
  }
  spend(d, 2, 2); // looking for the card, posting it; the reply's new state (or the failed attempt), a rejection
  // An earlier post that got no answer may have gone through: look under the reply before posting again.
  // The card may be well after the reply in a busy channel, so up to CARD_SEARCH_PAGES pages are read.
  const card = Ids.verify(id);
  let after = r.message_id;
  for (let pageNo = 0; pageNo < CARD_SEARCH_PAGES; pageNo++) {
    if (pageNo > 0) {
      if (!has(d, 2, 2)) return; // no room to look further: try again next run
      take(d, 1, 0);
    }
    let page: DiscordMessage[];
    try {
      page = await d.api.messagesAfter(r.channel_id, after);
    } catch (err) {
      if (!(err instanceof DiscordHttpError)) throw err;
      // Can't tell whether the card is there: look again next run rather than risk posting it twice.
      log("correction_card_check_failed", { id, status: err.status });
      await cardFailed(d, r.message_id, id);
      return;
    }
    if (page.some((m) => m.author.bot && m.components?.some((row) => row.components?.some((b) => b.custom_id === card)))) {
      await cardShown(d, r, id, r.correction);
      return;
    }
    if (page.length < 100) break;
    after = page.at(-1)!.id;
  }
  await showCard(d, {
    reply: r, id, name: r.correction_author || r.author_name, correction: r.correction, reference: r.reference, retry: true,
  });
}

async function cardFailed(d: FeedbackDeps, replyId: string, id: number, why: "card" | "index" = "card"): Promise<void> {
  // Logged when it gives up, so the weekly review can see it.
  if ((await d.feedback.replySortFailed(replyId)) >= MAX_SORT_ATTEMPTS) {
    log(why === "card" ? "correction_card_given_up" : "correction_index_given_up", {
      id, reply: replyId, ...(why === "index" ? { note: "the card is visible but answers can't use the note" } : {}),
    });
  }
}

async function indexNote(d: FeedbackDeps, id: number, question: string, correction: string): Promise<boolean> {
  try {
    await d.search.upsertNote(id, await d.search.embed(noteEmbeddingText(question, correction)));
    return true;
  } catch (err) {
    log("note_index_failed", { id, error: String(err) });
    return false;
  }
}
