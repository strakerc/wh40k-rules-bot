// /lore: background story (the Chaos Gods, old army feuds) from the bot's own lore entries, with wiki links.
// No Claude call: the entries are our own summaries, shown as they are. Flavour only, never rules.

import { LORE_COMMAND } from "./commands";
import { ephemeral, invoker, json, MessageFlags, NO_MENTIONS, option, ResponseType, truncate, type Interaction } from "./discord";
import { Glossary } from "./glossary";
import { toEntry, type GlossaryStore } from "./glossaryStore";
import { LORE, loreFor, loreUrl, WIKI, type LoreEntry } from "./lore";
import { linkUrl, withQuestion } from "./render";

export interface LoreDeps {
  glossary: GlossaryStore;
}

export const LORE_FOOTER = "Background from the Warhammer 40k Fandom wiki, in our own words. Story only, never rules: ask rules questions with /rules.";

export function isLoreInteraction(i: Interaction): boolean {
  return i.type === 2 && i.data?.name === LORE_COMMAND;
}

function entryText(e: LoreEntry): string {
  return `**${e.title}**\n${e.text}\n[Warhammer 40k Fandom wiki: ${e.title}](${linkUrl(loreUrl(e))})`;
}

export async function loreInteraction(i: Interaction, deps: LoreDeps): Promise<Response> {
  const question = option(i, "question")?.trim();
  if (!question) return ephemeral("What would you like to know? e.g. `/lore question:Why do Khorne and Slaanesh hate each other?`");
  // Members' verified nicknames for armies help too; the built-in ones answer if they can't be loaded.
  const rows = await deps.glossary.activeTerms().catch((err) => {
    console.error(JSON.stringify({ event: "glossary_load_failed", error: String(err) }));
    return [];
  });
  const glossary = Glossary.withMemberTerms(rows.filter((t) => t.status === "verified").map(toEntry));
  const found = loreFor(question, glossary, { story: true });
  if (!found.length) {
    // Characters are many, so a few of them stand for the rest and the reply stays well inside Discord's limit.
    const topics = LORE.filter((e) => !e.character).map((e) => e.title);
    const people = LORE.filter((e) => e.character).map((e) => e.title);
    const some = people.length ? `, and characters such as ${people.slice(0, 4).join(", ")}` : "";
    const search = `${WIKI}Special:Search?query=${encodeURIComponent(question.slice(0, 200))}`;
    return ephemeral(
      `I only know some of the background so far: ${topics.join(", ")}${some}. Try naming one of those, or search the wiki: <${search}>`,
    );
  }
  const isPrivate = option(i, "private") === "true";
  const body = withQuestion(
    {
      embeds: [{ title: "Background lore (not rules)", description: truncate(found.map(entryText).join("\n\n"), 4000), color: 0x6a0dad, footer: { text: LORE_FOOTER } }],
    },
    invoker(i).id,
    question,
  );
  return json({
    type: ResponseType.CHANNEL_MESSAGE,
    data: { ...body, allowed_mentions: NO_MENTIONS, ...(isPrivate ? { flags: MessageFlags.EPHEMERAL } : {}) },
  });
}
