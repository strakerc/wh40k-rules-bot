// Interaction routing. Kept free of bindings so it can be tested with fakes.

import { CORRECT_MESSAGE_COMMAND, Ids, parseId, RULES_COMMAND } from "./commands";
import {
  canModerate,
  displayName,
  ephemeral,
  InteractionType,
  invoker,
  json,
  MessageFlags,
  modalValue,
  NO_MENTIONS,
  option,
  ResponseType,
  truncate,
  type DiscordMessageBody,
  type Interaction,
} from "./discord";
import type { Answer, FollowUp } from "./answer";
import { RefusedError, storedAnswerText } from "./answer";
import { withoutCitations } from "./followups";
import { askWithSecondLook, SECOND_LOOK_BEFORE_MS } from "./secondLook";
import { noteEmbeddingText, retrieve, type Context, type Search } from "./retrieve";
import type { ReplyVerdict } from "./classify";
import {
  renderAnswer,
  renderCorrectionPosted,
  renderError,
  renderJokeRejected,
  renderNotACorrection,
  renderNothingIndexed,
  messageUrl,
  withQuestion,
} from "./render";
import type { MemberStore } from "./members";
import { Glossary } from "./glossary";
import { glossaryInteraction, isGlossaryInteraction } from "./glossaryCommand";
import { toEntry, type GlossaryStore } from "./glossaryStore";
import { isLoreInteraction, loreInteraction } from "./loreCommand";
import { isMatchupInteraction, matchupCommand, type MatchupJob } from "./matchup";
import { isRosterInteraction, rosterInteraction } from "./roster";
import { docVersionsOf, type AnswerRow, type SourceRef, type Store } from "./store";

/** Everything the queue consumer needs to answer a /rules call. The token is valid for 15 minutes. */
export interface AnswerJob {
  interactionId: string;
  applicationId: string;
  token: string;
  guildId?: string;
  channelId?: string;
  userId: string;
  question: string;
  isPrivate: boolean;
  /** ms since epoch when the job was queued; used to give up once the interaction token has expired. */
  enqueuedAt: number;
  /** For a follow-up question (the Ask a follow-up button): the answer it follows on from. */
  followUpTo?: string;
}

/**
 * A correction sent with the Correct this form, screened by Claude in the queue consumer before it counts: only a
 * serious rules claim becomes a note; jokes, trolling and opinions get a laugh and are saved as rejected.
 */
export interface CorrectionJob {
  kind: "correction";
  interactionId: string;
  applicationId: string;
  token: string;
  answerId: string;
  correction: string;
  reference: string | null;
  authorId: string;
  authorName: string;
  enqueuedAt: number;
  /** Where the form was sent, so a follow-up question sent with it can link the answer it follows. */
  guildId?: string;
  channelId?: string;
}

export function isCorrectionJob(job: unknown): job is CorrectionJob {
  return typeof job === "object" && job !== null && (job as { kind?: unknown }).kind === "correction";
}

/** Discord interaction tokens last 15 minutes. Past this, a reply can't be posted, so don't spend a Claude call. */
const TOKEN_LIFETIME_MS = 14 * 60 * 1000;

export interface Deps {
  store: Store;
  search: Search;
  ask(question: string, ctx: Context, followUp?: FollowUp): Promise<Answer>;
  editOriginal(applicationId: string, token: string, body: DiscordMessageBody): Promise<{ id: string }>;
  /** Answering can take longer than waitUntil allows, so it goes through a queue. /matchup questions and corrections too. */
  enqueueAnswer(job: AnswerJob | MatchupJob | CorrectionJob): Promise<void>;
  /** Sorts a correction: a serious rules claim, or a joke, opinion, question… (see classify.ts). */
  classify(question: string, answer: string, text: string): Promise<ReplyVerdict>;
  /** Run short work after the response is sent (ctx.waitUntil in the Worker). */
  defer(work: Promise<unknown>): void;
  now(): string;
  nowMs(): number;
  judgeRoleId?: string;
  /** When set, the bot only works in this server, so outside moderators can't verify notes. */
  allowedGuildId?: string;
  members: MemberStore;
  /** Shorthand members taught the bot with /glossary add. */
  glossary: GlossaryStore;
  /** Pulls the server's member list into the roster; undefined when DISCORD_BOT_TOKEN isn't set. */
  syncMembers?: () => Promise<number>;
}

export async function handle(i: Interaction, deps: Deps): Promise<Response> {
  if (i.type !== InteractionType.PING && deps.allowedGuildId && i.guild_id !== deps.allowedGuildId) {
    return ephemeral("This bot isn't set up for this server.");
  }
  // Keep the roster's names current. Never blocks or fails the reply.
  const user = i.member?.user;
  // The roster is for the one locked server; without the lock nothing is recorded.
  if (user && i.guild_id && i.guild_id === deps.allowedGuildId) {
    deps.defer(deps.members.seen({ id: user.id, username: user.username, globalName: user.global_name, nick: i.member?.nick }, deps.now())
      .catch((err) => console.error(JSON.stringify({ event: "member_seen_failed", error: String(err) }))));
  }
  if (isRosterInteraction(i)) {
    if (!deps.allowedGuildId) return ephemeral("The roster needs ALLOWED_GUILD_ID set to this server.");
    return rosterInteraction(i, deps);
  }
  if (isGlossaryInteraction(i)) return glossaryInteraction(i, deps);
  if (isLoreInteraction(i)) return loreInteraction(i, deps);
  if (isMatchupInteraction(i)) return matchupCommand(i, (job) => deps.enqueueAnswer(job), deps.nowMs);
  switch (i.type) {
    case InteractionType.PING:
      return json({ type: ResponseType.PONG });
    case InteractionType.APPLICATION_COMMAND:
      if (i.data?.name === RULES_COMMAND) return rulesCommand(i, deps);
      if (i.data?.name === CORRECT_MESSAGE_COMMAND) return correctMessageCommand(i, deps);
      return ephemeral("Unknown command.");
    case InteractionType.MESSAGE_COMPONENT:
      return component(i, deps);
    case InteractionType.MODAL_SUBMIT:
      return modalSubmit(i, deps);
    default:
      return json({ error: "unsupported interaction type" }, 400);
  }
}

// ---- /rules ----

async function rulesCommand(i: Interaction, deps: Deps): Promise<Response> {
  const question = option(i, "question")?.trim();
  if (!question) return ephemeral("Please include a question.");
  const isPrivate = option(i, "private") === "true";
  await deps.enqueueAnswer({
    interactionId: i.id, applicationId: i.application_id, token: i.token, guildId: i.guild_id,
    channelId: i.channel_id, userId: invoker(i).id, question, isPrivate, enqueuedAt: deps.nowMs(),
  });
  return json({
    type: ResponseType.DEFERRED_CHANNEL_MESSAGE,
    data: isPrivate ? { flags: MessageFlags.EPHEMERAL } : {},
  });
}

/** Runs in the queue consumer. Never throws: on any failure it posts an apology instead. */
export async function answerJob(job: AnswerJob, deps: Deps): Promise<void> {
  await answerInto({ ...job, id: job.interactionId }, deps);
}

/** What a question is answered into: the deferred interaction reply, and what it follows on from. */
interface AnswerTarget {
  /** The interaction id, which is also the answer's id. */
  id: string;
  applicationId: string;
  token: string;
  guildId?: string;
  channelId?: string;
  userId: string;
  /** The question as the member wrote it. */
  question: string;
  isPrivate: boolean;
  enqueuedAt: number;
  /** The answer this question follows on from, if it is a follow-up. */
  followUpTo?: string;
  /** A short line shown under the quoted question. */
  notice?: string;
}

/** Longest a follow-up's saved question gets: the member's words, then the question it follows on from. */
const FOLLOW_UP_OWN_LIMIT = 1500;
const FOLLOW_UP_CONTEXT_LIMIT = 500;

/**
 * A follow-up question as saved and searched: the member's words, then the question they follow on from, so it
 * makes sense on its own (to retrieval, to the Correct this form, to the feedback sorter).
 */
export function followUpQuestion(question: string, previousQuestion: string): string {
  const earlier = truncate(previousQuestion.replace(/\s+/g, " ").trim(), FOLLOW_UP_CONTEXT_LIMIT);
  return `${truncate(question.trim(), FOLLOW_UP_OWN_LIMIT)}\n(Follow-up to: ${earlier})`;
}

/**
 * The earlier answer a follow-up may build on. A private answer only ever follows on into a private answer to the
 * member who asked it, so its text never reaches anyone else.
 */
function previousFor(row: AnswerRow | null, t: AnswerTarget): (AnswerRow & { answer: string }) | null {
  if (!row?.answer) return null;
  if (row.is_private && !(t.isPrivate && row.user_id === t.userId)) return null;
  return row as AnswerRow & { answer: string };
}

/**
 * Answers a question into its deferred reply. Never throws: on any failure it posts an apology instead. A job
 * delivered again after its answer was posted is skipped; two deliveries at the very same moment may both answer,
 * the later edit winning (as for /rules).
 */
async function answerInto(t: AnswerTarget, deps: Deps): Promise<void> {
  const { id } = t;
  let body: DiscordMessageBody;
  let answered = false;
  let refused = false;
  let previous: (AnswerRow & { answer: string }) | null = null;
  try {
    if (deps.nowMs() - t.enqueuedAt > TOKEN_LIFETIME_MS) {
      console.error(JSON.stringify({ event: "answer_expired", interaction: id }));
      return;
    }
    // Queues deliver at least once. If this job's answer was already posted, don't redo or overwrite it.
    // (If it was saved but never posted, answer again: the member is still waiting.)
    const existing = await deps.store.getAnswer(id);
    if (existing?.message_id) return;
    // An earlier answer that is gone (or private to someone else) just means the question is answered on its own.
    previous = t.followUpTo ? previousFor(await deps.store.getAnswer(t.followUpTo), t) : null;
    const question = previous ? followUpQuestion(t.question, previous.question) : t.question;
    await deps.store.startAnswer({
      id, guildId: t.guildId, channelId: t.channelId, userId: t.userId, question, isPrivate: t.isPrivate,
      createdAt: deps.now(),
    });
    // Members' shorthand is a nice-to-have: if it can't be loaded, read the question with the built-in terms.
    // Only verified terms: one no moderator has looked at never changes how a question is read.
    const memberTerms = await deps.glossary.activeTerms().catch((err) => {
      console.error(JSON.stringify({ event: "glossary_load_failed", interaction: id, error: String(err) }));
      return [];
    });
    const verified = memberTerms.filter((t) => t.status === "verified").map(toEntry);
    // A follow-up is searched with the question it follows, so "what about tournaments?" finds the right rules.
    let ctx = await retrieve(question, deps.search, deps.store, Glossary.withMemberTerms(verified));
    if (!ctx.sources.length && !ctx.notes.length) {
      body = renderNothingIndexed();
    } else {
      // Its [S#]/[N#] numbered another answer's sources and notes, which mean something else in this one.
      const followUp = previous ? { previousQuestion: previous.question, previousAnswer: withoutCitations(previous.answer) } : undefined;
      const looked = await askWithSecondLook((c) => deps.ask(t.question, c, followUp), ctx, {
        search: deps.search, store: deps.store, hasTime: () => deps.nowMs() - t.enqueuedAt < SECOND_LOOK_BEFORE_MS,
      });
      const answer = looked.answer;
      ctx = looked.ctx;
      const sources: SourceRef[] = ctx.sources
        .filter((s) => answer.sourceKeys.includes(s.key))
        .map((s) => ({ chunk_id: s.chunkId, doc_id: s.docId, doc_version: s.docVersion, page: s.page, ...(s.unofficial ? { unofficial: true as const } : {}) }));
      const noteIds = ctx.notes.filter((n) => answer.noteKeys.includes(n.key)).map((n) => n.id);
      await deps.store.finishAnswer({
        id, answer: storedAnswerText(answer.answer, (ctx.lore ?? []).map((l) => l.key)), sources, noteIds, confidence: answer.confidence, model: answer.model,
      });
      body = renderAnswer(id, answer, ctx);
      answered = true;
    }
  } catch (err) {
    console.error(JSON.stringify({ event: "answer_failed", interaction: id, error: String(err) }));
    refused = err instanceof RefusedError;
    body = refused
      ? { content: "I can't answer that one. Try rephrasing it as a rules question." }
      : renderError("please try again in a minute.");
  }
  let messageId: string;
  try {
    // Quote the question so others can review it, except when Claude refused it: don't repeat that text.
    const withNotice = t.notice && answered ? { ...body, content: [t.notice, body.content].filter(Boolean).join("\n\n") } : body;
    // A private (ephemeral) answer can't be opened by a link, so a follow-up to one just says it is a follow-up.
    const followUpTo = previous
      ? { url: previous.is_private ? undefined : messageUrl(t.guildId, t.channelId, previous.message_id) }
      : undefined;
    const reply = refused ? body : withQuestion(withNotice, t.userId, t.question, followUpTo);
    messageId = (await deps.editOriginal(t.applicationId, t.token, reply)).id;
  } catch (err) {
    console.error(JSON.stringify({ event: "edit_failed", interaction: id, error: String(err) }));
    // Don't leave the member staring at "thinking…": fall back to a plain message.
    // No quoted question here: the question's content may be what Discord rejected.
    await deps.editOriginal(t.applicationId, t.token, renderError("please try again in a minute."))
      .catch((e) => console.error(JSON.stringify({ event: "edit_fallback_failed", interaction: id, error: String(e) })));
    return;
  }
  // Only real answers can be corrected, so only they are linked to their Discord message.
  if (answered) {
    await deps.store.setAnswerMessage(id, messageId)
      .catch((err) => console.error(JSON.stringify({ event: "save_message_id_failed", interaction: id, error: String(err) })));
  }
}

// ---- follow-up questions ----

/** The Ask a follow-up form. The question is answered with the earlier question and answer as context. */
function followUpModal(answerId: string, question: string) {
  return json({
    type: ResponseType.MODAL,
    data: {
      custom_id: Ids.followUpModal(answerId),
      title: "Ask a follow-up",
      components: [{
        type: 1,
        components: [{
          type: 4, custom_id: "question", style: 2, label: "What else do you want to know?", required: true,
          min_length: 3, max_length: FOLLOW_UP_QUESTION_MAX, placeholder: truncate(`Following on from: ${question}`, 100),
        }],
      }],
    },
  });
}

/** Longest follow-up question the form takes. */
const FOLLOW_UP_QUESTION_MAX = 1000;

async function followUpSubmit(i: Interaction, answerId: string, deps: Deps): Promise<Response> {
  const previous = await deps.store.getAnswer(answerId);
  if (!previous?.answer) return ephemeral("That answer is no longer on record. Ask with /rules instead.");
  const user = invoker(i);
  // A private answer is only the asker's to follow on from, and the follow-up stays private too.
  const isPrivate = previous.is_private === 1;
  if (isPrivate && previous.user_id !== user.id) return ephemeral("That answer is private to whoever asked it. Ask with /rules instead.");
  const question = modalValue(i, "question")?.trim().slice(0, FOLLOW_UP_QUESTION_MAX);
  if (!question) return ephemeral("Please include a question.");
  await deps.enqueueAnswer({
    interactionId: i.id, applicationId: i.application_id, token: i.token, guildId: i.guild_id,
    channelId: i.channel_id, userId: user.id, question, isPrivate, enqueuedAt: deps.nowMs(), followUpTo: previous.id,
  });
  return json({
    type: ResponseType.DEFERRED_CHANNEL_MESSAGE,
    data: isPrivate ? { flags: MessageFlags.EPHEMERAL } : {},
  });
}

// ---- corrections ----

function correctionModal(answerId: string, question: string) {
  return json({
    type: ResponseType.MODAL,
    data: {
      custom_id: Ids.correctModal(answerId),
      title: "Correct this answer",
      components: [
        {
          type: 1,
          components: [{
            type: 4, custom_id: "correction", style: 2, label: "What is the right ruling?", required: true,
            min_length: 10, max_length: 1500, placeholder: truncate(`About: ${question}`, 100),
          }],
        },
        {
          type: 1,
          components: [{
            type: 4, custom_id: "reference", style: 1, label: "Where does it say so? (optional)", required: false,
            max_length: 200, placeholder: "e.g. Core Rules p. 23, or the Balance Dataslate",
          }],
        },
      ],
    },
  });
}

async function correctMessageCommand(i: Interaction, deps: Deps): Promise<Response> {
  const targetId = i.data?.target_id;
  const target = targetId ? i.data?.resolved?.messages?.[targetId] : undefined;
  if (!target) return ephemeral("You can only correct this bot's answers.");
  // Looking the message up in our own table is what proves it is one of our answers.
  const answer = (await deps.store.getAnswerByMessage(target.id))
    ?? (target.interaction_metadata ? await deps.store.getAnswer(target.interaction_metadata.id) : null);
  if (!answer?.answer) {
    return ephemeral(target.author.id === i.application_id
      ? "That message isn't an answer I can attach a correction to."
      : "You can only correct this bot's answers.");
  }
  return correctionModal(answer.id, answer.question);
}

async function component(i: Interaction, deps: Deps): Promise<Response> {
  const { kind, arg } = parseId(i.data?.custom_id ?? "");
  const user = invoker(i);
  switch (kind) {
    case "up":
    case "down": {
      if (!(await deps.store.getAnswer(arg))) return ephemeral("That answer is no longer on record.");
      await deps.store.vote(arg, user.id, kind === "up" ? 1 : -1, deps.now());
      return ephemeral(kind === "up" ? "Thanks for the feedback." : "Thanks. If you know the right ruling, press Correct this so I learn it.");
    }
    case "fix": {
      const answer = await deps.store.getAnswer(arg);
      if (!answer?.answer) return ephemeral("That answer is no longer on record.");
      return correctionModal(answer.id, answer.question);
    }
    case "more": {
      const answer = await deps.store.getAnswer(arg);
      if (!answer?.answer) return ephemeral("That answer is no longer on record. Ask with /rules instead.");
      return followUpModal(answer.id, answer.question);
    }
    case "ok":
    case "no": {
      if (!canModerate(i, deps.judgeRoleId)) return ephemeral("Only moderators can verify or reject corrections.");
      const id = Number(arg);
      const c = Number.isInteger(id) ? await deps.store.getCorrection(id) : null;
      if (!c) return ephemeral("That correction is no longer on record.");
      // Its author was wiped from the roster (at their request): it stays rejected (checked again in the write itself).
      const withdrawn = () => json({
        type: ResponseType.UPDATE_MESSAGE,
        data: { components: [{ type: 1, components: [{ type: 2, style: 2, label: "Withdrawn: its author was wiped", custom_id: "done", disabled: true }] }], allowed_mentions: NO_MENTIONS },
      });
      if (c.status === "rejected" && c.reviewed_by === "forgotten") return withdrawn();
      // Another moderator has to vouch for it: nobody verifies their own correction.
      if (kind === "ok" && c.author_id === user.id) return ephemeral("You can't verify your own correction. Ask another moderator to check it.");
      const status = kind === "ok" ? "verified" : "rejected";
      if (!(await deps.store.reviewCorrection(id, status, user.id, deps.now()))) return withdrawn();
      if (status === "rejected") {
        deps.defer(deps.search.deleteNote(id)
          .catch((err) => console.error(JSON.stringify({ event: "note_delete_failed", id, error: String(err) }))));
      }
      const label = status === "verified" ? `✅ Verified by ${displayName(i)}` : `❌ Rejected by ${displayName(i)}`;
      // Replace the buttons with the outcome so it can't be reviewed twice by accident.
      return json({
        type: ResponseType.UPDATE_MESSAGE,
        data: { components: [{ type: 1, components: [{ type: 2, style: 2, label: truncate(label, 80), custom_id: "done", disabled: true }] }], allowed_mentions: NO_MENTIONS },
      });
    }
    default:
      return ephemeral("That button has expired.");
  }
}

async function modalSubmit(i: Interaction, deps: Deps): Promise<Response> {
  const { kind, arg } = parseId(i.data?.custom_id ?? "");
  if (kind === "morem") return followUpSubmit(i, arg, deps);
  if (kind !== "fixm") return ephemeral("That form has expired.");
  const answer = await deps.store.getAnswer(arg);
  if (!answer?.answer) return ephemeral("That answer is no longer on record.");
  const correction = modalValue(i, "correction")?.trim();
  const reference = modalValue(i, "reference")?.trim() || null;
  if (!correction) return ephemeral("The correction was empty.");

  const user = invoker(i);
  const name = displayName(i);
  // A correction to a private answer stays private: it is kept on record but not posted or indexed,
  // because moderators can't review it and it would leak the private question into other answers.
  if (answer.is_private) {
    await deps.store.addCorrection({
      answerId: answer.id, question: answer.question, correction, reference,
      authorId: user.id, authorName: name, docVersions: citedVersions(answer.sources), createdAt: deps.now(),
    });
    return ephemeral(
      "Thanks, your correction is saved. Because your question was private, it isn't posted and won't change future answers. Ask again without private:true and correct that answer if you'd like the bot to learn it.",
    );
  }
  // Claude checks it's a serious rules claim before it counts; that can take longer than Discord waits.
  await deps.enqueueAnswer({
    kind: "correction", interactionId: i.id, applicationId: i.application_id, token: i.token, answerId: answer.id,
    correction, reference, authorId: user.id, authorName: name, enqueuedAt: deps.nowMs(),
    guildId: i.guild_id, channelId: i.channel_id,
  });
  return json({ type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: {} });
}

function citedVersions(sources: string): Record<string, string> {
  return docVersionsOf(JSON.parse(sources || "[]") as SourceRef[]);
}

/**
 * Runs in the queue consumer. Screens a Correct this form with Claude, then posts the result in place of
 * "thinking…": a serious rules claim becomes a note (saved pending, the review card posted, then made active and
 * indexed so answers find it); anything else is saved as rejected and never used, with a laugh for a joke. Never
 * throws. A job delivered twice, even at once, saves one correction (by its interaction id). Returns "retry" when
 * a serious correction's card couldn't be put up (or made to count): the consumer has the queue deliver it again,
 * and the correction stays pending, unused, until then. (A redelivered joke is posted without its quip, which isn't
 * kept.) The form itself limits a correction to 10–1500 characters.
 */
export async function correctionJob(job: CorrectionJob, deps: Deps): Promise<"done" | "retry"> {
  const id = job.interactionId;
  const log = (event: string, data: Record<string, unknown> = {}) =>
    console.error(JSON.stringify({ event, interaction: id, ...data }));
  const post = (body: DiscordMessageBody) =>
    deps.editOriginal(job.applicationId, job.token, body).then(() => true, (err) => {
      log("correction_post_failed", { error: String(err) });
      return false;
    });
  let cardUp = false;
  try {
    const answer = await deps.store.getAnswer(job.answerId);
    const save = (screen: string | null, heldAs: "screen" | "pending" | "expired", correction = job.correction) => deps.store.addCorrection({
      answerId: job.answerId, question: answer?.question ?? "", correction, reference: job.reference,
      authorId: job.authorId, authorName: job.authorName, docVersions: citedVersions(answer?.sources ?? "[]"),
      createdAt: deps.now(), screen: screen ?? undefined, heldAs, interactionId: id,
    });
    let row = await deps.store.getCorrectionByInteraction(id);
    if (!row && deps.nowMs() - job.enqueuedAt > TOKEN_LIFETIME_MS) {
      // Too late to screen it or tell the member: kept on record, never used.
      if (answer) await save(null, "expired");
      log("correction_expired");
      return "done";
    }
    if (!answer?.answer) {
      await post({ content: "That answer is no longer on record, so the correction wasn't saved." });
      return "done";
    }
    let quip = "";
    let ruling = job.correction;
    if (!row) {
      const text = job.reference ? `${job.correction}\n\nWhere it says so: ${job.reference}` : job.correction;
      let kind: string;
      try {
        const verdict = await deps.classify(answer.question, answer.answer, text);
        kind = verdict.kind;
        quip = verdict.quip ?? "";
        // A member who put the ruling as a pointed question gets it saved as Claude's restatement, which says it
        // outright; otherwise only the member's own words are kept.
        if (kind === "correction" && /\?(?=\s|\)|$)/.test(job.correction) && verdict.correction.length >= 10) {
          // Their own words stay with it, so moderators see what they actually asked.
          ruling = `${verdict.correction.slice(0, 1000)}\n(Put as a question: "${job.correction.slice(0, 450)}")`;
        }
      } catch (err) {
        log("correction_screen_failed", { error: String(err) });
        if (!(err instanceof RefusedError)) {
          await post({ content: "I couldn't check that correction just now, so it wasn't saved. Please try Correct this again in a minute." });
          return "done";
        }
        kind = "refused"; // asking again gets the same refusal: kept on record, never used
      }
      row = await deps.store.getCorrection(await save(kind, kind === "correction" ? "pending" : "screen", ruling));
      if (!row) throw new Error("saved correction not found");
    }
    if (row.reviewed_by === "screen" && row.screen === "question") {
      // A member who used Correct this to ask what comes next ("right, but what about…?") is answered, as if they
      // had pressed Ask a follow-up. The form is kept on record as a question, never used as a note.
      await answerInto({
        id, applicationId: job.applicationId, token: job.token, guildId: job.guildId, channelId: job.channelId,
        userId: job.authorId, question: job.reference ? `${job.correction}\n${job.reference}` : job.correction,
        isPrivate: false, enqueuedAt: job.enqueuedAt, followUpTo: job.answerId, notice: FOLLOW_UP_NOTICE,
      }, deps);
      return "done";
    }
    if (row.reviewed_by === "screen") {
      await post(row.screen === "joke" ? renderJokeRejected(quip) : renderNotACorrection(notCorrectionKind(row.screen ?? "")));
      return "done";
    }
    // Only a correction still waiting for its card gets one: a moderator may have verified or rejected it since.
    if (row.reviewed_by !== "pending") return "done";
    // Moderators see it (and can reject it) before answers can use it or a follow-up is written from it.
    if (!(await post(renderCorrectionPosted(row.id, row.author_name, answer.question, row.correction, row.reference)))) return "retry";
    cardUp = true;
    if (!(await deps.store.activateCorrection(row.id))) {
      // A moderator got to the card first: index it only if they verified it.
      if ((await deps.store.getCorrection(row.id))?.status !== "verified") return "done";
    }
    try {
      await deps.search.upsertNote(row.id, await deps.search.embed(noteEmbeddingText(answer.question, row.correction)));
    } catch (err) {
      log("note_index_failed", { id: row.id, error: String(err) });
    }
    return "done";
  } catch (err) {
    log("correction_failed", { error: String(err), card_up: cardUp });
    // With the card up, leave it there: the next delivery puts it up again and makes the correction count.
    if (cardUp) return "retry";
    await post(renderError("please try Correct this again in a minute."));
    return "done";
  }
}

const FOLLOW_UP_NOTICE = "-# 💬 That reads as a follow-up question, not a correction, so here's an answer. Next time you can press Ask a follow-up.";

function notCorrectionKind(kind: string): "disagree" | "agree" | "question" | "refused" | "other" {
  return kind === "disagree" || kind === "agree" || kind === "question" || kind === "refused" ? kind : "other";
}

