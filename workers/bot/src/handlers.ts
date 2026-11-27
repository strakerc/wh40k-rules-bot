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
import type { Answer } from "./answer";
import { RefusedError } from "./answer";
import { noteEmbeddingText, retrieve, type Context, type Search } from "./retrieve";
import { renderAnswer, renderCorrectionPosted, renderError, renderNothingIndexed } from "./render";
import type { SourceRef, Store } from "./store";

export interface Deps {
  store: Store;
  search: Search;
  ask(question: string, ctx: Context): Promise<Answer>;
  editOriginal(applicationId: string, token: string, body: DiscordMessageBody): Promise<{ id: string }>;
  /** Run work after the response is sent (ctx.waitUntil in the Worker). */
  defer(work: Promise<unknown>): void;
  now(): string;
  judgeRoleId?: string;
}

export async function handle(i: Interaction, deps: Deps): Promise<Response> {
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

function rulesCommand(i: Interaction, deps: Deps): Response {
  const question = option(i, "question")?.trim();
  if (!question) return ephemeral("Please include a question.");
  const isPrivate = option(i, "private") === "true";
  deps.defer(answerLater(i, question, deps));
  return json({
    type: ResponseType.DEFERRED_CHANNEL_MESSAGE,
    data: isPrivate ? { flags: MessageFlags.EPHEMERAL } : {},
  });
}

export async function answerLater(i: Interaction, question: string, deps: Deps): Promise<void> {
  const user = invoker(i);
  let body: DiscordMessageBody;
  try {
    await deps.store.startAnswer({
      id: i.id, guildId: i.guild_id, channelId: i.channel_id, userId: user.id, question, createdAt: deps.now(),
    });
    const ctx = await retrieve(question, deps.search, deps.store);
    if (!ctx.sources.length && !ctx.notes.length) {
      body = renderNothingIndexed();
    } else {
      const answer = await deps.ask(question, ctx);
      const sources: SourceRef[] = ctx.sources
        .filter((s) => answer.sourceKeys.includes(s.key))
        .map((s) => ({ chunk_id: s.chunkId, doc_id: s.docId, doc_version: s.docVersion, page: s.page }));
      const noteIds = ctx.notes.filter((n) => answer.noteKeys.includes(n.key)).map((n) => n.id);
      await deps.store.finishAnswer({
        id: i.id, answer: answer.answer, sources, noteIds, confidence: answer.confidence, model: answer.model,
      });
      body = renderAnswer(i.id, question, answer, ctx);
    }
  } catch (err) {
    console.error(JSON.stringify({ event: "answer_failed", interaction: i.id, error: String(err) }));
    body = err instanceof RefusedError
      ? { content: "I can't answer that one. Try rephrasing it as a rules question." }
      : renderError("please try again in a minute.");
  }
  try {
    const msg = await deps.editOriginal(i.application_id, i.token, body);
    await deps.store.setAnswerMessage(i.id, msg.id);
  } catch (err) {
    console.error(JSON.stringify({ event: "edit_failed", interaction: i.id, error: String(err) }));
  }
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
  if (!target || target.author.id !== i.application_id) return ephemeral("You can only correct this bot's answers.");
  const answer = (await deps.store.getAnswerByMessage(target.id))
    ?? (target.interaction_metadata ? await deps.store.getAnswer(target.interaction_metadata.id) : null);
  if (!answer) return ephemeral("I don't have a record of that answer, so I can't attach a correction to it.");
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
      if (!answer) return ephemeral("That answer is no longer on record.");
      return correctionModal(answer.id, answer.question);
    }
    case "ok":
    case "no": {
      if (!canModerate(i, deps.judgeRoleId)) return ephemeral("Only moderators can verify or reject corrections.");
      const id = Number(arg);
      const c = Number.isInteger(id) ? await deps.store.getCorrection(id) : null;
      if (!c) return ephemeral("That correction is no longer on record.");
      const status = kind === "ok" ? "verified" : "rejected";
      await deps.store.reviewCorrection(id, status, user.id, deps.now());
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
  if (kind !== "fixm") return ephemeral("That form has expired.");
  const answer = await deps.store.getAnswer(arg);
  if (!answer) return ephemeral("That answer is no longer on record.");
  const correction = modalValue(i, "correction")?.trim();
  const reference = modalValue(i, "reference")?.trim() || null;
  if (!correction) return ephemeral("The correction was empty.");

  const user = invoker(i);
  const cited = JSON.parse(answer.sources || "[]") as SourceRef[];
  const docVersions = Object.fromEntries(cited.map((s) => [s.doc_id, s.doc_version]));
  const name = displayName(i);
  const id = await deps.store.addCorrection({
    answerId: answer.id, question: answer.question, correction, reference,
    authorId: user.id, authorName: name, docVersions, createdAt: deps.now(),
  });
  // Index it so similar questions find it. If this fails the correction is still saved; log and move on.
  deps.defer(
    deps.search.embed(noteEmbeddingText(answer.question, correction))
      .then((v) => deps.search.upsertNote(id, v))
      .catch((err) => console.error(JSON.stringify({ event: "note_index_failed", id, error: String(err) }))),
  );
  return json({
    type: ResponseType.CHANNEL_MESSAGE,
    data: { ...renderCorrectionPosted(id, name, answer.question, correction, reference), allowed_mentions: NO_MENTIONS },
  });
}

