// Discord REST calls made with the bot token (not an interaction token): reading the channels the bot
// answers in, and posting outside an interaction. Only what the bot uses.
import { NO_MENTIONS, type DiscordMessageBody } from "./discord";

const API = "https://discord.com/api/v10";
/** A call that hangs mustn't hold up the scheduled run. */
const TIMEOUT_MS = 15 * 1000;

/** Text and announcement channels. */
export const POSTABLE_CHANNEL_TYPES = new Set([0, 5]);

export interface Channel {
  id: string;
  name: string;
  type: number;
  /** For a thread: the channel it is in. */
  parent_id?: string | null;
  nsfw?: boolean;
  last_message_id?: string | null;
  /** type 0 is a role (the guild id is @everyone), 1 a member; allow and deny are permission bit strings. */
  permission_overwrites?: { id: string; type: number; allow: string; deny: string }[];
}

export interface DiscordMessage {
  id: string;
  channel_id: string;
  type: number;
  /** Empty for other people's messages unless the Message Content intent is on. */
  content: string;
  author: { id: string; username: string; global_name?: string | null; bot?: boolean };
  message_reference?: { message_id?: string };
  reactions?: { count: number; emoji: { id: string | null; name: string | null } }[];
  attachments?: unknown[];
  embeds?: unknown[];
  /** Action rows of buttons. */
  components?: { components?: { custom_id?: string }[] }[];
}

/** Discord said to slow down. The run stops and the next one carries on. */
export class RateLimitedError extends Error {}

/** status 0: no answer (timeout or network error), so a post may or may not have gone out. */
export class DiscordHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface BotApi {
  /** null if the message was deleted. */
  getMessage(channelId: string, messageId: string): Promise<DiscordMessage | null>;
  /** Up to 100 messages after `afterId`, oldest first. */
  messagesAfter(channelId: string, afterId: string): Promise<DiscordMessage[]>;
  postMessage(channelId: string, body: DiscordMessageBody & { message_reference?: unknown }): Promise<{ id: string }>;
  listChannels(): Promise<Channel[]>;
  /** The member's server nickname, else display name, else username; null if they left. */
  memberName(userId: string): Promise<string | null>;
}

/** What reading the server's public chat needs, on top of BotApi. */
export interface ChatApi {
  listChannels(): Promise<Channel[]>;
  /** The server's active threads (public, announcement and any private ones the bot was added to). */
  activeThreads(): Promise<Channel[]>;
  /** The @everyone role's server-wide permissions, as a bit string. */
  everyonePermissions(): Promise<string>;
  messagesAfter(channelId: string, afterId: string): Promise<DiscordMessage[]>;
}

export function compareSnowflakes(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function botApi(botToken: string, guildId: string, fetcher: typeof fetch = fetch): BotApi & ChatApi {
  const headers = { authorization: `Bot ${botToken}`, "content-type": "application/json" };
  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await fetcher(`${API}${path}`, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new DiscordHttpError(0, `Discord ${path.split("?")[0]} didn't answer: ${String(err)}`);
    }
    if (res.status === 429) throw new RateLimitedError(`Discord rate limit on ${path.split("?")[0]}`);
    return res;
  }
  async function ok(res: Response, what: string): Promise<Response> {
    if (!res.ok) throw new DiscordHttpError(res.status, `Discord ${what} failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res;
  }
  return {
    async getMessage(channelId, messageId) {
      const res = await call(`/channels/${channelId}/messages/${messageId}`);
      if (res.status === 404) return null;
      return (await (await ok(res, "get message")).json()) as DiscordMessage;
    },
    async messagesAfter(channelId, afterId) {
      const res = await ok(await call(`/channels/${channelId}/messages?after=${afterId}&limit=100`), "list messages");
      const msgs = (await res.json()) as DiscordMessage[];
      return msgs.sort((a, b) => compareSnowflakes(a.id, b.id));
    },
    async postMessage(channelId, body) {
      const res = await ok(
        await call(`/channels/${channelId}/messages`, { method: "POST", body: JSON.stringify({ ...body, allowed_mentions: NO_MENTIONS }) }),
        "post message",
      );
      return (await res.json()) as { id: string };
    },
    async listChannels() {
      return (await (await ok(await call(`/guilds/${guildId}/channels`), "list channels")).json()) as Channel[];
    },
    async activeThreads() {
      const res = await ok(await call(`/guilds/${guildId}/threads/active`), "list threads");
      return ((await res.json()) as { threads?: Channel[] }).threads ?? [];
    },
    async everyonePermissions() {
      const roles = (await (await ok(await call(`/guilds/${guildId}/roles`), "list roles")).json()) as { id: string; permissions: string }[];
      return roles.find((r) => r.id === guildId)?.permissions ?? "0";
    },
    async memberName(userId) {
      const res = await call(`/guilds/${guildId}/members/${userId}`);
      if (res.status === 404) return null;
      const m = (await (await ok(res, "get member")).json()) as { nick?: string | null; user: { username: string; global_name?: string | null } };
      return m.nick || m.user.global_name || m.user.username;
    },
  };
}

/** Finds a postable channel by id or by name (case-insensitive, leading # allowed). */
export function matchChannel(channels: Channel[], wanted: string): { channel: Channel } | { error: string; status: 404 | 409 } {
  const key = wanted.trim().replace(/^#/, "").toLowerCase();
  const matches = channels.filter((c) => POSTABLE_CHANNEL_TYPES.has(c.type) && (c.id === key || c.name.toLowerCase() === key));
  if (matches.length > 1) return { error: `Several channels are named "${wanted.trim()}"; use the channel id`, status: 409 };
  const channel = matches[0];
  if (!channel) return { error: `No text channel "${wanted.trim()}" in the server`, status: 404 };
  return { channel };
}
