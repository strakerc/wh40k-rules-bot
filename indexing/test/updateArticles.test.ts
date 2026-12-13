import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sectionsOf } from "../community";
import { articleBody, articleChanges, checkUpdateArticles, relevantArticles, NEWS_API } from "../updateArticles";
import { sqliteCf } from "./sqlite";

const MIGRATIONS = join(import.meta.dirname, "../../migrations");
const TODAY = new Date("2026-12-09T08:00:00Z");

const listing = {
  news: [
    { title: "Warhammer 40,000: December update – Forces of Chaos", uri: "/articles/moqhz9rf/warhammer-40000-december-update-forces-of-chaos", date_universal: "2026-12-08" },
    { title: "Warhammer 40,000: December Core Rules updates this week", uri: "/articles/1hsti6ax/warhammer-40000-december-core-rules-updates-this-week", date_universal: "2026-12-07" },
    { title: "REVEALED – New Officio Assassinorum agents sighted", uri: "/articles/qzu0l9zw/revealed-new-officio-assassinorum-agents-sighted", date_universal: "2026-12-07" },
    { title: "Deathwatch and Mortifactors headline new Space Marine 2 update", uri: "/articles/2zhyknfw/deathwatch-and-mortifactors-headline-new-space-marine-2-update", date_universal: "2026-11-26" },
    { title: "The Warhammer 40,000 Updates Update", uri: "/articles/cumo9vbg/the-warhammer-40000-updates-update", date_universal: "2026-08-01" },
    { title: "Rules update off site", uri: "https://evil.example/articles/x/y", date_universal: "2026-12-08" },
  ],
};

const page = `<html><body><h1>Warhammer 40,000: December update</h1>
<div class="article-content "><div class="wysiwyg"><p>The December update lands tomorrow, with changes for every Chaos army in it.</p>
<h3><strong><span class="font-bold">Chaos Space Marines</span></strong></h3></div>
<div class="wysiwyg"><p>Vindicators, Chosen, Legionaries and Warp Talons all drop in points this time around.</p>
<h3><strong><span>Death Guard</span></strong></h3><p>Mortarion and Typhus go up, while the Nurgle Daemon Prince comes down by 15 points.</p>
<h4>Detachments</h4><p>Several Death Guard detachments get their stratagems reworded for clarity.</p>
<h3>Core Rules changes</h3><p>Deep Strike and Stealth both change for every army in this update.</p></div></div>
<h2 class="heading-anton-md">More from warhammer 40,000</h2><h3>Unrelated card</h3><p>Something else entirely that is not the article.</p>
</body></html>`;

describe("relevantArticles", () => {
  it("keeps recent rules-update articles on the site", () => {
    expect(relevantArticles(listing, TODAY)).toEqual([
      { url: "https://www.warhammer-community.com/en-gb/articles/moqhz9rf/warhammer-40000-december-update-forces-of-chaos/", title: "Warhammer 40,000: December update – Forces of Chaos", published: "2026-12-08" },
      { url: "https://www.warhammer-community.com/en-gb/articles/1hsti6ax/warhammer-40000-december-core-rules-updates-this-week/", title: "Warhammer 40,000: December Core Rules updates this week", published: "2026-12-07" },
    ]);
  });

  it("refuses a listing that isn't one", () => {
    expect(() => relevantArticles({ error: "x" }, TODAY)).toThrow(/no news array/);
  });
});

describe("articleChanges", () => {
  it("reads the article's own text, by army", () => {
    const changes = articleChanges(sectionsOf(articleBody(page)));
    expect(changes.map((c) => [c.faction, c.heading])).toEqual([
      [null, null],
      ["chaos-space-marines", "Chaos Space Marines"],
      ["death-guard", "Death Guard"],
      ["death-guard", "Detachments"],
      [null, "Core Rules changes"],
    ]);
    expect(changes.map((c) => c.text).join(" ")).not.toMatch(/Something else/);
  });

  it("stops at the share buttons and skips lists of links to other articles", () => {
    const withCards = `<div class="article-content"><p>The balance update is here, with changes for every army. The new rules section of the website now holds a full update log organised by month, the core rules with their FAQ, and shortcuts to every faction's updates.</p>
<h3>Read more on the balance update:</h3><p>Core rules changes</p><p>Changes to Xenos armies</p><p>Share</p><p>Share</p>
<h3>REVEALED – New agents sighted</h3><p>Model Reveal</p><p>Mon 7 Dec 26</p>
<h3>Christmas Countdown 7</h3><p>Painting</p></div>`;
    const sharedFirst = `<div class="article-content"><p>Share</p><h3>Read more on the balance update:</h3><p>Core rules changes</p><p>Changes to Imperial armies</p><p>Changes to Chaos armies</p><p>Changes to Xenos armies</p><p>For those of you downloading the update to the app, these updates will be live in the next day or so.</p><p>Share</p>
<h3>REVEALED – New agents sighted</h3><p>Model Reveal, an article about something else entirely.</p><p>Mon 7 Dec 26</p></div>`;
    expect(articleChanges(sectionsOf(articleBody(sharedFirst)))).toEqual([]);
    const lede = "A long lede beside the title that runs on for quite a while before the share buttons appear. ".repeat(3);
    const titleShare = `<div class="article-content"><p>${lede}</p><p>Share</p><h3>Necrons</h3><p>${lede}</p><h3>Orks</h3><p>${lede}</p><h3>Tyranids</h3><p>${lede}</p><p>Share</p><h3>Other article</h3><p>Model Reveal</p><p>Mon 7 Dec 26</p></div>`;
    expect(articleChanges(sectionsOf(articleBody(titleShare))).map((c) => c.heading)).toEqual([null, "Necrons", "Orks", "Tyranids"]);
    // A pair of buttons beside a long lede, a short article, and a date in the article's own text: still not cut there.
    const short = "Two short changes for this army in the update, nothing more.";
    const pairs = `<div class="article-content"><p>${lede}${lede}</p><p>Share</p><p>Share</p><h3>Necrons</h3><p>${short}</p><h3>Orks</h3><p>${short} Live from Mon 14 Dec 26 onwards, as the update lands.</p><p>Share</p><p>Share</p><h3>Card</h3><p>Model Reveal</p><p>Mon 7 Dec 26</p></div>`;
    expect(articleChanges(sectionsOf(articleBody(pairs))).map((c) => c.heading)).toEqual([null, "Necrons", "Orks"]);
    const changes = articleChanges(sectionsOf(articleBody(withCards)));
    expect(changes.map((c) => [c.heading, c.text])).toEqual([[null, "The balance update is here, with changes for every army. The new rules section of the website now holds a full update log organised by month, the core rules with their FAQ, and shortcuts to every faction's updates."]]);
  });

  it("reads on past share buttons at the top of the article, and keeps sections that only start like a link list", () => {
    const shareFirst = `<div class="article-content"><p>Share</p><p>The balance update is here, with changes for every army.</p>
<h3>Related Stratagems</h3><p>Two stratagems change their cost in this update.</p><p>The balance update is here, with changes for every army. The new rules section of the website now holds a full update log organised by month, the core rules with their FAQ, and shortcuts to every faction's updates.</p><p>Share</p><h3>Card</h3><p>Other article</p></div>`;
    const changes = articleChanges(sectionsOf(articleBody(shareFirst)));
    expect(changes.map((c) => [c.heading, c.text])).toEqual([
      [null, "The balance update is here, with changes for every army."],
      ["Related Stratagems", "Two stratagems change their cost in this update.\nThe balance update is here, with changes for every army. The new rules section of the website now holds a full update log organised by month, the core rules with their FAQ, and shortcuts to every faction's updates."],
    ]);
  });
});

describe("checkUpdateArticles", () => {
  function db() {
    const cf = sqliteCf();
    for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) cf.db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
    return cf;
  }
  const fakeFetch = (robots = "User-Agent: *\nAllow: /\n") => {
    const calls: string[] = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method ?? "GET"} ${u}`);
      const body = u.endsWith("/robots.txt") ? robots : u === NEWS_API ? JSON.stringify(listing) : page;
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    return { f, calls };
  };
  const sleep = async () => {};

  it("stores each article's sections once, and re-reads them only when due", async () => {
    const cf = db();
    const { f, calls } = fakeFetch();
    const r = await checkUpdateArticles(cf.query, { fetch: f, sleep, now: TODAY });
    expect(r).toMatchObject({ listed: 2, failed: [] });
    expect(r.changed).toHaveLength(2);
    expect(calls[1]).toBe(`POST ${NEWS_API}`);
    const rows = cf.db.prepare("SELECT source, faction, released, page FROM rule_changes WHERE ref LIKE '%forces-of-chaos%' ORDER BY id").all();
    expect(rows).toEqual([
      { source: "article", faction: null, released: "2026-12-08", page: null },
      { source: "article", faction: "chaos-space-marines", released: "2026-12-08", page: null },
      { source: "article", faction: "death-guard", released: "2026-12-08", page: null },
      { source: "article", faction: "death-guard", released: "2026-12-08", page: null },
      { source: "article", faction: null, released: "2026-12-08", page: null },
    ]);
    // An hour later nothing is due: only robots.txt and the listing are read.
    calls.length = 0;
    const again = await checkUpdateArticles(cf.query, { fetch: f, sleep, now: new Date(TODAY.getTime() + 3600_000) });
    expect(again.read).toEqual([]);
    expect(calls).toHaveLength(2);
    // A day later they are re-read, but unchanged text isn't rewritten.
    const later = await checkUpdateArticles(cf.query, { fetch: f, sleep, now: new Date(TODAY.getTime() + 86400_000) });
    expect(later.read).toHaveLength(2);
    expect(later.changed).toEqual([]);
    expect(cf.db.prepare("SELECT count(*) AS n FROM rule_changes").get()).toEqual({ n: 10 });
  });

  it("stays away while robots.txt can't be read", async () => {
    const f = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    await expect(checkUpdateArticles(db().query, { fetch: f, sleep, now: TODAY })).rejects.toThrow(/robots.txt returned HTTP 503/);
  });

  it("waits as long as robots.txt's Crawl-delay asks", async () => {
    const { f } = fakeFetch("User-Agent: *\nCrawl-delay: 5\nAllow: /\n");
    const waits: number[] = [];
    await checkUpdateArticles(db().query, { fetch: f, sleep: async (ms) => void waits.push(ms), now: TODAY });
    expect(waits).toEqual([5000, 5000, 5000]);
  });

  it("stays away when robots.txt says so", async () => {
    const { f } = fakeFetch("User-Agent: *\nDisallow: /\n");
    expect(await checkUpdateArticles(db().query, { fetch: f, sleep, now: TODAY })).toMatchObject({ skipped: expect.stringMatching(/robots/) });
  });
});
