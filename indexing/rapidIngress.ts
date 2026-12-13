// Mission summaries from Rapid Ingress (rapidingress.com/40k-missions): the primary missions,
// their matchups and layouts, and the secondary missions. Games Workshop's mission deck isn't
// among the free downloads, so this is the only mission source the bot has.
//
// Each card page becomes one "document" (category rapid-ingress) with a single page, so the
// normal indexer chunks and embeds it. Pages are checked at most once a day, one request a
// second, and only re-indexed when their text changes. The site says it is a summary, not the
// card text, so the bot cites it as a "Rapid Ingress summary" with a link.

import { createHash } from "node:crypto";
import type { Line, PageText, PdfHandle } from "../workers/ingest/src/extract";

export const CATEGORY = "rapid-ingress";
export const BASE = "https://rapidingress.com";
const HUB = `${BASE}/40k-missions`;
const USER_AGENT = "wh40k-rules-bot (+https://github.com/strakerc/wh40k-rules-bot)";
/** Check again after this long; the site changes with each mission-deck update, a few times a year. */
export const CHECK_EVERY_MS = 20 * 3600_000;

// Sizes that make the chunker treat h1-h3 as headings and everything else as body text.
const SIZE = { h1: 24, h2: 18, h3: 14, body: 10 } as const;

export interface Card {
  slug: string;
  url: string;
  title: string;
  lines: Line[];
  text: string;
  hash: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", middot: "·", hellip: "…", shy: "" };

export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const text = (html: string) =>
  decode(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").replace(/ ([:,;])/g, "$1").trim();

/** Card page slugs linked from the missions hub, in page order. */
export function cardSlugs(hubHtml: string): string[] {
  const slugs = [...hubHtml.matchAll(/href="\/40k-missions\/([a-z0-9-]+)"/g)].map((m) => m[1]!);
  return [...new Set(slugs)];
}

/**
 * Turns a card page into lines with heading sizes. Returns null for a page with no
 * mission card on it (the hub pages for each primary mission family, say).
 */
export function parseCard(slug: string, html: string): Card | null {
  const start = html.indexOf("<h1");
  // A card page has one card; the page for a whole primary family shows all five and repeats them.
  const decks = (html.match(/<article\b[^>]*\bdata-deck=/g) ?? []).length;
  if (start < 0 || !/<article\b/.test(html) || decks > 2) return null;
  let body = html.slice(start);
  const end = body.search(/<footer\b|This is a summary, not the card text/);
  if (end > 0) body = body.slice(0, end);
  body = body.replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, "");

  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(body);
  const name = text(h1?.[1]?.replace(/<small[\s\S]*$/, "") ?? "");
  const sub = text(/<small[^>]*>([\s\S]*?)<\/small>/.exec(h1?.[1] ?? "")?.[1] ?? "");
  if (!name) return null;
  const title = `Rapid Ingress summary: ${name}${sub ? ` (${sub})` : ""}`;
  body = body.slice((h1?.index ?? 0) + (h1?.[0].length ?? 0));

  // Drop the "Other ... cards" link lists: they only repeat names.
  body = body.replace(/<h2[^>]*>\s*Other [\s\S]*?(?=<h2\b|$)/gi, "");

  const marked = body
    .replace(/<h([23])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => `\n\u0001${level}${text(inner)}\n`)
    .replace(/<\/dt>\s*<dd[^>]*>/gi, ": ")
    .replace(/<\/small>\s*<\/span>\s*(<p[^>]*>)?/gi, "</small>: ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|li|div|section|article|header|dl|dt|dd|ul|ol|tr|table|h[1-6])\b[^>]*>/gi, "\n");

  // A subheading carries its section's name ("How to play it: Game plan"), since citations
  // show only the heading. A section heading is written out only if text follows it directly.
  const lines: Line[] = [{ text: name, size: SIZE.h1 }];
  let section: string | null = null;
  let sectionShown = true;
  for (const raw of marked.split("\n")) {
    if (raw.startsWith("\u0001")) {
      const t = raw.slice(2).trim();
      // The card repeats its name as a heading under the title; once is enough.
      if (!t || t === name) continue;
      if (raw[1] === "2") {
        section = t;
        sectionShown = false;
      } else {
        lines.push({ text: section ? `${section}: ${t}` : t, size: SIZE.h3 });
        sectionShown = true;
      }
      continue;
    }
    const t = text(raw);
    if (!t) continue;
    if (!sectionShown && section) lines.push({ text: section, size: SIZE.h2 });
    sectionShown = true;
    lines.push({ text: t, size: SIZE.body });
  }
  const joined = lines.map((l) => l.text).join("\n");
  return { slug, url: `${HUB}/${slug}`, title, lines, text: joined, hash: createHash("sha256").update(joined).digest("hex") };
}

/** A one-page "PDF" over a parsed card, for the indexer. */
export function cardHandle(card: Card): PdfHandle {
  const page: PageText = { page: 1, lines: card.lines };
  return { numPages: 1, page: async () => page, close: async () => {} };
}

export const objectIdFor = (slug: string) => `ri::${slug}`;
/** The "file" of a card: changes whenever its text does, so the indexer replaces it. */
export const versionFor = (card: Card) => `rapid-ingress-${card.slug}-${card.hash.slice(0, 12)}`;

export interface CardStore {
  lastChecked(): Promise<string | null>;
  /** Inserts or updates a card's document row; returns true when its text changed. */
  save(card: Card, now: string): Promise<boolean>;
  /** Marks cards no longer linked from the hub as removed, unless that would remove more than maxShare of them. */
  removeOthers(keepIds: string[], now: string, maxShare: number): Promise<number>;
}

export interface CheckOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  log?: (line: string) => void;
  force?: boolean;
}

export interface CheckReport {
  checked: number;
  changed: string[];
  failed: string[];
  removed: number;
  skipped: boolean;
}

/** One polite request: our user agent, a timeout, and at least a second since the last one. */
export function politeFetcher(get: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let last = 0;
  return async (url: string): Promise<string> => {
    const wait = last + 1000 - Date.now();
    if (last && wait > 0) await sleep(wait);
    last = Date.now();
    const res = await get(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
    // Only ever quote rapidingress.com, even if a page redirects elsewhere.
    if (res.url && !res.url.startsWith(`${BASE}/`)) throw new Error(`${url} redirected off Rapid Ingress`);
    return res.text();
  };
}

/** Removing more than this share of live cards at once looks like a site change, not a real update. */
const MAX_REMOVED_SHARE = 0.2;

/**
 * Reads the hub and every card page, and records new and changed cards. Returns the
 * cards it read, so the indexer can use them without fetching again. A page that fails
 * is reported and left as it was; removals only happen after a clean, plausible check.
 */
export async function checkRapidIngress(store: CardStore, opts: CheckOptions = {}): Promise<{ report: CheckReport; cards: Map<string, Card> }> {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const page = politeFetcher(opts.fetch, opts.sleep);
  const cards = new Map<string, Card>();
  const report: CheckReport = { checked: 0, changed: [], failed: [], removed: 0, skipped: false };

  const last = await store.lastChecked();
  if (!opts.force && last && now().getTime() - Date.parse(last) < CHECK_EVERY_MS) {
    report.skipped = true;
    return { report, cards };
  }

  const slugs = cardSlugs(await page(HUB));
  // An empty or tiny hub means the site changed; don't take it as "every card was removed".
  if (slugs.length < 10) throw new Error(`Rapid Ingress hub lists only ${slugs.length} cards; skipping`);
  const at = now().toISOString();
  for (const slug of slugs) {
    try {
      const card = parseCard(slug, await page(`${HUB}/${slug}`));
      if (!card) continue;
      report.checked++;
      cards.set(objectIdFor(slug), card);
      if (await store.save(card, at)) report.changed.push(card.title);
    } catch (err) {
      report.failed.push(`${slug}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!report.failed.length && cards.size >= 10) {
    try {
      report.removed = await store.removeOthers([...cards.keys()], at, MAX_REMOVED_SHARE);
    } catch (err) {
      report.failed.push(err instanceof Error ? err.message : String(err));
    }
  }
  log(`Rapid Ingress: ${report.checked} cards checked, ${report.changed.length} new or changed, ${report.failed.length} failed, ${report.removed} removed`);
  return { report, cards };
}

/**
 * Opens a card for the indexer: the copy read by this run's check, or (to resume a card
 * left from an earlier run) a polite fresh fetch, used only if its text is still the
 * version on record. Otherwise the next check records the new version first.
 */
export function cardLoader(cards: Map<string, Card>, get?: typeof fetch): (doc: { objectId: string; url: string; file: string }) => Promise<PdfHandle> {
  const page = politeFetcher(get);
  return async (doc) => {
    let card = cards.get(doc.objectId);
    if (!card) {
      if (!doc.url.startsWith(`${HUB}/`)) throw new Error("Not a Rapid Ingress mission page");
      card = parseCard(doc.url.slice(HUB.length + 1), await page(doc.url)) ?? undefined;
      if (!card) throw new Error("Rapid Ingress page has no mission card");
      cards.set(doc.objectId, card);
    }
    if (versionFor(card) !== doc.file) throw new Error("Rapid Ingress page changed since it was last checked; it is picked up after the next check");
    return cardHandle(card);
  };
}
