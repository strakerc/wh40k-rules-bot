// Warhammer Community articles about rules updates ("December update – Forces of Chaos", "Core Rules updates this
// week"), for the changelog. GW previews and explains each balance update in these articles, often before the PDFs
// land, so the bot can say what changed for an army and why. The PDFs themselves always win where both cover a rule.
//
// The site's own news listing (the JSON its news pages load) gives the latest 40k articles in one request; articles
// whose titles look like rules updates are read, at most once every 20 hours and only in their first week, one
// request a second (or slower if robots.txt sets a Crawl-delay), as robots.txt allows. Each article is split at its
// headings; a heading that names an army starts that army's part. Stored in rule_changes (source 'article'), never
// embedded, never in this repo or its logs.

import { createHash } from "node:crypto";
import { USER_AGENT, cappedText, crawlDelay, robotsAllows, sectionsOf, MAX_RESPONSE_BYTES, type Section } from "./community";
import { GENERAL_HEADING, factionOfHeading } from "./changelog";

type Query = <Row>(sql: string, params?: unknown[]) => Promise<Row[]>;

export const BASE = "https://www.warhammer-community.com";
export const NEWS_API = `${BASE}/api/search/news/`;
/** The latest Warhammer 40,000 articles, newest first: the same request the site's news page makes. */
export const LISTING_BODY = {
  sortBy: "date_desc", category: "", collections: ["articles"], game_systems: ["warhammer-40000"], index: "news",
  locale: "en-gb", page: 0, perPage: 16, topics: [],
};
/** Articles older than this aren't about the current update. */
export const MAX_AGE_DAYS = 60;
/** GW edits an article for a few days after it goes up (fixing points, adding links), so it is re-read for a week. */
export const REFRESH_FOR_DAYS = 7;
export const REFRESH_EVERY_MS = 20 * 3600_000;
export const MAX_ARTICLES_PER_RUN = 8;

const RULES_TITLE = /\b(?:dataslate|balance|munitorum|points|errata|faqs?|rules|updates?)\b/i;
const NOT_RULES = /\b(?:dawn of war|darktide|space marine 2|boltgun|rogue trader|trailer|video game|kill team|black library|white dwarf|battleforce|pre-?order|sunday preview)\b/i;
const ARTICLE_PATH = /^\/articles\/[A-Za-z0-9]{4,16}\/[a-z0-9-]{1,200}\/?$/;

export interface Listed {
  url: string;
  title: string;
  published: string | null;
}

/** The rules-update articles in a news listing, newest first, published within MAX_AGE_DAYS of `today`. */
export function relevantArticles(json: unknown, today: Date): Listed[] {
  const news = (json as { news?: unknown })?.news;
  if (!Array.isArray(news)) throw new Error("Warhammer Community news listing has no news array");
  const oldest = new Date(today.getTime() - MAX_AGE_DAYS * 86400_000).toISOString().slice(0, 10);
  const out: Listed[] = [];
  for (const n of news as Record<string, unknown>[]) {
    const title = typeof n.title === "string" ? n.title.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    const uri = typeof n.uri === "string" ? n.uri : "";
    const date = typeof n.date_universal === "string" && /^\d{4}-\d{2}-\d{2}$/.test(n.date_universal) ? n.date_universal : null;
    if (!title || !ARTICLE_PATH.test(uri) || !RULES_TITLE.test(title) || NOT_RULES.test(title)) continue;
    if (date && date < oldest) continue;
    out.push({ url: `${BASE}/en-gb${uri.replace(/\/?$/, "/")}`, title, published: date });
  }
  return out;
}

/** The article's own text: from its content block to the "More from" cards after it. */
export function articleBody(html: string): string {
  const start = html.indexOf('class="article-content');
  if (start < 0) return "";
  const from = html.lastIndexOf("<", start);
  const rest = html.slice(from);
  const end = rest.search(/<h2[^>]*>\s*More (?:from|warhammer)|class="site-footer/i);
  return untilShare(end > 0 ? rest.slice(0, end) : rest.slice(0, 400_000));
}

/** The date line on another article's card, ending an element: ">Mon 7 Dec 26<" or ">Painting · Mon 7 Dec 26<". */
const CARD_DATE = /[>·|–-]\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{2}\s*</;

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\bShare\b/gi, " ").replace(/\s+/g, " ").trim();

/**
 * The article's own text ends at its share buttons; after them come cards for other articles. Buttons side by side
 * count as one group. Cut at the first group after which there is nothing but cards (each with its date line as an
 * element of its own) or next to no text, so share buttons beside the title, with the article after them, never cut
 * it, even when the article mentions a date.
 */
function untilShare(html: string): string {
  const groups: number[] = [];
  let lastEnd = -1;
  for (const m of html.matchAll(/>\s*Share\s*</gi)) {
    const at = m.index! + 1;
    // Only tags and spaces since the previous button: the same group.
    if (lastEnd < 0 || plain(html.slice(lastEnd, at))) groups.push(at);
    lastEnd = at + m[0].length - 2;
  }
  const cardsOnly = groups.map((at, i) => {
    const seg = html.slice(at, groups[i + 1] ?? html.length);
    return CARD_DATE.test(seg) || plain(seg).length < 40;
  });
  for (const [i, at] of groups.entries()) {
    if (plain(html.slice(0, at)) && cardsOnly.slice(i).every(Boolean)) return html.slice(0, at);
  }
  return html;
}

export interface ArticleChange {
  faction: string | null;
  heading: string | null;
  text: string;
}

/** A list of links to other articles ("Read more on the balance update:"), not a change. */
const READ_MORE = /^(?:read more\b|related (?:articles|reading|news|posts)\b|see also\s*:?\s*$|more from\b)/i;

/**
 * An article as changes: each section with the army it is about, by its heading, carried down to subheadings until a
 * general heading ("Core Rules changes") ends that army's part. Leaves out lists of links to other articles and stray
 * share buttons (articleBody already stops at the ones that end the article).
 */
export function articleChanges(sections: Section[]): ArticleChange[] {
  let army: string | null = null;
  const out: ArticleChange[] = [];
  for (const s of sections) {
    const body = s.body.replace(/^\s*Share\s*$/gim, "").trim();
    const named = factionOfHeading(s.heading);
    const readMore = !!s.heading && READ_MORE.test(s.heading);
    if (named) army = named.key;
    else if (readMore || (s.heading && GENERAL_HEADING.test(s.heading))) army = null;
    if (body && !readMore) out.push({ faction: army, heading: s.heading, text: body });
  }
  return out;
}

export interface ArticlesReport {
  listed: number;
  read: string[];
  changed: string[];
  failed: string[];
  skipped?: string;
}

export interface ArticleOptions {
  now?: Date;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

/** One request to the site: our user agent, a timeout, a size cap, and only ever on the site itself. */
async function request(f: typeof fetch, url: string, init: RequestInit = {}): Promise<{ status: number; body: string }> {
  const res = await f(url, {
    ...init,
    headers: { "user-agent": USER_AGENT, accept: "application/json, text/html", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.url && new URL(res.url).host !== new URL(BASE).host) throw new Error(`${new URL(url).pathname} redirected off the site`);
  return { status: res.status, body: await cappedText(res, url, MAX_RESPONSE_BYTES) };
}

const ROWS_PER_INSERT = 8;

/** Reads new and recently edited rules-update articles into rule_changes. */
export async function checkUpdateArticles(query: Query, opts: ArticleOptions = {}): Promise<ArticlesReport> {
  const now = opts.now ?? new Date();
  const f = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const log = opts.log ?? (() => {});
  const report: ArticlesReport = { listed: 0, read: [], changed: [], failed: [] };

  // As RFC 9309: no robots.txt (4xx) means no rules; one we can't read (5xx) means stay away until it can be read.
  const robots = await request(f, `${BASE}/robots.txt`);
  if (robots.status >= 500) throw new Error(`robots.txt returned HTTP ${robots.status}`);
  const rules = robots.status === 200 ? robots.body : "";
  if (!robotsAllows(rules, new URL(NEWS_API).pathname)) return { ...report, skipped: "robots.txt disallows the news listing" };
  const gap = Math.max(1000, crawlDelay(rules) * 1000);
  await sleep(gap);
  const listing = await request(f, NEWS_API, { method: "POST", body: JSON.stringify(LISTING_BODY), headers: { "content-type": "application/json" } });
  if (listing.status !== 200) throw new Error(`news listing returned HTTP ${listing.status}`);
  let json: unknown;
  try {
    json = JSON.parse(listing.body);
  } catch {
    throw new Error(`news listing returned invalid JSON (${listing.body.length} characters)`);
  }
  const articles = relevantArticles(json, now);
  report.listed = articles.length;

  const known = new Map(
    (await query<{ url: string; hash: string; fetched_at: string }>("SELECT url, hash, fetched_at FROM update_articles")).map((r) => [r.url, r]),
  );
  const freshFrom = new Date(now.getTime() - REFRESH_FOR_DAYS * 86400_000).toISOString().slice(0, 10);
  const due = articles.filter((a) => {
    const k = known.get(a.url);
    if (!k) return true;
    if ((a.published ?? "") < freshFrom) return false;
    return now.getTime() - Date.parse(k.fetched_at) >= REFRESH_EVERY_MS;
  });

  for (const a of due.slice(0, MAX_ARTICLES_PER_RUN)) {
    const path = new URL(a.url).pathname;
    if (!robotsAllows(rules, path)) {
      report.failed.push(`${a.title}: robots.txt disallows it`);
      continue;
    }
    try {
      await sleep(gap);
      const page = await request(f, a.url);
      if (page.status !== 200) throw new Error(`HTTP ${page.status}`);
      const changes = articleChanges(sectionsOf(articleBody(page.body)));
      if (!changes.length) throw new Error("no article text found");
      report.read.push(a.title);
      const hash = createHash("sha256").update(JSON.stringify([a.title, changes])).digest("hex");
      const at = now.toISOString();
      if (known.get(a.url)?.hash === hash) {
        await query("UPDATE update_articles SET fetched_at = ?1 WHERE url = ?2", [at, a.url]);
        continue;
      }
      const released = a.published ?? at.slice(0, 10);
      // Rows first: if a write fails part way, the article keeps its old hash and is rewritten next time.
      await query("DELETE FROM rule_changes WHERE source = 'article' AND ref = ?1", [a.url]);
      for (let i = 0; i < changes.length; i += ROWS_PER_INSERT) {
        const rows = changes.slice(i, i + ROWS_PER_INSERT);
        const params = rows.flatMap((c) => [a.url, hash, a.title, a.url, released, c.faction, c.heading, c.text, at]);
        const values = rows.map((_, j) => `('article', ${Array.from({ length: 9 }, (_, k) => `?${j * 9 + k + 1}`).join(", ")})`).join(", ");
        await query(`INSERT INTO rule_changes (source, ref, version, title, url, released, faction, heading, added, created_at) VALUES ${values}`, params);
      }
      await query(
        `INSERT INTO update_articles (url, title, published, hash, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (url) DO UPDATE SET title = excluded.title, published = excluded.published, hash = excluded.hash, fetched_at = excluded.fetched_at`,
        [a.url, a.title, a.published, hash, at],
      );
      report.changed.push(a.title);
      log(`Update article: ${a.title} (${changes.length} section(s))`);
    } catch (err) {
      // The title and the error only: never the page, which is article text.
      report.failed.push(`${a.title}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return report;
}

export function articlesSummary(r: ArticlesReport): string {
  if (r.skipped) return `- Update articles: skipped (${r.skipped})\n`;
  const lines = [`- Update articles: ${r.listed} listed, ${r.read.length} read, ${r.changed.length} new or changed`];
  for (const t of r.changed) lines.push(`  - ${t}`);
  return lines.join("\n") + "\n";
}
