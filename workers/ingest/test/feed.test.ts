import { describe, expect, it } from "vitest";
import { assetUrl, fetchFeed, parseFeed, parseFeedDate } from "../src/feed";
import { feedFixture } from "./fixtures";

describe("parseFeedDate", () => {
  it("converts DD/MM/YYYY to ISO", () => expect(parseFeedDate("30/09/2026")).toBe("2026-09-30"));
  it("returns null for anything else", () => {
    expect(parseFeedDate("2026-09-30")).toBeNull();
    expect(parseFeedDate(undefined)).toBeNull();
  });
});

describe("parseFeed", () => {
  it("normalises every hit", () => {
    const entries = parseFeed(feedFixture);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toEqual({
      objectId: "entry::a8fc9f99-feb3-440f-9f70-acfbffefd056::english",
      title: "Universal Rules Updates",
      slug: "universal-rules-updates",
      category: "core-rules-and-key-downloads",
      file: "eng_wh40k_core&key_universal_rules_updates-lu3grocned-rphh78bl6k.pdf",
      fileSize: "913.19 KB",
      createdAt: "2026-07-22",
      lastUpdated: "2026-08-26",
      url: "https://assets.warhammer-community.com/eng_wh40k_core%26key_universal_rules_updates-lu3grocned-rphh78bl6k.pdf",
    });
  });

  it("skips hits without an id or file, and duplicates", () => {
    const hit = feedFixture.hits[1]!;
    const entries = parseFeed({ hits: [hit, hit, { objectID: "x" }, { id: { file: "a.pdf" } }] });
    expect(entries.map((e) => e.objectId)).toEqual([hit.objectID]);
  });

  it("refuses a multi-page feed instead of silently dropping files", () => {
    expect(() => parseFeed({ hits: [], totalPages: 2 })).toThrow(/paging/);
  });

  it("throws on a malformed response", () => {
    expect(() => parseFeed({} as never)).toThrow(/no hits/);
  });
});

describe("assetUrl", () => {
  it("encodes characters that would break a Markdown link", () => {
    expect(assetUrl("Codex (Space Marines)!.pdf")).toBe(
      "https://assets.warhammer-community.com/Codex%20%28Space%20Marines%29%21.pdf",
    );
  });

  it("encodes commas and ampersands", () => {
    expect(assetUrl("eng_22-07_warhammer_40,000_x.pdf")).toBe(
      "https://assets.warhammer-community.com/eng_22-07_warhammer_40%2C000_x.pdf",
    );
  });
});

describe("fetchFeed", () => {
  it("posts the site's query and parses the result", async () => {
    let body: unknown;
    const fake = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return Response.json(feedFixture);
    }) as unknown as typeof fetch;
    const entries = await fetchFeed({ gameSystem: "warhammer-40000", locale: "en-gb", language: "english" }, fake);
    expect(entries).toHaveLength(3);
    expect(body).toMatchObject({ index: "downloads_v2", gameSystem: "warhammer-40000", locale: "en-gb" });
  });

  it("surfaces HTTP errors", async () => {
    const fake = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await expect(fetchFeed({ gameSystem: "g", locale: "l", language: "e" }, fake)).rejects.toThrow(/HTTP 500/);
  });
});
