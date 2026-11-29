// /glossary lookup|add, and the Verify/Reject buttons on a member's new term.

import { GLOSSARY_COMMAND, Ids, parseId } from "./commands";
import {
  canModerate,
  displayName,
  ephemeral,
  invoker,
  json,
  NO_MENTIONS,
  option,
  ResponseType,
  subcommand,
  truncate,
  type Interaction,
} from "./discord";
import { checkMemberTerm, factionName, Glossary, meaningKey, resolveFaction, resolveFactionByName, termKey, type GlossaryEntry } from "./glossary";
import { TERMS_PER_DAY, toEntry, type GlossaryStore } from "./glossaryStore";
import { escapeMarkdown, renderTermAdded } from "./render";

export interface GlossaryDeps {
  glossary: GlossaryStore;
  now(): string;
  nowMs(): number;
  judgeRoleId?: string;
  /** Adding and reviewing terms only works in the one locked server, so outside moderators can't verify them. */
  allowedGuildId?: string;
}

export function isGlossaryInteraction(i: Interaction): boolean {
  if (i.type === 2 && i.data?.name === GLOSSARY_COMMAND) return true;
  if (i.type !== 3) return false;
  const kind = parseId(i.data?.custom_id ?? "").kind;
  return kind === "gok" || kind === "gno";
}

export async function glossaryInteraction(i: Interaction, deps: GlossaryDeps): Promise<Response> {
  const sub = i.type === 3 ? "review" : subcommand(i);
  if (sub !== "lookup" && !deps.allowedGuildId) return ephemeral("Teaching the bot shorthand needs ALLOWED_GUILD_ID set to this server.");
  if (i.type === 3) return review(i, deps);
  if (sub === "add") return add(i, deps);
  if (sub === "reject") return rejectCommand(i, deps);
  return lookup(i, deps);
}

function describe(e: GlossaryEntry): string {
  // An army's own shorthand doesn't need its name twice ("Smurfs = Ultramarines").
  const armies = e.kind === "army" ? [] : e.factions.map(factionName).filter(Boolean);
  const where = armies.length === 1 ? ` (${armies[0]})` : armies.length > 1 ? ` (${armies.slice(0, 3).join(", ")}${armies.length > 3 ? "…" : ""})` : "";
  const who = e.source === "member" ? (e.verified ? " · added by a member, verified" : " · added by a member") : "";
  return `**${escapeMarkdown(e.term)}** = ${escapeMarkdown(e.meaning)}${where}${who}`;
}

async function lookup(i: Interaction, deps: GlossaryDeps): Promise<Response> {
  const term = option(i, "term")?.trim() ?? "";
  if (!term) return ephemeral("Which shorthand? e.g. `/glossary lookup term:PB`");
  // Built-in terms still answer if members' terms can't be loaded.
  const rows = await deps.glossary.activeTerms().catch((err) => {
    console.error(JSON.stringify({ event: "glossary_load_failed", error: String(err) }));
    return [];
  });
  const glossary = Glossary.withMemberTerms(rows.map(toEntry));
  // "PB" and "PBs" both mean Plaguebearers: show each meaning once, under the spelling that was typed if it has one.
  const typed = termKey(term);
  const exact = glossary.lookup(term).sort((a, b) => Number(termKey(b.term) === typed) - Number(termKey(a.term) === typed));
  const reverse = exact.length ? [] : glossary.reverseLookup(term);
  const seen = new Set<string>();
  const found = [...exact, ...reverse].filter((e) => {
    const k = `${termKey(e.term).replace(/s$/, "")}|${meaningKey(e.meaning)}|${e.factions.join(",")}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!found.length) {
    // An army's own name isn't shorthand, and can't be added as one.
    const army = resolveFactionByName(term);
    if (army) {
      const parent = army.parent ? factionName(army.parent) : null;
      return ephemeral(`**${escapeMarkdown(army.name)}** is an army I know${parent ? `, played as ${escapeMarkdown(parent)}` : ""}.`);
    }
    return ephemeral(`I don't know "${escapeMarkdown(truncate(term, 40))}" yet. If you do, teach me with \`/glossary add\`.`);
  }
  const lines = found.slice(0, 15).map(describe);
  return ephemeral(truncate(lines.join("\n"), 1900));
}

async function add(i: Interaction, deps: GlossaryDeps): Promise<Response> {
  const term = (option(i, "term") ?? "").trim().replace(/\s+/g, " ");
  const meaning = (option(i, "meaning") ?? "").trim().replace(/\s+/g, " ");
  const problem = checkMemberTerm(term, meaning);
  if (problem) return ephemeral(problem);
  const armyText = option(i, "army")?.trim();
  const faction = armyText ? resolveFaction(armyText) : null;
  if (armyText && !faction) {
    return ephemeral(`I don't know the army "${escapeMarkdown(truncate(armyText, 40))}". Try its full name, like Chaos Daemons or Space Wolves, or leave it out.`);
  }
  const known = Glossary.builtin.lookup(term).find((e) => meaningKey(e.meaning) === meaningKey(meaning));
  if (known) return ephemeral(`I already know that one: ${describe(known)}`);

  const user = invoker(i);
  const since = new Date(deps.nowMs() - 24 * 60 * 60 * 1000).toISOString();
  if ((await deps.glossary.addedSince(user.id, since)) >= TERMS_PER_DAY) {
    return ephemeral(`You've taught me ${TERMS_PER_DAY} terms today. That's plenty; try again tomorrow.`);
  }
  const name = displayName(i);
  const id = await deps.glossary.addTerm({
    term, meaning, faction: faction?.key ?? null, authorId: user.id, authorName: name, createdAt: deps.now(), since, perDay: TERMS_PER_DAY,
  });
  if (id === null) {
    if (await deps.glossary.isForgotten(user.id)) {
      return ephemeral("You asked me to forget you, so I don't keep anything from you. Use `/me` to come back first.");
    }
    // Another add of theirs may have used up the day's limit in the meantime.
    if ((await deps.glossary.addedSince(user.id, since)) >= TERMS_PER_DAY) {
      return ephemeral(`You've taught me ${TERMS_PER_DAY} terms today. That's plenty; try again tomorrow.`);
    }
    return ephemeral("Someone already taught me that (or a moderator turned it down).");
  }
  return json({
    type: ResponseType.CHANNEL_MESSAGE,
    data: { ...renderTermAdded(id, name, term, meaning, faction?.name ?? null), allowed_mentions: NO_MENTIONS },
  });
}

async function rejectCommand(i: Interaction, deps: GlossaryDeps): Promise<Response> {
  if (!canModerate(i, deps.judgeRoleId)) return ephemeral("Only moderators can reject shorthand.");
  const term = option(i, "term")?.trim() ?? "";
  const n = term ? await deps.glossary.rejectTerm(term, invoker(i).id, deps.now()) : 0;
  return ephemeral(n
    ? `Rejected ${n} meaning${n === 1 ? "" : "s"} members gave "${escapeMarkdown(truncate(term, 40))}". The built-in ones (if any) stay; fix those with a PR.`
    : `No member has given "${escapeMarkdown(truncate(term, 40))}" a meaning that is still in use.`);
}

async function review(i: Interaction, deps: GlossaryDeps): Promise<Response> {
  if (!canModerate(i, deps.judgeRoleId)) return ephemeral("Only moderators can verify or reject shorthand.");
  const { kind, arg } = parseId(i.data?.custom_id ?? "");
  const id = Number(arg);
  const t = Number.isInteger(id) ? await deps.glossary.getTerm(id) : null;
  if (!t) {
    // Its author asked to be forgotten, which deletes unreviewed terms: close the card.
    return json({
      type: ResponseType.UPDATE_MESSAGE,
      data: { components: [{ type: 1, components: [{ type: 2, style: 2, label: "Withdrawn by its author", custom_id: "done", disabled: true }] }], allowed_mentions: NO_MENTIONS },
    });
  }
  const status = kind === "gok" ? "verified" : "rejected";
  let label = status === "verified" ? `✅ Verified by ${displayName(i)}` : `❌ Rejected by ${displayName(i)}`;
  if (!(await deps.glossary.reviewTerm(id, status, invoker(i).id, deps.now()))) {
    // Someone else got there first: show what actually stands.
    const now = await deps.glossary.getTerm(id);
    // A Verify refused because that meaning was rejected before closes the term as rejected by this moderator.
    const blocked = kind === "gok" && now?.status === "rejected" && now.reviewed_by === invoker(i).id;
    label = now?.status === "verified" ? "✅ Already verified" : blocked ? "❌ Rejected before (other army or spelling)"
      : now?.status === "rejected" ? "❌ Already rejected" : "Already reviewed";
  }
  // Replace the buttons with the outcome so it can't be reviewed twice by accident.
  return json({
    type: ResponseType.UPDATE_MESSAGE,
    data: { components: [{ type: 1, components: [{ type: 2, style: 2, label: truncate(label, 80), custom_id: "done", disabled: true }] }], allowed_mentions: NO_MENTIONS },
  });
}
