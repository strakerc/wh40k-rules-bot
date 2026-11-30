import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkCommunity, communitySummary, MAX_SECTION_CHARS, readSource, restCommunityStore, robotsAllows, sectionsOf, toArticle,
  type CommunitySource, type Get,
} from "../community";
import { sqliteCf } from "./sqlite";

// Made-up articles with WordPress's markup (no real article text).
const GH: CommunitySource = { id: "gh", name: "Hammer Site", base: "https://www.example-hammer.com", tag: "force-dispositions" };
const TB: CommunitySource = { id: "tb", name: "Battles Site", base: "https://www.example-battles.com", search: "force disposition", titleFilter: /disposition/i };

const html = (extra = "") =>
  `<p>Intro paragraph about the five Force Dispositions and how they play.</p>
   <figure><img src="x.png"><figcaption>A caption nobody needs</figcaption></figure>
   <h2>Hardest matchups</h2><p>Disruption struggles into Purge the Foe &amp; its early pressure.</p>
   <script>var leak = "<h2>not this</h2>";</script>
   <h3>Easiest matchups</h3><ul><li>Take and Hold armies give Disruption time to set up.</li><li>Reconnaissance lists spread thin.</li></ul>
   <h2>Share</h2><p>Tweet</p>${extra}`;

const post = (link: string, title: string, over: Record<string, unknown> = {}) => ({
  link, date_gmt: "2026-06-12T10:00:00", title: { rendered: title }, content: { rendered: html(), protected: false }, ...over,
});

function site(pages: Record<string, { status?: number; body: unknown; finalUrl?: string }>): Get & { urls: string[] } {
  const urls: string[] = [];
  const get = (async (url: string) => {
    urls.push(url);
    const key = Object.keys(pages).find((k) => url.startsWith(k));
    if (!key) return { status: 404, body: "not found", finalUrl: url };
    const p = pages[key]!;
    return { status: p.status ?? 200, body: typeof p.body === "string" ? p.body : JSON.stringify(p.body), finalUrl: p.finalUrl ?? url };
  }) as Get & { urls: string[] };
  get.urls = urls;
  return get;
}

function db() {
  const cf = sqliteCf();
  cf.db.exec(readFileSync(join(import.meta.dirname, "../../migrations/0005_community_articles.sql"), "utf8"));
  return cf;
}

describe("robotsAllows", () => {
  it("follows the * group, longest match wins, Allow on a tie", () => {
    const robots = "User-agent: *\nDisallow: /wp-admin/\nDisallow: /wp-json/\nAllow: /wp-json/wp/v2/posts\n";
    expect(robotsAllows(robots, "/wp-json/wp/v2/posts?tags=1")).toBe(true);
    expect(robotsAllows(robots, "/wp-json/wp/v2/tags?slug=x")).toBe(false);
    expect(robotsAllows(robots, "/some-article/")).toBe(true);
    expect(robotsAllows("User-agent: *\nDisallow: /\nAllow: /", "/x")).toBe(true);
  });

  it("uses our own group instead of * when there is one", () => {
    const robots = "User-agent: *\nAllow: /\n\nUser-agent: wh40k-rules-bot\nDisallow: /wp-json/\n";
    expect(robotsAllows(robots, "/wp-json/wp/v2/posts")).toBe(false);
    expect(robotsAllows("User-agent: GPTBot\nUser-agent: wh40k\nDisallow: /\n", "/x")).toBe(true);
  });

  it("supports * and $ and query strings", () => {
    expect(robotsAllows("User-agent: *\nDisallow: /*?", "/wp-json/wp/v2/posts?search=x")).toBe(false);
    expect(robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/a.pdf")).toBe(false);
    expect(robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/a.pdf?x")).toBe(true);
    expect(robotsAllows("", "/anything")).toBe(true);
  });
});

describe("sectionsOf", () => {
  it("splits at headings and drops scripts, figures and tiny sections", () => {
    const s = sectionsOf(html());
    expect(s.map((x) => x.heading)).toEqual([null, "Hardest matchups", "Easiest matchups"]);
    expect(s[1]!.body).toBe("Disruption struggles into Purge the Foe & its early pressure.");
    expect(s[2]!.body).toContain("Reconnaissance lists spread thin.");
    const all = s.map((x) => x.body).join("\n");
    expect(all).not.toContain("caption");
    expect(all).not.toContain("not this");
    expect(all).not.toContain("Tweet");
  });

  it("cuts long sections into parts", () => {
    const long = `<h2>Long</h2><p>${"A sentence about screening units. ".repeat(200)}</p>`;
    const s = sectionsOf(long);
    expect(s.length).toBeGreaterThan(1);
    expect(s.every((x) => x.heading === "Long" && x.body.length <= MAX_SECTION_CHARS)).toBe(true);
  });
});

describe("toArticle", () => {
  it("keeps public articles on the source's own site", () => {
    const a = toArticle(GH, post("https://www.example-hammer.com/disruption-review/?utm=x#top", "Disruption &#8211; Review"))!;
    expect(a.url).toBe("https://www.example-hammer.com/disruption-review/");
    expect(a.title).toBe("Disruption – Review");
    expect(a.published).toBe("2026-06-12");
    expect(a.source).toBe("gh");
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("drops off-site links, protected posts, http links and titles the filter rejects", () => {
    expect(toArticle(GH, post("https://evil.example/x", "Disruption"))).toBeNull();
    expect(toArticle(GH, post("http://www.example-hammer.com/x", "Disruption"))).toBeNull();
    expect(toArticle(GH, post("https://www.example-hammer.com/x", "Disruption", { content: { rendered: html(), protected: true } }))).toBeNull();
    expect(toArticle(TB, post("https://www.example-battles.com/x", "Army list of the week"))).toBeNull();
    expect(toArticle(GH, { link: 42 } as never)).toBeNull();
  });
});

describe("readSource", () => {
  it("lists by tag after checking robots.txt", async () => {
    const get = site({
      "https://www.example-hammer.com/robots.txt": { body: "User-agent: *\nDisallow: /wp-admin/\n" },
      "https://www.example-hammer.com/wp-json/wp/v2/tags?slug=force-dispositions": { body: [{ id: 7 }] },
      "https://www.example-hammer.com/wp-json/wp/v2/posts?tags=7&": { body: [post("https://www.example-hammer.com/a/", "A"), post("https://www.example-hammer.com/a/", "A again")] },
    });
    const articles = await readSource(get, GH);
    expect(articles.map((a) => a.title)).toEqual(["A"]);
    expect(get.urls[0]).toBe("https://www.example-hammer.com/robots.txt");
  });

  it("lists by search and filters titles", async () => {
    const get = site({
      "https://www.example-battles.com/wp-json/wp/v2/posts?search=force%20disposition": {
        body: [post("https://www.example-battles.com/d/", "Force Disposition Review: Disruption"), post("https://www.example-battles.com/x/", "Painting tips")],
      },
    });
    expect((await readSource(get, TB)).map((a) => a.title)).toEqual(["Force Disposition Review: Disruption"]);
  });

  it("refuses when robots.txt disallows the API or is unreachable", async () => {
    await expect(readSource(site({ "https://www.example-hammer.com/robots.txt": { body: "User-agent: *\nDisallow: /wp-json/" } }), GH))
      .rejects.toThrow(/robots.txt disallows/);
    await expect(readSource(site({ "https://www.example-hammer.com/robots.txt": { status: 503, body: "" } }), GH)).rejects.toThrow(/HTTP 503/);
  });

  it("refuses a listing redirected to another site, and a missing tag", async () => {
    await expect(readSource(site({
      "https://www.example-hammer.com/wp-json/wp/v2/tags": { body: [{ id: 7 }] },
      "https://www.example-hammer.com/wp-json/wp/v2/posts": { body: [], finalUrl: "https://elsewhere.example/posts" },
    }), GH)).rejects.toThrow(/redirected off/);
    await expect(readSource(site({ "https://www.example-hammer.com/wp-json/wp/v2/tags": { body: [] } }), GH)).rejects.toThrow(/no tag/);
  });
});

describe("checkCommunity with the D1 store", () => {
  const listing = (titles: string[]) => site({
    "https://www.example-battles.com/wp-json/wp/v2/posts": { body: titles.map((t) => post(`https://www.example-battles.com/${t.replace(/\W+/g, "-").toLowerCase()}/`, t)) },
  });
  const at = (iso: string) => () => new Date(iso);

  it("saves articles and their sections, searchable with full-text search", async () => {
    const cf = db();
    const report = await checkCommunity(restCommunityStore(cf), { get: listing(["Disposition review: Disruption"]), sources: [TB], now: at("2026-11-30T05:00:00Z") });
    expect(report.checked).toEqual([{ source: "Battles Site", articles: 1, changed: 1, removed: 0 }]);
    const hits = cf.db.prepare("SELECT url, heading FROM community_sections WHERE community_sections MATCH ? ORDER BY bm25(community_sections)").all('"matchup"');
    expect(hits.map((h) => h.heading)).toContain("Hardest matchups");
    expect(communitySummary(report)).toBe("- Community matchup articles: Battles Site 1 articles (1 new or changed, 0 removed)\n");
  });

  it("checks a source at most daily, unless forced, and leaves unchanged articles alone", async () => {
    const cf = db();
    const store = restCommunityStore(cf);
    await checkCommunity(store, { get: listing(["Disposition A"]), sources: [TB], now: at("2026-11-30T05:00:00Z") });
    const again = await checkCommunity(store, { get: listing(["Disposition A"]), sources: [TB], now: at("2026-11-30T11:00:00Z") });
    expect(again.skipped).toEqual(["Battles Site"]);
    const forced = await checkCommunity(store, { get: listing(["Disposition A"]), sources: [TB], now: at("2026-11-30T11:00:00Z"), force: true });
    expect(forced.checked[0]!.changed).toBe(0);
    expect(cf.db.prepare("SELECT COUNT(*) AS n FROM community_sections").get()).toEqual({ n: 3 });
  });

  it("removes articles no longer listed, but not most of them at once, and never on an empty listing", async () => {
    const cf = db();
    const store = restCommunityStore(cf);
    const many = ["Disposition 1", "Disposition 2", "Disposition 3", "Disposition 4", "Disposition 5", "Disposition 6", "Disposition 7", "Disposition 8"];
    await checkCommunity(store, { get: listing(many), sources: [TB], now: at("2026-11-28T05:00:00Z") });
    const one = await checkCommunity(store, { get: listing(many.slice(1)), sources: [TB], now: at("2026-11-29T05:00:00Z") });
    expect(one.checked[0]!.removed).toBe(1);
    expect(cf.db.prepare("SELECT COUNT(*) AS n FROM community_sections WHERE url LIKE '%disposition-1/'").get()).toEqual({ n: 0 });
    const most = await checkCommunity(store, { get: listing(many.slice(0, 2)), sources: [TB], now: at("2026-11-30T05:00:00Z") });
    expect(most.failed[0]).toMatch(/would remove 6 of 8/) // "Disposition 1" came back, the other six vanished;
    const empty = await checkCommunity(store, { get: listing([]), sources: [TB], now: at("2026-12-01T05:00:00Z") });
    expect(empty.checked[0]).toEqual({ source: "Battles Site", articles: 0, changed: 0, removed: 0 });
    expect(cf.db.prepare("SELECT COUNT(*) AS n FROM community_articles WHERE removed_at IS NULL").get()).toEqual({ n: 8 });
  });

  it("records a failed source so it isn't retried until tomorrow, and carries on with the next", async () => {
    const cf = db();
    const store = restCommunityStore(cf);
    const get = site({
      "https://www.example-hammer.com/robots.txt": { body: "User-agent: *\nDisallow: /" },
      "https://www.example-battles.com/wp-json/wp/v2/posts": { body: [post("https://www.example-battles.com/d/", "Disposition D")] },
    });
    const r = await checkCommunity(store, { get, sources: [GH, TB], now: at("2026-11-30T05:00:00Z") });
    expect(r.failed).toEqual(["Hammer Site: Hammer Site robots.txt disallows /wp-json/wp/v2/tags"]);
    expect(r.checked.map((c) => c.source)).toEqual(["Battles Site"]);
    expect(await store.lastChecked("gh")).toBe("2026-11-30T05:00:00.000Z");
  });
});
