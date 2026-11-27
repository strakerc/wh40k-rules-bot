import { describe, expect, it } from "vitest";
import { escapeMarkdown, formatFailure, formatReport, MAX_CONTENT, postMessage, type SyncReport } from "../src/discord";
import { parseFeed } from "../src/feed";
import { feedFixture } from "./fixtures";

const feed = parseFeed(feedFixture);
const empty: SyncReport = { added: [], changed: [], restored: [], removed: [], errors: [], deferred: 0 };

describe("formatReport", () => {
  it("returns nothing when nothing changed", () => {
    expect(formatReport(empty)).toEqual([]);
  });

  it("links to the official download", () => {
    const [msg] = formatReport({ ...empty, changed: [{ entry: feed[1]!, previousFile: "old.pdf" }] });
    expect(msg).toContain("**Updated**");
    expect(msg).toContain(`[Faction Pack: Death Guard](${feed[1]!.url}) (updated 2026-09-30)`);
  });

  it("reports failed downloads even when nothing else happened", () => {
    const [msg] = formatReport({ ...empty, errors: [{ objectId: "x", title: "Core Rules", error: "HTTP 403" }] });
    expect(msg).toContain("1 file(s) could not be fetched");
    expect(msg).toContain("Core Rules: HTTP 403");
  });

  it("mentions deferred downloads", () => {
    expect(formatReport({ ...empty, deferred: 4 })[0]).toContain("4 more file(s)");
  });

  it("splits long reports under Discord's limit and keeps the header with content", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ ...feed[0]!, title: `Faction Pack number ${i} with a long name` }));
    const msgs = formatReport({ ...empty, added: many });
    expect(msgs.length).toBeGreaterThan(1);
    expect(msgs[0]).toContain("**New**");
    for (const m of msgs) expect(m.length).toBeLessThanOrEqual(MAX_CONTENT);
  });

  it("never produces an over-length message from one huge line", () => {
    const huge = { ...feed[0]!, title: "x".repeat(5000), url: "https://a/" + "y".repeat(3000) };
    const msgs = formatReport({ ...empty, added: [huge], errors: [{ objectId: "x", title: "z".repeat(5000), error: "e".repeat(5000) }] });
    for (const m of msgs) expect(m.length).toBeLessThanOrEqual(MAX_CONTENT);
  });

  it("escapes titles so they cannot break the link or ping anyone", () => {
    expect(escapeMarkdown("A [B] (C) @everyone")).toBe("A \\[B\\] \\(C\\) \\@everyone");
  });
});

describe("formatFailure", () => {
  it("explains that the check failed", () => {
    expect(formatFailure(new Error("Downloads feed returned HTTP 500"))[0]).toContain("rules check failed");
  });
});

describe("postMessage", () => {
  it("waits out a 429 and retries", async () => {
    const calls: number[] = [];
    const waits: number[] = [];
    const fetcher = (async () => {
      calls.push(1);
      return calls.length === 1 ? Response.json({ retry_after: 1.5 }, { status: 429 }) : new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    await postMessage("https://discord.test/hook", "hi", { fetcher, sleep: async (ms) => void waits.push(ms) });
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([1500]);
  });

  it("waits a second when Retry-After is a date", async () => {
    let n = 0;
    const waits: number[] = [];
    const fetcher = (async () =>
      ++n === 1
        ? new Response("", { status: 429, headers: { "retry-after": "Wed, 27 Nov 2026 06:15:03 GMT" } })
        : new Response(null, { status: 204 })) as unknown as typeof fetch;
    await postMessage("https://d/h", "hi", { fetcher, sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([1000]);
  });

  it("gives up after the retry limit", async () => {
    const fetcher = (async () => Response.json({ retry_after: 1 }, { status: 429 })) as unknown as typeof fetch;
    await expect(postMessage("https://d/h", "hi", { fetcher, sleep: async () => {}, maxRetries: 2 })).rejects.toThrow(/429/);
  });

  it("disables mentions", async () => {
    let body: { allowed_mentions?: unknown } = {};
    const fetcher = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    await postMessage("https://d/h", "hi", { fetcher });
    expect(body.allowed_mentions).toEqual({ parse: [] });
  });
});
