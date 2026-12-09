// Community strategy articles on how the 11th edition Force Dispositions match up (Tabletop Battles, Frontline Gaming,
// Spikey Bits), for /matchup. These are opinion, never rules: they go into their own tables (migrations/0005_community_articles.sql),
// split at their headings for full-text search, and are never embedded, so /rules can't find them and they use none
// of the Workers AI allowance.
//
// The sites run WordPress, so their public REST API lists the articles with their HTML in a few requests. Each source
// is checked at most daily, one request a second (or slower if robots.txt asks), and only if its robots.txt allows the
// API path. Articles are read for search only; answers summarise them in a few sentences and link the article.
//
// Tabletop Battles (Goonhammer until 2026) answers automated requests with a bot check (HTTP 202), so its reviews are
// also summarised by hand in workers/bot/src/matchupNotes.ts; it stays listed here in case it lets us in later.
//
// The index workflow's logs are public: log titles and counts only, never article text.

import { createHash } from "node:crypto";
import { decode } from "./rapidIngress";

export interface CommunitySource {
  /** Stored with each article; stable. */
  id: string;
  /** Shown in answers. */
  name: string;
  /** Site root, no trailing slash. Articles must live under it. */
  base: string;
  /** A WordPress tag slug: every article with this tag. */
  tag?: string;
  /** Or a WordPress search of post titles, keeping only titles that match titleFilter. */
  search?: string;
  titleFilter?: RegExp;
}

const DISPOSITION_TITLE = /\bdispositions?\b/i;

export const SOURCES: CommunitySource[] = [
  { id: "tabletop-battles", name: "Tabletop Battles", base: "https://www.tabletopbattles.com", search: "disposition", titleFilter: DISPOSITION_TITLE },
  { id: "frontline-gaming", name: "Frontline Gaming", base: "https://frontlinegaming.org", search: "disposition", titleFilter: DISPOSITION_TITLE },
  { id: "spikey-bits", name: "Spikey Bits", base: "https://spikeybits.com", search: "disposition", titleFilter: DISPOSITION_TITLE },
];

export const USER_AGENT = "wh40k-rules-bot (+https://github.com/strakerc/wh40k-rules-bot)";
/** Robots.txt groups that apply to us: our own product token, else "*". */
const ROBOTS_TOKEN = "wh40k-rules-bot";
export const CHECK_EVERY_MS = 20 * 3600_000;
/** Articles listed per source; the newest win. */
export const MAX_ARTICLES = 50;
/** Text kept per article and per section. Longer sections are split; anything past the article cap is dropped. */
export const MAX_ARTICLE_CHARS = 60_000;
export const MAX_SECTION_CHARS = 2_500;
/** Shorter sections (a bare "Share this", a caption) are dropped. */
const MIN_SECTION_CHARS = 40;
/** A listing this short after a full one means the site changed, not that most articles went. */
const MAX_REMOVED_SHARE = 0.5;
export const MAX_RESPONSE_BYTES = 5_000_000;
/** The longest Crawl-delay we honour; a site asking for more is read at this pace. */
export const MAX_CRAWL_DELAY_S = 30;

export interface Section {
  heading: string | null;
  body: string;
}

export interface Article {
  url: string;
  source: string;
  sourceName: string;
  title: string;
  published: string | null;
  sections: Section[];
  hash: string;
}

// ---- robots.txt ----

/**
 * Whether robots.txt lets us fetch `path`: the group for our token, else the "*" group; the longest matching Allow or
 * Disallow wins, Allow on a tie (RFC 9309). `*` and `$` in rules are supported.
 */
export function robotsAllows(robots: string, path: string): boolean {
  let best: { allow: boolean; length: number } | null = null;
  for (const r of ourGroups(robots).flatMap((g) => g.rules)) {
    const anchored = r.pattern.endsWith("$");
    const body = anchored ? r.pattern.slice(0, -1) : r.pattern;
    const re = new RegExp(`^${body.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}${anchored ? "$" : ""}`);
    if (!re.test(path)) continue;
    if (!best || r.pattern.length > best.length || (r.pattern.length === best.length && r.allow)) best = { allow: r.allow, length: r.pattern.length };
  }
  return best?.allow ?? true;
}

/** Seconds robots.txt asks us to wait between requests (Crawl-delay, not in RFC 9309 but widely used), if any. */
export function crawlDelay(robots: string): number {
  const delays = ourGroups(robots).map((g) => g.delay).filter((d): d is number => d !== null);
  return delays.length ? Math.min(MAX_CRAWL_DELAY_S, Math.max(...delays)) : 0;
}

interface RobotsGroup {
  agents: string[];
  rules: { allow: boolean; pattern: string }[];
  delay: number | null;
}

/** The robots.txt groups that apply to us: those naming our product token, else the "*" ones. */
function ourGroups(robots: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [], delay: null }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && current) {
      lastWasAgent = false;
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
    } else {
      lastWasAgent = false;
      const seconds = Number(value);
      if (key === "crawl-delay" && current && value && Number.isFinite(seconds) && seconds >= 0) current.delay = seconds;
    }
  }
  const ours = groups.filter((g) => g.agents.includes(ROBOTS_TOKEN));
  return ours.length ? ours : groups.filter((g) => g.agents.includes("*"));
}

// ---- parsing ----

export const text = (html: string) => decode(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").replace(/ ([:,;.!?])/g, "$1").trim();

/** Cuts a long section into parts at sentence ends, each under MAX_SECTION_CHARS. */
function split(body: string): string[] {
  if (body.length <= MAX_SECTION_CHARS) return [body];
  const parts: string[] = [];
  let rest = body;
  while (rest.length > MAX_SECTION_CHARS) {
    const window = rest.slice(0, MAX_SECTION_CHARS);
    const cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("\n"));
    const at = cut > MAX_SECTION_CHARS / 2 ? cut + 1 : MAX_SECTION_CHARS;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** An article's HTML split at its h2-h4 headings, as plain text. Scripts, styles, figures and share boxes are dropped. */
export function sectionsOf(html: string): Section[] {
  const clean = html
    .replace(/<(script|style|svg|noscript|figure|iframe|form|button|aside)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const marked = clean
    .replace(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/gi, (_, inner: string) => `\n\u0001${text(inner)}\n`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|li|div|section|blockquote|ul|ol|tr|table|h[1-6]|dl|dt|dd)\b[^>]*>/gi, "\n");
  const sections: Section[] = [];
  let heading: string | null = null;
  let lines: string[] = [];
  let total = 0;
  const flush = () => {
    const body = lines.join("\n").trim();
    lines = [];
    if (body.length < MIN_SECTION_CHARS) return;
    for (const part of split(body)) {
      if (total >= MAX_ARTICLE_CHARS) return;
      const kept = part.slice(0, MAX_ARTICLE_CHARS - total);
      total += kept.length;
      sections.push({ heading, body: kept });
    }
  };
  for (const raw of marked.split("\n")) {
    if (raw.startsWith("\u0001")) {
      flush();
      heading = raw.slice(1).trim().slice(0, 200) || null;
      continue;
    }
    const t = text(raw);
    if (t) lines.push(t);
  }
  flush();
  return sections;
}

const KEEP_PARAMS = new Set(["p", "page_id"]);

interface WpPost {
  link?: unknown;
  date_gmt?: unknown;
  title?: { rendered?: unknown };
  content?: { rendered?: unknown; protected?: unknown };
}

/** One listed post as an article, or null if it isn't a usable, public article on this source's own site. */
export function toArticle(source: CommunitySource, post: WpPost): Article | null {
  const link = typeof post.link === "string" ? post.link : "";
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const home = new URL(source.base);
  if (url.protocol !== "https:" || url.host !== home.host) return null;
  url.hash = "";
  // Tracking parameters go; a plain-permalink site's post id (?p=123) is the article's address, so it stays.
  for (const key of [...url.searchParams.keys()]) if (!KEEP_PARAMS.has(key)) url.searchParams.delete(key);
  const title = text(typeof post.title?.rendered === "string" ? post.title.rendered : "").slice(0, 300);
  const html = typeof post.content?.rendered === "string" ? post.content.rendered : "";
  if (!title || !html || post.content?.protected === true) return null;
  if (source.titleFilter && !source.titleFilter.test(title)) return null;
  const sections = sectionsOf(html);
  if (!sections.length) return null;
  const date = typeof post.date_gmt === "string" && /^\d{4}-\d{2}-\d{2}/.test(post.date_gmt) ? post.date_gmt.slice(0, 10) : null;
  const joined = [title, ...sections.map((s) => `${s.heading ?? ""}\n${s.body}`)].join("\n\n");
  return {
    url: url.toString(), source: source.id, sourceName: source.name, title, published: date, sections,
    hash: createHash("sha256").update(joined).digest("hex"),
  };
}

// ---- fetching ----

/** Fetches a URL, at least `gapMs` (default a second) after the previous request. */
export type Get = (url: string, gapMs?: number) => Promise<{ status: number; body: string; finalUrl: string }>;

/** A response body as text, refusing to read past `max` bytes. */
export async function cappedText(res: Response, url: string, max: number): Promise<string> {
  if (Number(res.headers.get("content-length") ?? 0) > max) throw new Error(`${url} is larger than ${max} bytes`);
  if (!res.body) return "";
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error(`${url} is larger than ${max} bytes`);
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** One polite request: our user agent, a timeout, a size cap, and at least a second (or `gapMs`) since the last one. */
export function politeGet(get: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Get {
  let last = 0;
  return async (url, gapMs = 1000) => {
    const wait = last + Math.max(1000, gapMs) - Date.now();
    if (last && wait > 0) await sleep(wait);
    last = Date.now();
    const res = await get(url, { headers: { "user-agent": USER_AGENT, accept: "application/json, text/plain" }, signal: AbortSignal.timeout(30_000) });
    return { status: res.status, body: await cappedText(res, url, MAX_RESPONSE_BYTES), finalUrl: res.url || url };
  };
}

const POST_FIELDS = "link,date_gmt,title,content";

/** robots.txt's verdict on a URL of the source's own site, by its path and query. */
type Allowed = (url: string) => boolean;

async function getJson(get: Get, source: CommunitySource, allowed: Allowed, url: string, gapMs: number): Promise<unknown> {
  if (!allowed(url)) throw new Error(`${source.name} robots.txt disallows ${new URL(url).pathname}`);
  const res = await get(url, gapMs);
  // Only ever read this source's own site, even if a request is redirected.
  if (new URL(res.finalUrl).host !== new URL(source.base).host) throw new Error(`${url} redirected off ${source.name}`);
  if (res.status !== 200) throw new Error(`${url} returned HTTP ${res.status}`);
  try {
    return JSON.parse(res.body) as unknown;
  } catch {
    // Never the parser's message: it quotes the body, which is article text, into the public logs.
    throw new Error(`${source.name} returned invalid JSON (${res.body.length} characters)`);
  }
}

/** Posts per listing request: a page of long reviews stays well under MAX_RESPONSE_BYTES. */
export const PAGE_SIZE = 10;

/** The listing URL for a source (without its page number), after looking up its tag's id when it lists by tag. */
async function listingUrl(get: Get, source: CommunitySource, allowed: Allowed, gapMs: number): Promise<string> {
  const api = `${source.base}/wp-json/wp/v2`;
  if (source.tag) {
    const tags = await getJson(get, source, allowed, `${api}/tags?slug=${encodeURIComponent(source.tag)}&_fields=id`, gapMs);
    const id = Array.isArray(tags) ? (tags[0] as { id?: unknown } | undefined)?.id : undefined;
    if (typeof id !== "number") throw new Error(`${source.name} has no tag "${source.tag}"`);
    return `${api}/posts?tags=${id}&per_page=${PAGE_SIZE}&orderby=date&order=desc&_fields=${POST_FIELDS}`;
  }
  if (source.search) {
    // Titles only: a search of whole posts lists every news round-up that mentions a disposition in passing.
    return `${api}/posts?search=${encodeURIComponent(source.search)}&search_columns=post_title&per_page=${PAGE_SIZE}&orderby=date&order=desc&_fields=${POST_FIELDS}`;
  }
  throw new Error(`${source.name} has neither a tag nor a search`);
}

export interface Listing {
  articles: Article[];
  /** The source lists more than MAX_ARTICLES: older articles past the cap were not read, not taken down. */
  truncated: boolean;
}

/** The articles a source lists, newest first, up to MAX_ARTICLES. Throws if robots.txt or the site says no. */
export async function readSource(get: Get, source: CommunitySource): Promise<Listing> {
  const robots = await get(`${source.base}/robots.txt`);
  // RFC 9309: an unreachable robots.txt (5xx) means stay away; a missing one (4xx) means no rules.
  if (robots.status >= 500) throw new Error(`${source.name} robots.txt returned HTTP ${robots.status}`);
  const rules = robots.status === 200 ? robots.body : "";
  const allowed: Allowed = (url) => {
    const u = new URL(url);
    return robotsAllows(rules, u.pathname + u.search);
  };
  const gapMs = crawlDelay(rules) * 1000;
  const listing = await listingUrl(get, source, allowed, gapMs);
  const seen = new Set<string>();
  const articles: Article[] = [];
  let truncated = false;
  for (let page = 1; ; page++) {
    if ((page - 1) * PAGE_SIZE >= MAX_ARTICLES) {
      truncated = true;
      break;
    }
    let posts: unknown;
    try {
      posts = await getJson(get, source, allowed, `${listing}&page=${page}`, gapMs);
    } catch (err) {
      // WordPress answers a page past the last with HTTP 400: the listing ended exactly on a full page.
      if (page > 1 && err instanceof Error && / HTTP 400$/.test(err.message)) break;
      throw err;
    }
    if (!Array.isArray(posts)) throw new Error(`${source.name} returned no article list`);
    for (const p of posts) {
      const a = toArticle(source, p as WpPost);
      if (a && !seen.has(a.url)) {
        seen.add(a.url);
        articles.push(a);
      }
    }
    if (posts.length < PAGE_SIZE) break;
  }
  return { articles, truncated };
}

// ---- storing ----

export interface CommunityStore {
  lastChecked(source: string): Promise<string | null>;
  recordCheck(source: string, at: string, articles: number, error: string | null): Promise<void>;
  /** Inserts or updates an article and its sections; returns true when its text is new or changed. */
  save(article: Article, at: string): Promise<boolean>;
  /**
   * Marks a source's articles not in `keep` as removed (and drops their sections), unless that's more than maxShare of
   * them. With `since`, only articles published on or after it: older ones fell off the end of a capped listing.
   */
  removeOthers(source: string, keep: string[], at: string, maxShare: number, since?: string | null): Promise<number>;
}

export interface CommunityReport {
  checked: { source: string; articles: number; changed: number; removed: number }[];
  skipped: string[];
  failed: string[];
}

export interface CheckOptions {
  get?: Get;
  now?: () => Date;
  force?: boolean;
  sources?: CommunitySource[];
  log?: (line: string) => void;
}

/** Reads each source that is due and records new and changed articles. One source failing never stops the others. */
export async function checkCommunity(store: CommunityStore, opts: CheckOptions = {}): Promise<CommunityReport> {
  const get = opts.get ?? politeGet();
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const report: CommunityReport = { checked: [], skipped: [], failed: [] };
  for (const source of opts.sources ?? SOURCES) {
    const last = await store.lastChecked(source.id);
    if (!opts.force && last && now().getTime() - Date.parse(last) < CHECK_EVERY_MS) {
      report.skipped.push(source.name);
      continue;
    }
    const at = now().toISOString();
    try {
      const { articles, truncated } = await readSource(get, source);
      let changed = 0;
      for (const a of articles) if (await store.save(a, at)) changed++;
      // A capped listing only speaks for the articles as old as its oldest one: anything older wasn't read.
      const dates = articles.map((a) => a.published).filter((d): d is string => !!d).sort();
      const since = truncated ? (dates[0] ?? "9999") : null;
      // An empty listing is a site change or a renamed tag, never "every article was taken down".
      const removed = articles.length ? await store.removeOthers(source.id, articles.map((a) => a.url), at, MAX_REMOVED_SHARE, since) : 0;
      await store.recordCheck(source.id, at, articles.length, articles.length ? null : "listed no articles");
      report.checked.push({ source: source.name, articles: articles.length, changed, removed });
      log(`${source.name}: ${articles.length} articles, ${changed} new or changed, ${removed} removed`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      report.failed.push(`${source.name}: ${message}`);
      // Recorded as checked, so a site that refuses us is asked again tomorrow, not every six hours.
      await store.recordCheck(source.id, at, 0, message.slice(0, 500)).catch(() => {});
    }
  }
  return report;
}

/** Rows per multi-row INSERT: D1 allows 100 bound parameters a statement, and a section row has 5. */
const SECTION_ROWS = 19;

/** The store over D1 through the Cloudflare REST API (indexing/cloudflare.ts's query). */
export function restCommunityStore(cf: { query<Row>(sql: string, params?: unknown[]): Promise<Row[]> }): CommunityStore {
  return {
    async lastChecked(source) {
      const [r] = await cf.query<{ checked_at: string }>("SELECT checked_at FROM community_checks WHERE source = ?1", [source]);
      return r?.checked_at ?? null;
    },

    async recordCheck(source, at, articles, error) {
      await cf.query(
        `INSERT INTO community_checks (source, checked_at, articles, error) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (source) DO UPDATE SET checked_at = excluded.checked_at, articles = excluded.articles, error = excluded.error`,
        [source, at, articles, error],
      );
    },

    async save(a, at) {
      const [prev] = await cf.query<{ hash: string; removed_at: string | null }>("SELECT hash, removed_at FROM community_articles WHERE url = ?1", [a.url]);
      if (prev && prev.hash === a.hash && prev.removed_at === null) {
        await cf.query("UPDATE community_articles SET fetched_at = ?1 WHERE url = ?2", [at, a.url]);
        return false;
      }
      // Sections first: if a write fails part way, the article row still holds the old hash and is rewritten next time.
      await cf.query("DELETE FROM community_sections WHERE url = ?1", [a.url]);
      for (let i = 0; i < a.sections.length; i += SECTION_ROWS) {
        const rows = a.sections.slice(i, i + SECTION_ROWS);
        const params = rows.flatMap((s, j) => [a.url, i + j, a.title, s.heading, s.body]);
        const values = rows.map((_, j) => `(?${j * 5 + 1}, ?${j * 5 + 2}, ?${j * 5 + 3}, ?${j * 5 + 4}, ?${j * 5 + 5})`).join(", ");
        await cf.query(`INSERT INTO community_sections (url, n, title, heading, body) VALUES ${values}`, params);
      }
      await cf.query(
        `INSERT INTO community_articles (url, source, source_name, title, published, hash, fetched_at, removed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)
         ON CONFLICT (url) DO UPDATE SET source = excluded.source, source_name = excluded.source_name, title = excluded.title,
           published = excluded.published, hash = excluded.hash, fetched_at = excluded.fetched_at, removed_at = NULL`,
        [a.url, a.source, a.sourceName, a.title, a.published, a.hash, at],
      );
      return true;
    },

    async removeOthers(source, keep, at, maxShare, since) {
      // Articles with no date can't be placed in a capped listing's window, so only an uncapped one removes them.
      const live = await cf.query<{ url: string }>(
        since
          ? "SELECT url FROM community_articles WHERE source = ?1 AND removed_at IS NULL AND published >= ?2"
          : "SELECT url FROM community_articles WHERE source = ?1 AND removed_at IS NULL",
        since ? [source, since] : [source],
      );
      const kept = new Set(keep);
      const gone = live.map((r) => r.url).filter((u) => !kept.has(u));
      if (gone.length > Math.max(3, live.length * maxShare)) throw new Error(`would remove ${gone.length} of ${live.length} articles; not removing any`);
      for (const url of gone) {
        // Marked removed first: if the delete then fails, save() rewrites the sections when the article comes back.
        await cf.query("UPDATE community_articles SET removed_at = ?1 WHERE url = ?2", [at, url]);
        await cf.query("DELETE FROM community_sections WHERE url = ?1", [url]);
      }
      return gone.length;
    },
  };
}

/** A Markdown summary for the Actions run page. Source names and counts only. */
export function communitySummary(r: CommunityReport): string {
  const parts = [
    ...r.checked.map((c) => `${c.source} ${c.articles} articles (${c.changed} new or changed, ${c.removed} removed)`),
    ...(r.skipped.length ? [`${r.skipped.join(", ")} checked within the last day`] : []),
    ...(r.failed.length ? [`${r.failed.length} failed`] : []),
  ];
  return `- Community matchup articles: ${parts.join("; ") || "no sources"}\n`;
}
