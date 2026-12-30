// Games Workshop's online Core Rules (https://40k-rules.warhammer-community.com/en/core-rules): one page with the whole
// current text. The Core Rules PDF on the downloads page is still the first printing; GW puts errata straight into this
// page instead, along with section 25 (Muster Armies) and the Rules Appendix's entries, which the PDF leaves out.
//
// The page becomes one document (ONLINE_CORE_RULES_DOC) with one "page" per chapter, so the normal indexer chunks and
// embeds it. It is read once a run (robots.txt allows it) and re-indexed only when its text changes. The rules text
// goes to D1 only: never into this repo, its logs or an error message.

import { createHash } from "node:crypto";
import type { Line, PageText, PdfHandle } from "../workers/ingest/src/extract";
import type { IndexDoc } from "../workers/ingest/src/indexer";
import { ONLINE_CORE_RULES_DOC } from "../workers/shared/coreRules";
import { titleCase } from "../workers/shared/heading";
import { MAX_RESPONSE_BYTES, USER_AGENT, cappedText, robotsAllows } from "./community";
import { decode } from "./rapidIngress";
import { SITE } from "./updateLog";

type Query = <Row>(sql: string, params?: unknown[]) => Promise<Row[]>;

export const CORE_RULES_URL = `${SITE}/en/core-rules`;
/** Its rules belong with the downloads' Core Rules: same category, so the same place in the indexing order. */
export const CATEGORY = "core-rules-and-key-downloads";
export const TITLE = "Core Rules";

// Sizes that make the chunker treat headings as headings and everything else as body text.
const SIZE = { heading: 14, body: 10 } as const;

/**
 * What the page has to have before it replaces anything. In December 2026: 26 chapters, about 190 numbered sections, 110
 * appendix entries and 190,000 characters. Far less means the page's layout changed and we no longer read all of it.
 */
export const MIN_CHAPTERS = 25;
export const MIN_SECTIONS = 150;
export const MIN_CHARS = 120_000;

export interface CoreRules {
  /** "v1.7", as the page shows it; null when it doesn't. */
  version: string | null;
  /** One per chapter, numbered as the chapter is ("24. Core Abilities" is page 24). */
  pages: PageText[];
  sections: number;
  chars: number;
  hash: string;
}

const inline = (html: string) => decode(html.replace(/<[^>]*>/g, "")).replace(/[\s\u00a0]+/g, " ").trim();

/** "24.18 - [IGNORES COVER]" → "24.18 [Ignores Cover]". An entry with no title of its own takes its section's. */
function sectionHeading(t: string, parent: string): string {
  const m = /^(\d{2}\.\d{2}(?:\.\d{2})?)(?:\s*[-–—]\s*|\s+|$)(.*)$/.exec(t);
  return m ? `${m[1]} ${titleCase(m[2]!) || parent.replace(/^[\d.]+\s+/, "")}`.trim() : t;
}
const NUMBERED = /^\d{2}\.\d{2}(?:\.\d{2})?(?:\s|$)/;
/** An appendix entry, under the section it explains: "05.02.01 Multiple Toughness Characteristics". */
const ENTRY = /^\d{2}\.\d{2}\.\d{2}(?:\s|$)/;
/** A line that is only a bold, all-capitals title ("SELECT ENHANCEMENTS"): a step or part of the section it is in. */
const PART_TITLE = /^[^a-z]*[A-Z]{3}[^a-z]*$/;
const PART = /^(?:faqs?|errata)$/i;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A table as lines that read on their own. The page marks a data table's column names with <thead>: each row becomes
 * "STRIKE FORCE: Points Total: 2000; Enhancement Limit: 4". Without one, a row's cells are joined ("Strength is EQUAL to the
 * Toughness: 4+"). A row with one cell, or with lists in it, is a box of text (a stratagem's WHEN) and stays as it was.
 */
function tableLines(table: string): string {
  const cells = (html: string) => [...html.matchAll(/<(t[dh])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((c) => c[2]!);
  const head = cells(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i.exec(table)?.[1] ?? "").map(inline);
  return table.replace(/<thead\b[\s\S]*?<\/thead>/gi, "").replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_, row: string) => {
    const raw = cells(row);
    if (raw.length < 2 || raw.some((c) => /<(?:li|div)\b/i.test(c))) return `\n${row}\n`;
    const values = raw.map(inline);
    const named = head.length === values.length ? values.map((v, i) => (i && head[i] ? `${head[i]}: ${v}` : v)) : values;
    return `\n${escapeHtml(`${named[0]}: ${named.slice(1).join(head.length === values.length ? "; " : ", ")}`)}\n`;
  });
}

/** Reads the page into chapters. Null when it has no chapters at all; see problemWith for a page that has too little. */
export function parseCoreRules(html: string): CoreRules | null {
  const start = html.search(/<main\b/i);
  const end = html.search(/<\/main>/i);
  if (start < 0 || end < start) return null;
  let body = html
    .slice(start, end)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|svg|noscript|button|nav|select|caption)\b[\s\S]*?<\/\1>/gi, "");
  const version = /<h2\b[^>]*>\s*(v\d+(?:\.\d+)*)\s*<\/h2>/i.exec(body)?.[1] ?? null;

  body = body
    .replace(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => `\n\u0001${level}${inline(inner)}\n`)
    // An FAQ or erratum: <span><div id="…">question or title</div></span><span>answer or new wording</span>.
    .replace(/<span\b[^>]*>\s*<div\b[^>]*\bid="[^"]*"[^>]*>((?:(?!<\/?div\b)[\s\S])*?)<\/div>\s*<\/span>/gi, (_, inner: string) => `\n\u0002${inline(inner)}\n\u0003`)
    .replace(/<table\b[^>]*>(?:(?!<table\b)[\s\S])*?<\/table>/gi, (t) => tableLines(t))
    .replace(/(^|\n|>)[^\S\n]*<b\b[^>]*>([^<\n]{3,80})<\/b>[^\S\n]*(?=\n|<\/?div\b)/gi, (m, before: string, inner: string) =>
      PART_TITLE.test(inline(inner)) ? `${before}\n\u00014${inline(inner)}\n` : m)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/?(?:p|div|li|ul|ol|table|thead|tbody|tr|td|th)\b[^>]*>/gi, "\n");

  const pages: PageText[] = [];
  let sections = 0;
  let lines: Line[] = [];
  let heading: string | null = null; // written out once text follows it
  let section = ""; // the heading in force: a numbered one, a chapter's name or an unnumbered rule's
  let parent = ""; // the section an appendix entry belongs to: "05.02 Wound Rolls" for 05.02.01
  let faq = false;
  let answer = false; // the next text is an FAQ's answer
  const setHeading = (h: string) => {
    heading = h;
  };
  const add = (t: string) => {
    if (heading) {
      // A stratagem's cost goes in its heading, as the PDF prints it: "15.08 Fire Overwatch 1CP".
      const cost = heading === parent ? /^COST: (\d+) ?CP$/.exec(t)?.[1] : undefined;
      if (cost) heading += ` ${cost}CP`;
      lines.push({ text: heading, size: SIZE.heading });
      heading = null;
    }
    lines.push({ text: t, size: SIZE.body });
  };

  for (const raw of body.split("\n")) {
    if (raw.startsWith("\u0001")) {
      const level = raw[1]!;
      const t = raw.slice(2).trim();
      if (!t) continue;
      answer = false;
      if (level === "1") {
        const chapter = /^(\d{1,2})\.\s+(.+)$/.exec(t);
        // The page's own title comes before any chapter; the universal updates come last, without a number.
        if (!chapter && !pages.length) continue;
        lines = [];
        pages.push({ page: chapter ? Number(chapter[1]) : pages.at(-1)!.page + 1, lines });
        section = parent = chapter ? chapter[2]! : t;
        faq = false;
        setHeading(section);
        continue;
      }
      if (!pages.length) continue;
      if (level === "4") {
        if (!faq) setHeading(`${section}: ${titleCase(t)}`);
        else add(t);
      } else if (PART.test(t)) {
        faq = /^faq/i.test(t);
        // A section's FAQs and errata come after all of its appendix entries, and are about the section.
        setHeading(`${parent}: ${faq ? "FAQs" : "Errata"}`);
      } else {
        const h = sectionHeading(t, parent);
        faq = false;
        if (NUMBERED.test(h)) {
          sections++;
          section = h;
          if (!ENTRY.test(h)) parent = h;
        } else {
          // The universal updates' rules keep that name, which says what they are; a chapter's name is repeated over its opening.
          section = parent = /^universal rules updates/i.test(parent) ? `Universal Rules Updates: ${t}` : t;
        }
        setHeading(section);
      }
      continue;
    }
    if (!pages.length) continue;
    if (raw.startsWith("\u0002")) {
      const t = raw.slice(1).trim();
      answer = faq;
      if (t) add(faq ? `Q: ${t}` : t);
      continue;
    }
    const t = inline(raw.replace("\u0003", ""));
    if (!t || t === "•") continue;
    add(answer ? `A: ${t}` : t);
    answer = false;
  }
  if (!pages.length) return null;
  const chars = pages.reduce((n, p) => n + p.lines.reduce((m, l) => m + l.text.length, 0), 0);
  return { version, pages, sections, chars, hash: createHash("sha256").update(JSON.stringify(pages)).digest("hex") };
}

/** Why a page can't be the whole Core Rules, or null when it can. Counts only: the text never goes into a log. */
export function problemWith(r: CoreRules): string | null {
  const has = (n: number) => r.pages.some((p) => p.page === n && p.lines.length > 0);
  const missing = Array.from({ length: 25 }, (_, i) => i + 1).filter((n) => !has(n));
  if (r.pages.length < MIN_CHAPTERS || missing.length) return `only ${r.pages.length} chapters${missing.length ? ` (none for ${missing.join(", ")})` : ""}`;
  if (new Set(r.pages.map((p) => p.page)).size !== r.pages.length) return "two chapters with one number";
  if (r.sections < MIN_SECTIONS) return `only ${r.sections} numbered sections`;
  if (r.chars < MIN_CHARS) return `only ${r.chars} characters`;
  return null;
}

export const versionFor = (r: CoreRules) => `gw-core-rules-${r.hash.slice(0, 16)}`;

export interface CoreRulesReport {
  version: string | null;
  sections: number;
  changed: boolean;
  skipped?: string;
}

type Fetch = typeof fetch;

/** Reads the page, politely and only from the rules site. Null when robots.txt says no. */
export async function fetchCoreRules(f: Fetch = fetch): Promise<CoreRules | null> {
  const get = async (url: string) => {
    const res = await f(url, { headers: { "user-agent": USER_AGENT, accept: "text/html, text/plain" }, signal: AbortSignal.timeout(30_000) });
    if (res.url && new URL(res.url).origin !== SITE) throw new Error(`${new URL(url).pathname} redirected off the site`);
    return { status: res.status, body: await cappedText(res, url, MAX_RESPONSE_BYTES) };
  };
  const robots = await get(`${SITE}/robots.txt`);
  if (robots.status >= 500) throw new Error(`robots.txt returned HTTP ${robots.status}`);
  if (!robotsAllows(robots.status === 200 ? robots.body : "", new URL(CORE_RULES_URL).pathname)) return null;
  const page = await get(CORE_RULES_URL);
  if (page.status !== 200) throw new Error(`the online Core Rules returned HTTP ${page.status}`);
  const rules = parseCoreRules(page.body);
  const problem = rules ? problemWith(rules) : "no chapters";
  if (!rules || problem) throw new Error(`the online Core Rules page doesn't look whole: ${problem}; keeping the copy we have`);
  return rules;
}

/**
 * Checks the page and records it as a document, for the indexer to pick up when its text is new. Its date is the day
 * GW released the rules version it shows (from the update log), or the day we first saw the text when that isn't known.
 */
export async function checkCoreRules(query: Query, opts: { fetch?: Fetch; now?: Date } = {}): Promise<{ report: CoreRulesReport; rules: CoreRules | null }> {
  const rules = await fetchCoreRules(opts.fetch);
  if (!rules) return { report: { version: null, sections: 0, changed: false, skipped: "robots.txt disallows the page" }, rules: null };
  const now = (opts.now ?? new Date()).toISOString();
  const file = versionFor(rules);
  const [prev] = await query<{ file: string; last_updated: string | null; removed_at: string | null }>(
    "SELECT file, last_updated, removed_at FROM documents WHERE object_id = ?1", [ONLINE_CORE_RULES_DOC]);
  const [release] = rules.version
    ? await query<{ released: string }>("SELECT released FROM update_log_versions WHERE version = ?1", [rules.version])
    : [];
  const seen = prev?.file === file && prev.last_updated ? prev.last_updated : now.slice(0, 10);
  await query(
    `INSERT INTO documents (object_id, title, slug, category, file, url, file_size, created_at, last_updated, r2_key, sha256, fetched_at, removed_at)
     VALUES (?1, ?2, 'core-rules-online', ?3, ?4, ?5, NULL, ?6, ?6, '', ?7, ?8, NULL)
     ON CONFLICT (object_id) DO UPDATE SET title = excluded.title, slug = excluded.slug, category = excluded.category, file = excluded.file,
       url = excluded.url, last_updated = excluded.last_updated, sha256 = excluded.sha256, fetched_at = excluded.fetched_at, removed_at = NULL`,
    [ONLINE_CORE_RULES_DOC, TITLE, CATEGORY, file, CORE_RULES_URL, release?.released ?? seen, rules.hash, now],
  );
  return { report: { version: rules.version, sections: rules.sections, changed: !prev || prev.file !== file || prev.removed_at !== null }, rules };
}

/** Opens the document for the indexer: this run's copy, else a fresh one, and only if it is the version on record. */
export function coreRulesLoader(checked: CoreRules | null, f?: Fetch): (doc: Pick<IndexDoc, "file">) => Promise<PdfHandle> {
  let rules = checked;
  return async (doc) => {
    rules ??= await fetchCoreRules(f);
    if (!rules || versionFor(rules) !== doc.file) throw new Error("The online Core Rules changed since they were last checked; they are picked up after the next check");
    const { pages } = rules;
    return {
      numPages: pages.length,
      // The indexer asks for the first page to the last; each keeps its chapter's number, which its chunk ids carry.
      page: async (n) => pages[n - 1]!,
      close: async () => {},
    };
  };
}

export function coreRulesSummary(r: CoreRulesReport): string {
  if (r.skipped) return `- Online Core Rules: skipped (${r.skipped})\n`;
  return `- Online Core Rules: ${r.version ?? "no version shown"}, ${r.sections} sections, ${r.changed ? "new or changed" : "unchanged"}\n`;
}
