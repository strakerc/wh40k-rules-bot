// /roster (admins) and /me. Every reply is ephemeral: only the person who asked sees it.

import { Ids, ME_COMMAND, parseId, ROSTER_COMMAND } from "./commands";
import {
  canManageServer,
  ephemeral,
  invoker,
  json,
  MessageFlags,
  NO_MENTIONS,
  option,
  ResponseType,
  subcommand,
  truncate,
  type DiscordMessageBody,
  type Interaction,
} from "./discord";
import { LIMITS, normalizeArmies, type MemberProfile, type MemberStore, type Tidbit, type Who, type WriteResult } from "./members";

export interface RosterDeps {
  members: MemberStore;
  /** The roster is one table for one server, so /roster only works when the bot is locked to it. */
  allowedGuildId?: string;
  now(): string;
  /** Pulls the server's member list into the roster; undefined when DISCORD_BOT_TOKEN isn't set. */
  syncMembers?: () => Promise<number>;
  editOriginal(applicationId: string, token: string, body: DiscordMessageBody): Promise<{ id: string }>;
  defer(work: Promise<unknown>): void;
}

const MESSAGE_LIMIT = 2000;

const SOURCE_LABEL: Record<Tidbit["source"], { self: string; admin: string }> = {
  admin: { self: "added by an admin", admin: "added by an admin" },
  self: { self: "added by you", admin: "added by them" },
  learned: { self: "picked up from chat", admin: "picked up from chat" },
};

export const GROUND_RULES =
  "The bot uses this for light-hearted jokes in its announcements. Tidbits come from you, a server admin, or light things you've said in chat (never health, family, money, sexuality, politics or religion). Use `/me remove` to drop a tidbit, or type `none` in `/me name` or `/me armies` to clear those. To be wiped completely, ask a server admin.";

export function isRosterInteraction(i: Interaction): boolean {
  const name = i.data?.name;
  // "forget-me": the old command, until Discord drops it from members' menus.
  if (name === ROSTER_COMMAND || name === ME_COMMAND || name === "forget-me") return true;
  // /roster forget's confirm button, and the old /forget-me's, which may still be on someone's screen.
  const kind = parseId(i.data?.custom_id ?? "").kind;
  return i.type === 3 && (kind === "rforget" || kind === "forget");
}

function invokerWho(i: Interaction): Who {
  const u = invoker(i);
  return { id: u.id, username: u.username, globalName: u.global_name, nick: i.member?.nick };
}

/** The member picked in a command's `member` option. */
function pickedWho(i: Interaction): Who | "bot" | null {
  const id = option(i, "member");
  const u = id ? i.data?.resolved?.users?.[id] : undefined;
  if (!u) return null;
  if (u.bot) return "bot";
  return { id: u.id, username: u.username, globalName: u.global_name, nick: i.data?.resolved?.members?.[u.id]?.nick };
}

/** Names are typed by members, so Markdown in them must not restyle the rest of the message. */
function escapeMd(s: string): string {
  return s.replace(/([\\*_~`|>#\[\]()-])/g, "\\$1");
}

/** Shortens the raw text first, then escapes it, so markup is never cut in half. */
function safe(s: string, max: number): string {
  return escapeMd(truncate(s, max));
}

function nameLine(p: MemberProfile, max = 80): string {
  const real = p.realName ? safe(p.realName, max) : "real name not set";
  const discord = p.displayName ?? p.username;
  return `**${real}**${discord ? ` · Discord: ${safe(discord, max)}` : ""}`;
}

/** The typed armies option: null for "none", which clears them; undefined when nothing usable was typed. */
function typedArmies(i: Interaction): string | null | undefined {
  const text = option(i, "armies")?.trim() ?? "";
  if (/^none$/i.test(text)) return null;
  return normalizeArmies(text) ?? undefined;
}

function armiesLine(p: MemberProfile): string {
  return p.armies ? `Armies: ${safe(p.armies, LIMITS.armies)}` : "Armies: not set";
}

/** Tidbits per page of /me show and /roster show, so every # always fits in one message. */
export const PAGE_SIZE = 20;

export function renderProfile(p: MemberProfile | null, viewer: "self" | "admin", page = 1): string {
  if (!p || p.forgotten || (!p.realName && !p.armies && !p.tidbits.length)) {
    return viewer === "self" ? `I don't know anything about you yet.\n\n${GROUND_RULES}` : "Nothing on record for that member.";
  }
  const pages = Math.max(1, Math.ceil(p.tidbits.length / PAGE_SIZE));
  const n = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const shown = p.tidbits.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE);
  const more = pages > 1 ? `\nPage ${n} of ${pages}. Add \`page:\` to see the others.` : "";
  const footer = more + (viewer === "self" ? `\n\n${GROUND_RULES}` : "");
  const head = `${nameLine(p)}\n${armiesLine(p)}`;
  const line = (t: Tidbit, max: number) => `\`#${t.id}\` ${safe(t.text, max)} (${SOURCE_LABEL[t.source][viewer]})`;
  // Every tidbit on the page and its # must fit, so long ones are shortened rather than later ones cut off.
  const room = MESSAGE_LIMIT - footer.length - head.length - 1;
  let max: number = LIMITS.tidbit;
  let lines = shown.map((t) => line(t, max));
  while (max > 20 && lines.join("\n").length > room) {
    max = Math.floor(max * 0.8);
    lines = shown.map((t) => line(t, max));
  }
  return truncate([head, ...(lines.length ? lines : ["No tidbits yet."])].join("\n"), MESSAGE_LIMIT - footer.length) + footer;
}

const LIST_PAGE = 30;

export function renderList(all: MemberProfile[], page = 1): string {
  if (!all.length) return "The roster is empty. Use `/roster sync` to add everyone in the server.";
  const pages = Math.ceil(all.length / LIST_PAGE);
  const n = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const shown = all.slice((n - 1) * LIST_PAGE, n * LIST_PAGE);
  const footer = pages > 1 ? `\nPage ${n} of ${pages}. Add \`page:\` to see the others.` : "";
  const render = (max: number) =>
    `**Roster (${all.length})**\n` + shown.map((p) => `${nameLine(p, max)}, ${p.tidbits.length} tidbit${p.tidbits.length === 1 ? "" : "s"}`).join("\n");
  // Shorten names until everyone on the page fits, rather than cutting members off the end.
  let max = 30;
  let out = render(max);
  while (max > 6 && out.length + footer.length > MESSAGE_LIMIT) out = render(--max);
  return out + footer;
}

function writeReply(res: WriteResult, done: string, viewer: "self" | "admin" = "admin", what: "real name" | "armies" = "real name"): Response {
  if (res.ok) return ephemeral(done);
  switch (res.reason) {
    case "forgotten": return ephemeral("They were wiped from the roster, so nothing can be added unless they add it themselves with `/me`.");
    case "self-set": return ephemeral(`They set their ${what} themselves, so only they can change ${what === "armies" ? "them" : "it"}.`);
    case "opted-out": return ephemeral(what === "armies"
      ? "They cleared their armies themselves (or were wiped at their request), so only they can set them again."
      : "They cleared their real name themselves (or were wiped at their request), so only they can set it again.");
    case "full": return ephemeral(viewer === "self"
      ? `You've already added ${LIMITS.tidbitsPerMember} tidbits. Remove one first with \`/me remove\`.`
      : `That's already ${LIMITS.tidbitsPerMember} tidbits added this way for them. Remove one first.`);
    case "duplicate": return ephemeral("That tidbit is already on record.");
  }
}

export async function rosterInteraction(i: Interaction, deps: RosterDeps): Promise<Response> {
  const name = i.data?.name;
  if (name === ROSTER_COMMAND) return roster(i, deps);
  if (name === ME_COMMAND) return me(i, deps);
  if (name === "forget-me") return ephemeral(RETIRED);
  if (parseId(i.data?.custom_id ?? "").kind === "rforget") return forgetConfirm(i, deps);
  return retiredForgetButton();
}

/** Why this person can't use /roster here, or null when they can. */
function rosterRefusal(i: Interaction, deps: RosterDeps): string | null {
  // Discord hides the command from non-admins, but a server can override that, so check again.
  if (!canManageServer(i)) return "Only server admins (Manage Server) can edit the roster.";
  // Otherwise an admin of any other server the bot is in could read this server's roster.
  if (!deps.allowedGuildId || i.guild_id !== deps.allowedGuildId) return "The roster needs ALLOWED_GUILD_ID set to this server.";
  return null;
}

async function roster(i: Interaction, deps: RosterDeps): Promise<Response> {
  const refusal = rosterRefusal(i, deps);
  if (refusal) return ephemeral(refusal);
  const sub = subcommand(i);
  const now = deps.now();
  if (sub === "list") return ephemeral(renderList(await deps.members.list(), Number(option(i, "page") ?? 1)));
  if (sub === "sync") return syncCommand(i, deps);

  const who = pickedWho(i);
  if (who === "bot") return ephemeral("Bots don't go on the roster.");
  if (!who) return ephemeral("Pick a server member.");
  switch (sub) {
    case "show":
      return ephemeral(renderProfile(await deps.members.get(who.id), "admin", Number(option(i, "page") ?? 1)));
    case "name": {
      const realName = truncate(option(i, "name")?.trim() ?? "", LIMITS.realName);
      if (!realName) return ephemeral("Give a name.");
      // In /me, "none" clears a name; here it would only save the word.
      if (/^none$/i.test(realName)) return ephemeral("Names can't be cleared from `/roster`. Set the right name instead.");
      return writeReply(await deps.members.setRealName(who, realName, "admin", now), `Saved: ${escapeMd(realName)}.`);
    }
    case "armies": {
      const armies = typedArmies(i);
      if (armies === undefined) return ephemeral('Give at least one army, or "none" to clear them.');
      return writeReply(await deps.members.setArmies(who, armies, "admin", now), armies ? `Saved: ${escapeMd(armies)}.` : "Cleared their armies.", "admin", "armies");
    }
    case "add": {
      const text = truncate(option(i, "tidbit")?.trim() ?? "", LIMITS.tidbit);
      if (!text) return ephemeral("The tidbit was empty.");
      return writeReply(await deps.members.addTidbit(who, text, "admin", invoker(i).id, now), "Tidbit saved.");
    }
    case "remove": {
      const removed = await deps.members.removeTidbit(who.id, Number(option(i, "number")), now);
      return ephemeral(removed ? "Removed." : "No tidbit with that # for them. `/roster show` lists them.");
    }
    case "forget":
      return json({
        type: ResponseType.CHANNEL_MESSAGE,
        data: {
          content: `Wipe <@${who.id}>? Use this when a member asks to be wiped. It clears their real name, armies and every tidbit (even ones they set themselves), drops their replies to the bot's answers and the notes made from them, and stops admins, the sheet and the bot from adding more until they add something themselves with \`/me\`.`,
          flags: MessageFlags.EPHEMERAL,
          allowed_mentions: NO_MENTIONS,
          components: [{ type: 1, components: [{ type: 2, style: 4, label: "Yes, wipe them", custom_id: Ids.rosterForget(who.id) }] }],
        },
      });
    default:
      return ephemeral("Unknown roster command.");
  }
}

function syncCommand(i: Interaction, deps: RosterDeps): Response {
  const sync = deps.syncMembers;
  if (!sync) return ephemeral("The bot can't read the member list: DISCORD_BOT_TOKEN and ALLOWED_GUILD_ID both need to be set.");
  // Reading the member list can outlast Discord's 3-second reply window, so answer "thinking…" first.
  deps.defer(
    sync()
      .then((n) => `Synced ${n} members. Real names in brackets in display names were filled in where none was set.`)
      .catch((err) => {
        console.error(JSON.stringify({ event: "roster_sync_failed", error: String(err) }));
        return String(err).includes("Server Members Intent")
          ? "Discord refused the member list. Turn on Server Members Intent on the app's Bot page, then try again."
          : "The sync failed. Please try again in a minute.";
      })
      .then((content) => deps.editOriginal(i.application_id, i.token, { content }))
      .catch((err) => console.error(JSON.stringify({ event: "roster_sync_reply_failed", error: String(err) }))),
  );
  return json({ type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: MessageFlags.EPHEMERAL } });
}

async function me(i: Interaction, deps: RosterDeps): Promise<Response> {
  const who = invokerWho(i);
  const now = deps.now();
  switch (subcommand(i)) {
    case "name": {
      const realName = truncate(option(i, "name")?.trim() ?? "", LIMITS.realName);
      if (!realName) return ephemeral('Give a name, or "none" to clear it.');
      if (/^none$/i.test(realName)) {
        return writeReply(await deps.members.setRealName(who, null, "self", now),
          "Cleared. Admins and the sheet can't fill it back in; set it again any time with `/me name`.", "self");
      }
      return writeReply(await deps.members.setRealName(who, realName, "self", now), `Got it, ${escapeMd(realName)}.`, "self");
    }
    case "armies": {
      const armies = typedArmies(i);
      if (armies === undefined) return ephemeral('Give at least one army, or "none" to clear them.');
      return writeReply(
        await deps.members.setArmies(who, armies, "self", now),
        armies ? `Saved: ${escapeMd(armies)}. Expect jokes about your dice.` : "Cleared. Admins and the sheet can't fill them back in; set them again any time with `/me armies`.",
        "self", "armies",
      );
    }
    case "add": {
      const text = truncate(option(i, "tidbit")?.trim() ?? "", LIMITS.tidbit);
      if (!text) return ephemeral("The tidbit was empty.");
      return writeReply(await deps.members.addTidbit(who, text, "self", who.id, now), "Saved. The bot may joke about it.", "self");
    }
    case "remove": {
      const removed = await deps.members.removeTidbit(who.id, Number(option(i, "number")), now);
      return ephemeral(removed ? "Removed." : "No tidbit of yours with that #. `/me show` lists them.");
    }
    default:
      return ephemeral(renderProfile(await deps.members.get(who.id), "self", Number(option(i, "page") ?? 1)));
  }
}

async function forgetConfirm(i: Interaction, deps: RosterDeps): Promise<Response> {
  // The button can be pressed later, or by someone else who sees it, so check again.
  const refusal = rosterRefusal(i, deps);
  if (refusal) return ephemeral(refusal);
  const { arg } = parseId(i.data?.custom_id ?? "");
  if (!/^\d{17,20}$/.test(arg)) return ephemeral("That button is broken. Run `/roster forget` again.");
  await deps.members.forget(arg, deps.now());
  console.log(JSON.stringify({ event: "roster_forget", member: arg, by: invoker(i).id }));
  return json({
    type: ResponseType.UPDATE_MESSAGE,
    data: { content: `Done. The bot has forgotten everything about <@${arg}>.`, components: [], allowed_mentions: NO_MENTIONS },
  });
}

/** /forget-me was removed: members change or remove things one at a time with /me instead. */
const RETIRED = "That no longer works. Use `/me` to change or remove things one at a time: `/me remove` for a tidbit, or `none` in `/me name` or `/me armies`. To be wiped completely, ask a server admin.";

function retiredForgetButton(): Response {
  return json({
    type: ResponseType.UPDATE_MESSAGE,
    data: {
      content: RETIRED,
      components: [],
      allowed_mentions: NO_MENTIONS,
    },
  });
}
