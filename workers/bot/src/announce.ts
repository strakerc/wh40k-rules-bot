// POST /admin/announce: lets the project's maintainers post a message in the server as the bot,
// e.g. status updates. Protected by the ADMIN_TOKEN secret and limited to channels in ALLOWED_GUILD_ID.
import { json, NO_MENTIONS } from "./discord";

export interface AnnounceConfig {
  adminToken?: string;
  botToken?: string;
  guildId?: string;
}

const API = "https://discord.com/api/v10";
const MAX_BODY_BYTES = 8 * 1024;
export const MAX_CONTENT = 2000; // Discord's message limit
const MIN_ADMIN_TOKEN = 32;
/** Text and announcement channels. */
const POSTABLE_CHANNEL_TYPES = new Set([0, 5]);

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

/** Compares two strings without leaking how much of them matches through timing. */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

export async function handleAnnounce(req: Request, cfg: AnnounceConfig, fetcher: typeof fetch = fetch): Promise<Response> {
  // Secrets typed or piped into wrangler can carry a trailing newline.
  const adminToken = cfg.adminToken?.trim();
  const botToken = cfg.botToken?.trim();
  const guildId = cfg.guildId?.trim();
  if (!adminToken || adminToken.length < MIN_ADMIN_TOKEN || !botToken || !guildId) {
    return json({ error: "Announcements are not set up (ADMIN_TOKEN, DISCORD_BOT_TOKEN and ALLOWED_GUILD_ID are needed)." }, 503);
  }

  const auth = req.headers.get("authorization") ?? "";
  const given = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  if (!given || !(await sameSecret(given, adminToken))) return json({ error: "Unauthorized" }, 401);

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
  const badBody = json({ error: "Body must be JSON: {\"channel\": \"name or id\", \"content\": \"text\"}" }, 400);
  let input: { channel?: unknown; content?: unknown };
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return badBody;
  }
  if (typeof input !== "object" || input === null) return badBody;
  const channel = typeof input.channel === "string" ? input.channel.trim().replace(/^#/, "").toLowerCase() : "";
  const content = typeof input.content === "string" ? input.content.trim() : "";
  if (!channel) return json({ error: "channel is required" }, 400);
  if (!content || [...content].length > MAX_CONTENT) return json({ error: `content must be 1 to ${MAX_CONTENT} characters` }, 400);

  const headers = { authorization: `Bot ${botToken}`, "content-type": "application/json" };

  // Only channels of the locked server can be posted to, whatever id is sent.
  const list = await fetcher(`${API}/guilds/${guildId}/channels`, { headers });
  if (!list.ok) return json({ error: `Discord refused to list channels: HTTP ${list.status}` }, 502);
  const channels = (await list.json()) as { id: string; name: string; type: number }[];
  const matches = channels.filter((c) => POSTABLE_CHANNEL_TYPES.has(c.type) && (c.id === channel || c.name.toLowerCase() === channel));
  if (matches.length > 1) return json({ error: `Several channels are named "${channel}"; use the channel id` }, 409);
  const target = matches[0];
  if (!target) return json({ error: `No text channel "${channel}" in the server` }, 404);

  const sent = await fetcher(`${API}/channels/${target.id}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ content, allowed_mentions: NO_MENTIONS }),
  });
  if (!sent.ok) return json({ error: `Discord refused the message: HTTP ${sent.status} ${await sent.text()}` }, 502);
  const msg = (await sent.json()) as { id: string };
  return json({ ok: true, channel_id: target.id, channel: target.name, message_id: msg.id });
}
