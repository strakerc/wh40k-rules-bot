// Turns an answer into a Discord message: embed with the ruling, a references list, and feedback buttons.

import { Ids } from "./commands";
import { truncate, type DiscordMessageBody } from "./discord";
import type { Answer } from "./answer";
import type { Context, Note, Source } from "./retrieve";

const EMBED_TOTAL_LIMIT = 6000;
const COLOR = { high: 0x2e8b57, medium: 0xd4a017, low: 0xb22222 } as const;
const CONFIDENCE_LABEL = { high: "High confidence", medium: "Medium confidence", low: "Low confidence: check the rules yourself" };

export function referenceLine(s: Source): string {
  const name = s.heading ? `${s.docTitle}: ${s.heading}` : s.docTitle;
  return `**[${s.key}]** [${truncate(name, 120)}, p. ${s.page}](${s.url})`;
}

export function noteLine(n: Note): string {
  const tag = n.verified ? "verified correction" : "member correction";
  const old = n.outdated ? ", rules updated since" : "";
  return `**[${n.key}]** ${tag} by ${truncate(n.authorName, 40)}${old}`;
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

/**
 * Quotes the question and who asked it above the bot's reply, so others in the channel can review it and weigh in.
 * The asker is shown as a mention; replies are always sent with allowed_mentions empty, so nobody is pinged.
 */
export function withQuestion(body: DiscordMessageBody, userId: string, question: string): DiscordMessageBody {
  // Escape markdown so an unclosed ``` or || in the question can't swallow the bot's text below it.
  const quoted = escapeMarkdown(question.trim()).split("\n").map((line) => `> ${line}`).join("\n");
  // Truncate after quoting: a question of many short lines grows by two characters a line.
  const header = truncate(`**<@${userId}> asked:**\n${quoted}`, QUOTE_LIMIT);
  return { ...body, content: truncate(body.content ? `${header}\n\n${body.content}` : header, CONTENT_LIMIT) };
}

export function renderAnswer(answerId: string, answer: Answer, ctx: Context): DiscordMessageBody {
  const cited = ctx.sources.filter((s) => answer.sourceKeys.includes(s.key));
  const notes = ctx.notes.filter((n) => answer.noteKeys.includes(n.key));
  // The question itself is quoted above the embed (withQuestion), so the title is just a label.
  const title = "Ruling";
  const footer = `${CONFIDENCE_LABEL[answer.confidence]} · Wrong? Press Correct this and the bot will learn.`;
  const embedFields = [
    ...fields("References", cited.map(referenceLine)),
    ...fields("Community corrections used", notes.map(noteLine)),
  ].slice(0, 6);
  // Discord rejects a message whose embed text adds up to more than 6000 characters.
  // Keep at least 1500 for the answer itself, dropping trailing reference fields if needed.
  const size = () => title.length + footer.length + embedFields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  while (embedFields.length > 1 && size() > EMBED_TOTAL_LIMIT - 1500) embedFields.pop();
  const description = truncate(answer.answer, Math.min(4000, EMBED_TOTAL_LIMIT - size() - 1));
  return {
    embeds: [
      {
        title,
        description,
        color: COLOR[answer.confidence],
        fields: embedFields,
        footer: { text: footer },
      },
    ],
    components: buttons(answerId),
  };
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
