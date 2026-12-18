// Turns an answer into a Discord message: embed with the ruling, a references list, and feedback buttons.

import { Ids } from "./commands";
import { truncate, type DiscordMessageBody } from "./discord";
import type { Answer } from "./answer";
import type { Context, Lore, Note, Source } from "./retrieve";
import { shortenLabel } from "./sections";

const EMBED_TOTAL_LIMIT = 6000;
const COLOR = { high: 0x2e8b57, medium: 0xd4a017, low: 0xb22222 } as const;
const CONFIDENCE_LABEL = { high: "High confidence", medium: "Medium confidence", low: "Low confidence: check the rules yourself" };

/** Brackets and parentheses would break the Markdown link a title sits in; other Markdown is escaped. */
function linkText(s: string, max: number): string {
  const plain = truncate(s.replace(/[[\]()]/g, " ").replace(/\s+/g, " ").trim(), max);
  return plain.replace(/[\\`*_~|]/g, "\\$&");
}

/** A heading for a citation; a Core Rules diagram's label is shortened in its section title (see shortenLabel). */
function headingText(s: Source, max: number): string {
  return linkText(s.kind === "core-rules" ? shortenLabel(s.heading!, max) : s.heading!, max);
}

/**
 * "Core Rules, p. 12, 3.2 Lone Operative": document, page, then the section (number and title) when the chunk has one.
 * A community summary is a web page, so it has no page number and always says it is a summary. Wahapedia is a
 * web page too: "Wahapedia: Space Marines - Gladius Task Force, Stratagem: Armour of Contempt".
 */
export function citationLabel(s: Source, docMax = 60, headingMax = 60): string {
  const section = s.heading ? `, ${headingText(s, headingMax)}` : "";
  if (s.kind === "community-reference") {
    const title = /^wahapedia\b/i.test(s.docTitle) ? s.docTitle : `Wahapedia: ${s.docTitle}`;
    return `${linkText(title, docMax)}${section}`;
  }
  if (s.unofficial) {
    const title = /^rapid ingress summary\b/i.test(s.docTitle) ? s.docTitle : `Rapid Ingress summary: ${s.docTitle}`;
    return `${linkText(title, docMax)}${section}`;
  }
  // A Warhammer Community article, or a change whose section the new version dropped: no page to point at.
  if (s.kind === "update-article" || s.kind === "update-log" || !s.page) return `${linkText(s.docTitle, docMax)}${section}`;
  return `${linkText(s.docTitle, docMax)}, p. ${s.page}${section}`;
}

/** Parentheses and spaces would end a Markdown link early; summary links are third-party web addresses. */
export function linkUrl(url: string): string {
  return url.replace(/[()\s]/g, (c) => encodeURIComponent(c).replace("(", "%28").replace(")", "%29"));
}

export function referenceLine(s: Source): string {
  return `[${citationLabel(s, 120, 120)}](${linkUrl(s.url)})`;
}

function noteTag(n: Note): string {
  return `${n.verified ? "verified correction" : "correction"} by ${linkText(n.authorName, 40)}`;
}

/** Lore is background from the fan wiki, so its label always says so. */
function loreTag(l: Lore): string {
  return `lore: ${linkText(l.title, 60)}`;
}

export const LORE_POINTER = "More of the story: `/lore`";

export function loreLine(l: Lore): string {
  return `[Warhammer 40k Fandom wiki: ${linkText(l.title, 100)}](${linkUrl(l.url)})`;
}

export function noteLine(n: Note): string {
  const old = n.outdated ? ", rules updated since" : "";
  const tag = noteTag(n);
  return `${tag[0]!.toUpperCase()}${tag.slice(1)}${old}`;
}

const KEY = String.raw`[SNL]\d+`;
const KEY_LIST = String.raw`${KEY}(?:\s*(?:[,;&]|and|[-–—]|to)\s*${KEY})*`;
/**
 * One run of citations with any spaces before it: "[S1]", "[S1, S3]", "[S1–S3]", "[S1 and N2]" or "[S1][N2]".
 * Only bracketed codes count: a bare "S4" can be a Strength value.
 */
const CITATION_RUN = new RegExp(String.raw`( *)((?:\[\s*${KEY_LIST}\s*\])+)`, "g");

/** Every key cited in an answer's bracketed runs, ranges like [S1–S3] expanded: what readableCitations links. */
export function citationKeys(text: string): string[] {
  return [...new Set([...text.matchAll(CITATION_RUN)].flatMap((m) => keysIn(m[2]!)))];
}

/** The keys in a run, with ranges like S1–S3 expanded. */
function keysIn(run: string): string[] {
  const keys: string[] = [];
  const re = new RegExp(String.raw`(${KEY})(?:\s*(?:[-–—]|to)\s*(${KEY}))?`, "g");
  for (const m of run.matchAll(re)) {
    const [from, to] = [m[1]!, m[2]];
    if (to && from[0] === to[0] && Number(to.slice(1)) >= Number(from.slice(1)) && Number(to.slice(1)) - Number(from.slice(1)) < 20) {
      for (let i = Number(from.slice(1)); i <= Number(to.slice(1)); i++) keys.push(`${from[0]}${i}`);
    } else {
      keys.push(from, ...(to ? [to] : []));
    }
  }
  return [...new Set(keys)];
}

/**
 * Splits an answer into plain text and readable citations. Claude cites sources as [S1] and notes as [N1]; members
 * shouldn't have to decode those, so each run becomes "(Core Rules, p. 12, 3.2 Lone Operative)", linked to the PDF
 * at that page (a Rapid Ingress summary links to its web page instead), or "(correction by Al)". Keys that don't match anything given to Claude are dropped.
 *
 * With numbers (an answer too long to write every citation out), sources become "[1, 3]", the numbers of their lines
 * in the references below the answer. Notes and lore stay written out: notes are short, and lore must always say it
 * is lore, not rules.
 */
function citationPieces(text: string, ctx: Context, numbers?: Map<string, number>): { text: string; atomic: boolean }[] {
  const sources = new Map(ctx.sources.map((s) => [s.key, s]));
  const notes = new Map(ctx.notes.map((n) => [n.key, n]));
  const lore = new Map((ctx.lore ?? []).map((l) => [l.key, l]));
  const pieces: { text: string; atomic: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(CITATION_RUN)) {
    pieces.push({ text: text.slice(last, m.index), atomic: false });
    last = m.index + m[0].length;
    const keys = keysIn(m[2]!);
    let labels: string[];
    const written = (key: string): string[] => {
      const n = notes.get(key);
      if (n) return [noteTag(n)];
      const l = lore.get(key);
      return l ? [`[${loreTag(l)}](${linkUrl(l.url)})`] : [];
    };
    if (numbers) {
      const nums = [...new Set(keys.map((k) => numbers.get(k)).filter((n): n is number => n !== undefined))].sort((a, b) => a - b);
      const tags = [...new Set(keys.filter((k) => !sources.has(k)).flatMap(written))];
      // A space between "]" and "(" so Discord can't read the pair as a link.
      labels = [...(nums.length ? [`[${nums.join(", ")}]`] : []), ...(tags.length ? [`(${tags.join("; ")})`] : [])];
      if (labels.length) pieces.push({ text: `${m[1] ? " " : ""}${labels.join(" ")}`, atomic: true });
      continue;
    }
    labels = keys.flatMap((key) => {
      const s = sources.get(key);
      return s ? [`[${citationLabel(s)}](${linkUrl(s.url)})`] : written(key);
    });
    // Nothing readable: drop the run with the spaces before it, so no stray space is left before punctuation.
    if (labels.length) pieces.push({ text: `${m[1] ? " " : ""}(${[...new Set(labels)].join("; ")})`, atomic: true });
  }
  pieces.push({ text: text.slice(last), atomic: false });
  return pieces;
}

export function readableCitations(text: string, ctx: Context, numbers?: Map<string, number>): string {
  return citationPieces(text, ctx, numbers).map((p) => p.text).join("");
}

/**
 * readableCitations, cut to fit max characters without breaking a citation link in half:
 * a citation that doesn't fit is left out whole.
 */
export function readableCitationsWithin(text: string, ctx: Context, max: number, numbers?: Map<string, number>): string {
  const full = readableCitations(text, ctx, numbers);
  if (full.length <= max) return full;
  let out = "";
  for (const p of citationPieces(text, ctx, numbers)) {
    if (out.length + p.text.length <= max - 1) { out += p.text; continue; }
    if (!p.atomic) out += p.text.slice(0, max - 1 - out.length);
    break;
  }
  return out.trimEnd() + "…";
}

/** Discord limit: 1024 chars per field value. Splits lines across fields if needed. */
function fields(name: string, lines: string[]): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  let current = "";
  for (const line of lines) {
    if (current && current.length + 1 + line.length > 1024) {
      out.push({ name: out.length ? `${name} (cont.)` : name, value: current });
      current = "";
    }
    current = current ? `${current}\n${line}` : truncate(line, 1024);
  }
  if (current) out.push({ name: out.length ? `${name} (cont.)` : name, value: current });
  return out;
}

export function buttons(answerId: string) {
  return [
    {
      type: 1,
      components: [
        { type: 2, style: 2, emoji: { name: "👍" }, custom_id: Ids.voteUp(answerId) },
        { type: 2, style: 2, emoji: { name: "👎" }, custom_id: Ids.voteDown(answerId) },
        { type: 2, style: 1, label: "Correct this", emoji: { name: "✏️" }, custom_id: Ids.correct(answerId) },
        { type: 2, style: 2, label: "Ask a follow-up", emoji: { name: "💬" }, custom_id: Ids.followUp(answerId) },
      ],
    },
  ];
}

/** Discord's limit on a message's content. The quoted question gets most of it; the bot's own text the rest. */
const CONTENT_LIMIT = 2000;
const QUOTE_LIMIT = 1600;

export function escapeMarkdown(s: string): string {
  return s.replace(/[\\`*_~|>#[\]()]/g, "\\$&");
}

/** The earlier answer a follow-up question builds on: a link to its message, when it can be made. */
export interface FollowUpLink {
  url?: string;
}

/** Link to a message in a server channel. Ids are Discord snowflakes; anything else gives no link. */
export function messageUrl(guildId?: string | null, channelId?: string | null, messageId?: string | null): string | undefined {
  const ids = [guildId, channelId, messageId];
  if (!ids.every((x): x is string => typeof x === "string" && /^\d{5,25}$/.test(x))) return undefined;
  return `https://discord.com/channels/${ids.join("/")}`;
}

/**
 * Quotes the question and who asked it above the bot's reply, so others in the channel can review it and weigh in.
 * The asker is shown as a mention; replies are always sent with allowed_mentions empty, so nobody is pinged.
 */
export function withQuestion(body: DiscordMessageBody, userId: string, question: string, followUpTo?: FollowUpLink): DiscordMessageBody {
  // Escape markdown so an unclosed ``` or || in the question can't swallow the bot's text below it.
  const quoted = escapeMarkdown(question.trim()).split("\n").map((line) => `> ${line}`).join("\n");
  const asked = !followUpTo
    ? "asked"
    : followUpTo.url
      ? `asked a follow-up to [this answer](${followUpTo.url})`
      : "asked a follow-up";
  // Truncate after quoting: a question of many short lines grows by two characters a line.
  const header = truncate(`**<@${userId}> ${asked}:**\n${quoted}`, QUOTE_LIMIT);
  return { ...body, content: truncate(body.content ? `${header}\n\n${body.content}` : header, CONTENT_LIMIT) };
}

/** "Read PB as Plaguebearers · ", so members can see (and fix with /glossary add) how their shorthand was read. */
export function readAs(ctx: Context): string {
  if (!ctx.terms?.length) return "";
  // Rules readings first: they are the ones worth checking, and lore slang's long meanings would crowd them out.
  const lore = (t: (typeof ctx.terms)[number]) => t.meanings.every((m) => m.kind === "lore");
  const terms = [...ctx.terms.filter((t) => !lore(t)), ...ctx.terms.filter(lore)];
  const parts = terms.map((t) => `${t.text} = ${t.meanings.map((m) => m.meaning).join(" or ")}`);
  return `${truncate(`Read ${parts.join(", ")}`, 300)} · `;
}

/** Discord allows 4096 characters in an embed's description; a little is kept spare. */
const DESCRIPTION_LIMIT = 4000;
/** When nothing else fits, the answer keeps at least this much and trailing reference fields are dropped. */
const MIN_ANSWER = 1500;
/** Discord allows 25 fields in an embed. */
const MAX_FIELDS = 25;

/**
 * The reference lines for an answer, each distinct line once (the update log's rows for one army share a label and a
 * link), and the number of the line each source points at.
 */
function referenceLines(cited: Source[], numbered: boolean, labelMax: number) {
  const numbers = new Map<string, number>();
  const refs: string[] = [];
  const seen = new Map<string, number>();
  for (const s of cited) {
    const line = `[${citationLabel(s, labelMax, labelMax)}](${linkUrl(s.url)})`;
    let n = seen.get(line);
    if (n === undefined) {
      n = seen.size + 1;
      seen.set(line, n);
      refs.push(numbered ? `**[${n}]** ${line}` : line);
    }
    numbers.set(s.key, n);
  }
  return { numbers, refs };
}

export function renderAnswer(answerId: string, answer: Answer, ctx: Context): DiscordMessageBody {
  const cited = ctx.sources.filter((s) => answer.sourceKeys.includes(s.key));
  const notes = ctx.notes.filter((n) => answer.noteKeys.includes(n.key));
  const lore = (ctx.lore ?? []).filter((l) => answer.loreKeys?.includes(l.key));
  // The question itself is quoted above the embed (withQuestion), so the title is just a label.
  const title = "Ruling";
  const footer = `${readAs(ctx)}${CONFIDENCE_LABEL[answer.confidence]} · Wrong? Press Correct this and the bot will learn. More to ask? Press Ask a follow-up.`;

  // Discord rejects a message whose embed text adds up to more than 6000 characters. The answer matters most, so it
  // is sent whole whenever it can be: first with every citation written out; if that is too long, with numbered
  // citations ("[3]") pointing at numbered references, their labels shortened as needed.
  const layout = (numbered: boolean, labelMax: number) => {
    const { numbers, refs } = referenceLines(cited, numbered, labelMax);
    const embedFields = [
      ...fields("References", refs),
      ...fields("Community corrections used", notes.map(noteLine)),
      // Story questions have their own command, so a /rules answer that used lore points there.
      ...fields("Background lore (not rules)", lore.length ? [...lore.map(loreLine), LORE_POINTER] : []),
    ].slice(0, MAX_FIELDS);
    return { numbers: numbered ? numbers : undefined, embedFields };
  };
  const size = (embedFields: { name: string; value: string }[]) =>
    title.length + footer.length + embedFields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  const embed = (description: string, embedFields: { name: string; value: string }[]): DiscordMessageBody => ({
    embeds: [{ title, description, color: COLOR[answer.confidence], fields: embedFields, footer: { text: footer } }],
    components: buttons(answerId),
  });

  for (const [numbered, labelMax] of [[false, 120], [true, 120], [true, 60], [true, 40]] as const) {
    const { numbers, embedFields } = layout(numbered, labelMax);
    const description = readableCitations(answer.answer, ctx, numbers);
    if (description.length <= DESCRIPTION_LIMIT && size(embedFields) + description.length <= EMBED_TOTAL_LIMIT) {
      return embed(description, embedFields);
    }
  }
  // Too long even so. Numbered citations only make sense with every reference shown, so keep them all and clip the
  // answer, if that still leaves the answer enough room.
  const numbered = layout(true, 40);
  const room = Math.min(DESCRIPTION_LIMIT, EMBED_TOTAL_LIMIT - size(numbered.embedFields) - 1);
  if (room >= MIN_ANSWER) return embed(readableCitationsWithin(answer.answer, ctx, room, numbered.numbers), numbered.embedFields);
  // Otherwise write citations out (each carries its own link), drop trailing reference fields (keeping the first) to
  // leave the answer room, then clip it.
  const { embedFields } = layout(false, 120);
  while (embedFields.length > 1 && size(embedFields) > EMBED_TOTAL_LIMIT - MIN_ANSWER) embedFields.pop();
  return embed(readableCitationsWithin(answer.answer, ctx, Math.min(DESCRIPTION_LIMIT, EMBED_TOTAL_LIMIT - size(embedFields) - 1)), embedFields);
}

export function renderNothingIndexed(): DiscordMessageBody {
  return {
    content:
      "I couldn't find any rules text for that yet. The rules index may still be building; try again later, or check the official downloads: https://www.warhammer-community.com/en-gb/downloads/warhammer-40000/",
  };
}

export function renderError(message: string): DiscordMessageBody {
  return { content: `Sorry, something went wrong answering that: ${truncate(message, 300)}` };
}

export function renderCorrectionPosted(
  correctionId: number,
  authorName: string,
  question: string,
  correction: string,
  reference: string | null,
): DiscordMessageBody {
  return {
    embeds: [
      {
        title: "📝 Rules correction",
        description: truncate(correction, 3000),
        color: 0x5865f2,
        fields: [
          { name: "About", value: truncate(question, 1024) },
          ...(reference ? [{ name: "Reference", value: truncate(reference, 1024) }] : []),
        ],
        footer: { text: `From ${authorName} · Used in future answers. Moderators can verify or reject it.` },
      },
    ],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: "Verify", custom_id: Ids.verify(correctionId) },
          { type: 2, style: 4, label: "Reject", custom_id: Ids.reject(correctionId) },
        ],
      },
    ],
  };
}

export function renderTermAdded(termId: number, authorName: string, term: string, meaning: string, army: string | null): DiscordMessageBody {
  return {
    embeds: [
      {
        title: "📖 New shorthand",
        description: truncate(`**${escapeMarkdown(term)}** = ${escapeMarkdown(meaning)}${army ? ` (${escapeMarkdown(army)})` : ""}`, 500),
        color: 0x5865f2,
        footer: { text: truncate(`From ${authorName} · Used to read questions once a moderator verifies it.`, 300) },
      },
    ],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: "Verify", custom_id: Ids.verifyTerm(termId) },
          { type: 2, style: 4, label: "Reject", custom_id: Ids.rejectTerm(termId) },
        ],
      },
    ],
  };
}

/** Shown under a joke, troll or opinion sent as a correction: the bot laughs along, but none of it reaches its rules. */
export function renderJokeRejected(quip: string): DiscordMessageBody {
  const line = quip.trim() ? `${escapeMarkdown(truncate(quip.trim().replace(/\s+/g, " "), 300))}\n` : "";
  return {
    content: `${line}-# 🃏 Filed under comedy, not rules: this changes no ruling. A serious correction says what the rules say and names the rule or document.`,
  };
}

/** Shown when a Correct this form held no ruling to learn (a question, thanks, "this is wrong"). Nothing was saved to the notes. */
export function renderNotACorrection(kind: "disagree" | "agree" | "question" | "refused" | "other"): DiscordMessageBody {
  if (kind === "refused") {
    return { content: "-# 📝 I couldn't check that correction, so it won't change future answers. Try wording it as what the rules say, and name the rule or document." };
  }
  const why = {
    disagree: "says the answer is wrong but not what the right ruling is",
    agree: "agrees with the answer",
    question: "reads like a new question (ask it with /rules)",
    other: "isn't about the ruling",
  }[kind];
  return {
    content: `-# 📝 That correction ${why}, so it won't change future answers. To correct a ruling, press Correct this again, say what the rules say and name the rule or document.`,
  };
}
