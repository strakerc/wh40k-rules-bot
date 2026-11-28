// Minimal Discord interactions types and helpers. Only what this bot uses.
// Docs: https://discord.com/developers/docs/interactions/receiving-and-responding

export const InteractionType = {
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
  APPLICATION_COMMAND_AUTOCOMPLETE: 4,
  MODAL_SUBMIT: 5,
} as const;

export const ResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE: 4,
  DEFERRED_CHANNEL_MESSAGE: 5,
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
  MODAL: 9,
} as const;

export const MessageFlags = { EPHEMERAL: 1 << 6 } as const;

/** Manage Messages permission bit. Members with it can verify or reject corrections. */
export const MANAGE_MESSAGES = 1n << 13n;
/** Administrator and Manage Server bits. Members with either can edit the roster. */
export const ADMINISTRATOR = 1n << 3n;
export const MANAGE_GUILD = 1n << 5n;

export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
}

export interface Member {
  user: DiscordUser;
  nick?: string | null;
  roles: string[];
  permissions?: string;
}

export interface CommandOption {
  name: string;
  type: number;
  value?: string | number | boolean;
  /** Set on a subcommand: its own options. */
  options?: CommandOption[];
}

export interface Interaction {
  id: string;
  application_id: string;
  type: number;
  token: string;
  guild_id?: string;
  channel_id?: string;
  member?: Member;
  user?: DiscordUser;
  data?: {
    // application command
    name?: string;
    type?: number;
    options?: CommandOption[];
    target_id?: string;
    resolved?: {
      messages?: Record<string, { id: string; author: DiscordUser; interaction_metadata?: { id: string } }>;
      users?: Record<string, DiscordUser & { bot?: boolean }>;
      members?: Record<string, { nick?: string | null }>;
    };
    // component / modal
    custom_id?: string;
    components?: { type: number; components: { type: number; custom_id: string; value?: string }[] }[];
  };
  message?: { id: string; interaction_metadata?: { id: string } };
}

export function invoker(i: Interaction): DiscordUser {
  const user = i.member?.user ?? i.user;
  if (!user) throw new Error("interaction has no user");
  return user;
}

export function displayName(i: Interaction): string {
  const u = invoker(i);
  return i.member?.nick || u.global_name || u.username;
}

export function canModerate(i: Interaction, judgeRoleId?: string): boolean {
  if (judgeRoleId && i.member?.roles.includes(judgeRoleId)) return true;
  const perms = i.member?.permissions;
  return !!perms && (BigInt(perms) & MANAGE_MESSAGES) === MANAGE_MESSAGES;
}

export function canManageServer(i: Interaction): boolean {
  const perms = i.member?.permissions;
  if (!perms) return false;
  const p = BigInt(perms);
  return (p & ADMINISTRATOR) === ADMINISTRATOR || (p & MANAGE_GUILD) === MANAGE_GUILD;
}

/** The subcommand used, if any, e.g. "add" for `/roster add`. */
export function subcommand(i: Interaction): string | undefined {
  const first = i.data?.options?.[0];
  return first?.type === 1 ? first.name : undefined;
}

/** A command option's value, looking inside the subcommand when there is one. */
export function option(i: Interaction, name: string): string | undefined {
  const top = i.data?.options ?? [];
  const opts = top[0]?.type === 1 ? (top[0].options ?? []) : top;
  const v = opts.find((o) => o.name === name)?.value;
  return v === undefined ? undefined : String(v);
}

export function modalValue(i: Interaction, customId: string): string | undefined {
  for (const row of i.data?.components ?? []) {
    for (const c of row.components) if (c.custom_id === customId) return c.value;
  }
  return undefined;
}

// ---- Signature verification (Ed25519) ----

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new Error("bad hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const MAX_SIGNATURE_AGE_SECONDS = 5 * 60;

export async function verifySignature(
  publicKeyHex: string,
  signatureHex: string | null,
  timestamp: string | null,
  body: string,
  nowSeconds: number = Date.now() / 1000,
): Promise<boolean> {
  if (!signatureHex || !timestamp) return false;
  // Refuse replays of old signed requests.
  const age = Math.abs(nowSeconds - Number(timestamp));
  if (!Number.isFinite(age) || age > MAX_SIGNATURE_AGE_SECONDS) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hexToBytes(publicKeyHex), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      hexToBytes(signatureHex),
      new TextEncoder().encode(timestamp + body),
    );
  } catch {
    return false;
  }
}

// ---- Responses ----

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Never let member-written text ping @everyone, roles or users. */
export const NO_MENTIONS = { parse: [] as string[] };

export function ephemeral(content: string): Response {
  return json({
    type: ResponseType.CHANNEL_MESSAGE,
    data: { content, flags: MessageFlags.EPHEMERAL, allowed_mentions: NO_MENTIONS },
  });
}

export interface DiscordMessageBody {
  content?: string;
  embeds?: unknown[];
  components?: unknown[];
  flags?: number;
  allowed_mentions?: unknown;
}

const API = "https://discord.com/api/v10";

/** Replace the deferred "thinking…" message with the real answer. Uses the interaction token, no bot token needed. */
export async function editOriginal(
  applicationId: string,
  token: string,
  body: DiscordMessageBody,
  fetcher: typeof fetch = fetch,
): Promise<{ id: string }> {
  const res = await fetcher(`${API}/webhooks/${applicationId}/${token}/messages/@original`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ allowed_mentions: NO_MENTIONS, ...body }),
  });
  if (!res.ok) throw new Error(`Discord edit failed: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as { id: string };
}

export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max - 1;
  // Don't cut an emoji (a surrogate pair) in half: a lone surrogate can make Discord reject the message.
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return s.slice(0, end).trimEnd() + "…";
}

// ---- Bot-token calls (need the DISCORD_BOT_TOKEN secret) ----

export interface GuildMember {
  user: DiscordUser & { bot?: boolean };
  nick?: string | null;
}

/** Every member of the server. Needs the Server Members intent turned on for the app. */
export async function listGuildMembers(
  botToken: string, guildId: string, fetcher: typeof fetch = fetch, deadlineMs = Date.now() + 20_000,
): Promise<GuildMember[]> {
  const all: GuildMember[] = [];
  let after = "0";
  // 1000 per page; stop after 20 pages (20k members) so a bad response can't loop forever.
  for (let page = 0; page < 20; page++) {
    const get = () => fetcher(`${API}/guilds/${guildId}/members?limit=1000&after=${after}`, {
      headers: { authorization: `Bot ${botToken}` },
    });
    let res = await get();
    if (res.status === 429) {
      // Rate limited: wait as long as Discord asks (up to 5 s) and try the page once more.
      const wait = Math.min(Number(res.headers.get("retry-after") ?? 1) || 1, 5) * 1000;
      // Workers stop background work about 30 s after replying, so give up rather than never answer.
      if (Date.now() + wait > deadlineMs) throw new Error("Discord is rate limiting the member list; try again in a minute.");
      await new Promise((r) => setTimeout(r, wait));
      res = await get();
    }
    if (res.status === 403) throw new Error("Discord refused the member list: turn on Server Members Intent for the app.");
    if (!res.ok) throw new Error(`Discord member list failed: HTTP ${res.status}`);
    const batch = (await res.json()) as GuildMember[];
    all.push(...batch);
    if (batch.length < 1000) return all;
    after = batch[batch.length - 1]!.user.id;
    if (Date.now() > deadlineMs) throw new Error("Reading the member list took too long; try again in a minute.");
  }
  throw new Error("The server has more than 20,000 members; the member list was not synced.");
}

/** Replaces the app's commands in one server. Same as scripts/register-commands.ts. */
export async function putGuildCommands(
  botToken: string, applicationId: string, guildId: string, commands: unknown[], fetcher: typeof fetch = fetch,
): Promise<void> {
  const res = await fetcher(`${API}/applications/${applicationId}/guilds/${guildId}/commands`, {
    method: "PUT",
    headers: { authorization: `Bot ${botToken}`, "content-type": "application/json" },
    body: JSON.stringify(commands),
  });
  if (!res.ok) throw new Error(`Discord command registration failed: HTTP ${res.status} ${await res.text()}`);
}
