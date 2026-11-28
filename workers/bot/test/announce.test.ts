import { describe, expect, it } from "vitest";
import { handleAnnounce, sameSecret } from "../src/announce";

const ADMIN = "a".repeat(40);
const cfg = { adminToken: ADMIN + "\n", botToken: "bot-token", guildId: "g1" };
const CHANNELS = [
  { id: "c-voice", name: "general", type: 2 },
  { id: "c-rules", name: "rulez-chat", type: 0 },
];

function fakeDiscord(channels = CHANNELS) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/guilds/g1/channels")) return Response.json(channels);
    if (url.includes("/messages")) return Response.json({ id: "m1" });
    return new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

function req(body: unknown, token: string | null = ADMIN) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://bot/admin/announce", { method: "POST", headers, body: JSON.stringify(body) });
}

describe("POST /admin/announce", () => {
  it("posts in a channel of the locked server by name, with no mentions", async () => {
    const d = fakeDiscord();
    const res = await handleAnnounce(req({ channel: "#rulez-chat", content: "Hello @everyone" }), cfg, d.fetcher);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, channel_id: "c-rules", channel: "rulez-chat", message_id: "m1" });
    const post = d.calls[1]!;
    expect(post.url).toBe("https://discord.com/api/v10/channels/c-rules/messages");
    expect((post.init!.headers as Record<string, string>).authorization).toBe("Bot bot-token");
    expect(JSON.parse(post.init!.body as string)).toEqual({ content: "Hello @everyone", allowed_mentions: { parse: [] } });
  });

  it("refuses a wrong or missing admin token without calling Discord", async () => {
    for (const token of [null, "wrong", ADMIN + "x"]) {
      const d = fakeDiscord();
      const res = await handleAnnounce(req({ channel: "rulez-chat", content: "hi" }, token), cfg, d.fetcher);
      expect(res.status).toBe(401);
      expect(d.calls).toHaveLength(0);
    }
  });

  it("is off until a long admin token, the bot token and the server are all set", async () => {
    for (const c of [{ ...cfg, adminToken: "" }, { ...cfg, adminToken: "short" }, { ...cfg, botToken: undefined }, { ...cfg, guildId: "" }]) {
      const res = await handleAnnounce(req({ channel: "rulez-chat", content: "hi" }, "short"), c, fakeDiscord().fetcher);
      expect(res.status).toBe(503);
    }
  });

  it("matches names case-insensitively and refuses ambiguous names", async () => {
    const ok = await handleAnnounce(req({ channel: "Rulez-Chat", content: "hi" }), cfg, fakeDiscord().fetcher);
    expect(ok.status).toBe(200);
    const dup = fakeDiscord([...CHANNELS, { id: "c-rules2", name: "rulez-chat", type: 0 }]);
    expect((await handleAnnounce(req({ channel: "rulez-chat", content: "hi" }), cfg, dup.fetcher)).status).toBe(409);
  });

  it("only posts to text channels of the locked server", async () => {
    const d = fakeDiscord();
    const other = await handleAnnounce(req({ channel: "other-server-channel-id", content: "hi" }), cfg, d.fetcher);
    expect(other.status).toBe(404);
    const voice = await handleAnnounce(req({ channel: "general", content: "hi" }), cfg, d.fetcher);
    expect(voice.status).toBe(404);
    expect(d.calls.some((c) => c.url.includes("/messages"))).toBe(false);
  });

  it("rejects empty, oversized or malformed messages", async () => {
    const d = fakeDiscord();
    expect((await handleAnnounce(req({ channel: "rulez-chat", content: "  " }), cfg, d.fetcher)).status).toBe(400);
    expect((await handleAnnounce(req({ channel: "rulez-chat", content: "x".repeat(2001) }), cfg, d.fetcher)).status).toBe(400);
    expect((await handleAnnounce(req({ content: "hi" }), cfg, d.fetcher)).status).toBe(400);
    expect((await handleAnnounce(req(null), cfg, d.fetcher)).status).toBe(400);
    const bad = new Request("https://bot/admin/announce", { method: "POST", headers: { authorization: `Bearer ${ADMIN}` }, body: "{" });
    expect((await handleAnnounce(bad, cfg, d.fetcher)).status).toBe(400);
  });
});

describe("sameSecret", () => {
  it("matches only identical strings", async () => {
    expect(await sameSecret("abc", "abc")).toBe(true);
    expect(await sameSecret("abc", "abd")).toBe(false);
    expect(await sameSecret("abc", "abcd")).toBe(false);
  });
});
