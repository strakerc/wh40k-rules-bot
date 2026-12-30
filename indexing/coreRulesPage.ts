// Games Workshop's online Core Rules (https://40k-rules.warhammer-community.com/en/core-rules): one page with the whole
// current text. The Core Rules PDF on the downloads page is still the first printing; GW puts errata straight into this
// page instead, along with section 25 (Muster Armies) and the Rules Appendix's entries, which the PDF leaves out.
//
// The page becomes one document (ONLINE_CORE_RULES_DOC) with one "page" per chapter, so the normal indexer chunks and
// embeds it. It is read once a run (robots.txt allows it) and re-indexed only when its text changes. The rules text
// goes to D1 only: never into this repo, its logs or an error message.

import { createHash } from "node:crypto";
import { DEFAULT_CHUNK_OPTIONS, bodySize, chunkPages } from "../workers/ingest/src/chunk";
import { MAX_ATTEMPTS } from "../workers/ingest/src/indexer";
import type { Line, PageText, PdfHandle } from "../workers/ingest/src/extract";
import type { IndexDoc } from "../workers/ingest/src/indexer";
import { ONLINE_CORE_RULES_DOC, coreRulesFile } from "../workers/shared/coreRules";
import { cleanPdfText, titleCase } from "../workers/shared/heading";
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

const inline = (html: string) => decode(html.replace(/<(?:br|\/?(?:p|div|li|ul|ol|table|tr|t[dh]))\b[^>]*>/gi, " ").replace(/<[^>]*>/g, "")).replace(/[\s\u00a0]+/g, " ").trim();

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
/** A line that ends a sentence, or is a list's own: a bold title can follow it. */
const ENDED = /^$|^•|[.!?)*"'”’]$/;

/** Most characters the chunker takes for a heading (chunk.ts isHeading). */
const MAX_HEADING = 90;
/** A heading the chunker will take: a long section's title is cut, not the part's name after it ("…: FAQs"). */
function fitHeading(section: string, part = ""): string {
  const cut = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t);
  if (!part) return cut(section, MAX_HEADING);
  const rest = `: ${cut(part, MAX_HEADING - 2 - Math.min(section.length, 24))}`;
  return `${cut(section, MAX_HEADING - rest.length)}${rest}`;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A table as lines that read on their own. The page marks a data table's column names with <thead>: each row becomes
 * "STRIKE FORCE: Points Total: 2000; Enhancement Limit: 4". Without one, a row's cells are joined ("Strength is EQUAL to the
 * Toughness: 4+"). A row with one cell, or with lists in it, is a box of text (a stratagem's WHEN) and stays as it was.
 * A merged cell counts for every row and column it covers. Column names that don't fit some row, and rows above them, are written out as lines, so no number loses its meaning.
 */
function tableLines(table: string): string {
  const covered: { html: string; rows: number }[] = []; // by column: a cell merged down over the rows to come
  const cells = (html: string) => {
    const out: string[] = [];
    const fromAbove = () => {
      for (let above = covered[out.length]; above?.rows; above = covered[out.length]) {
        above.rows--;
        out.push(above.html);
      }
    };
    for (const [, , attrs, inner] of html.matchAll(/<(t[dh])\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      fromAbove();
      const span = (name: string) => Math.min(Number(new RegExp(`\\b${name}="?(\\d+)`, "i").exec(attrs!)?.[1] ?? 1) || 1, 50);
      const rows = span("rowspan") - 1;
      for (let n = span("colspan"); n > 0; n--) {
        covered[out.length] = { html: inner!, rows };
        out.push(inner!);
      }
    }
    fromAbove();
    return out.length > 1 && out.every((c) => c === out[0]) && /\bcolspan=/i.test(html) ? [out[0]!] : out;
  };
  const headRows = [...(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i.exec(table)?.[1] ?? "").matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => cells(r[1]!).map(inline));
  const head = headRows.at(-1) ?? [];
  let fits = true;
  const rows = table.replace(/<thead\b[\s\S]*?<\/thead>/gi, "").replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_, row: string) => {
    const raw = cells(row);
    if (raw.length !== head.length) fits = false;
    if (raw.length < 2 || raw.some((c) => /<li\b/i.test(c))) {
      fits = false;
      return `\n${raw.filter((c, i) => c !== raw[i - 1]).join("\n")}\n`;
    }
    const values = raw.map(inline);
    const named = head.length === values.length ? values.map((v, i) => (i && head[i] ? `${head[i]}: ${v}` : v)) : values;
    return `\n${escapeHtml(`${named[0]}: ${named.slice(1).join(head.length === values.length ? "; " : ", ")}`)}\n`;
  });
  const lead = (fits ? headRows.slice(0, -1) : headRows).map((r) => r.filter(Boolean).join(" | ")).filter(Boolean);
  return `${lead.map((l) => `\n${escapeHtml(l)}`).join("")}\n${rows}`;
}

/**
 * Keeps each FAQ and erratum in one chunk, so an answer is never found without its question: where the chunker would
 * split one, its heading is written again in front of it. `starts` holds the first line of each.
 */
function keepItemsWhole(lines: Line[], starts: Set<Line>): Line[] {
  const out: Line[] = [];
  let heading: Line | null = null;
  let used = 0; // characters under the heading so far, counted as the chunker does
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.size === SIZE.heading) {
      heading = line;
      used = 0;
    } else if (starts.has(line) && used && heading) {
      let size = 0;
      for (let j = i; j < lines.length && lines[j]!.size !== SIZE.heading && (j === i || !starts.has(lines[j]!)); j++) size += lines[j]!.text.length + 1;
      if (used + size > DEFAULT_CHUNK_OPTIONS.maxChars) {
        out.push({ ...heading });
        used = 0;
      }
    }
    if (line.size !== SIZE.heading) used += line.text.length + 1;
    out.push(line);
  }
  return out;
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
    // A heading inside a table is a cell's text, not a section.
    .replace(/<table\b[^>]*>(?:(?!<table\b)[\s\S])*?<\/table>/gi, (t) => t.replace(/<\/?h[1-6]\b[^>]*>/gi, " "))
    .replace(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => `\n\u0001${level}${inline(inner)}\n`)
    // An FAQ or erratum: <span><div id="…">question or title</div></span><span>answer or new wording</span>.
    .replace(/<span\b[^>]*>\s*<div\b[^>]*\bid="[^"]*"[^>]*>((?:(?!<\/?div\b)[\s\S])*?)<\/div>\s*<\/span>/gi, (_, inner: string) => `\n\u0002${inline(inner)}\n\u0003`)
    .replace(/<table\b[^>]*>(?:(?!<table\b)[\s\S])*?<\/table>/gi, (t) => tableLines(t))
    .replace(/(^|\n|<(?:br|\/?(?:p|div|li|ul|ol|table|td))\b[^>]*>)[^\S\n]*<b\b[^>]*>([^<\n]{3,80})<\/b>[^\S\n]*(?=\n|<\/?div\b)/gi, (m, before: string, inner: string) =>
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
  let universal = false; // in the universal updates' chapter
  let faq = false;
  let quoted = false; // in an FAQ or errata part: a bold title there belongs to the wording it quotes
  const starts = new Set<Line>(); // the first line of each FAQ and erratum
  let answer = false; // the next text is an FAQ's answer
  let title: string | null = null; // a bold title waiting for its text
  let inList = false; // the last line was one of a list's bold lines
  const setHeading = (h: string, part?: string) => {
    heading = fitHeading(h, part);
  };
  const add = (t: string) => {
    if (title !== null && /^[a-z]/.test(t)) keepTitle(); // the sentence goes on: "INFANTRY / unit."
    if (heading) {
      // A stratagem's cost goes in its heading, as the PDF prints it: "15.08 Fire Overwatch 1CP".
      const cost = heading === parent ? /^COST: (\d+) ?CP$/.exec(t)?.[1] : undefined;
      if (cost) heading += ` ${cost}CP`;
      lines.push({ text: heading, size: SIZE.heading });
      heading = null;
    }
    lines.push({ text: t, size: SIZE.body });
    title = null;
    inList = false;
  };
  // Bold words with nothing under them were no title but text, such as a keyword on its own line.
  const keepTitle = () => {
    if (title === null) return;
    setHeading(section);
    add(title);
  };

  for (const raw of body.split("\n")) {
    if (raw.startsWith("\u0001")) {
      const level = raw[1]!;
      const t = raw.slice(2).trim();
      if (!t) continue;
      answer = false;
      // One of several bold lines in a row, or one the text before leads up to, is part of that text: "Pick: / CAVALRY / MONSTER".
      const listed = title !== null || inList || (heading === null && !ENDED.test(cleanPdfText(lines.at(-1)?.text ?? "")));
      keepTitle();
      if (level === "1") {
        const chapter = /^(\d{1,2})\.\s+(.+)$/.exec(t);
        // The page's own title comes before any chapter; the universal updates come last, without a number.
        if (!chapter && !pages.length) continue;
        lines = [];
        pages.push({ page: chapter ? Number(chapter[1]) : pages.at(-1)!.page + 1, lines });
        section = parent = chapter ? chapter[2]! : t;
        universal = /^universal rules updates/i.test(section);
        faq = quoted = false;
        setHeading(section);
        continue;
      }
      if (!pages.length) continue;
      if (level === "4") {
        if (quoted || listed) {
          add(t);
          inList = true;
        }
        else {
          setHeading(section, titleCase(t));
          title = t;
        }
      } else if (PART.test(t)) {
        faq = /^faq/i.test(t);
        quoted = true;
        // A section's FAQs and errata come after all of its appendix entries, and are about the section.
        setHeading(parent, faq ? "FAQs" : "Errata");
      } else {
        const h = sectionHeading(t, parent);
        faq = quoted = false;
        if (NUMBERED.test(h)) sections++;
        if (universal) {
          // The universal updates' rules keep that name, which says what they are.
          section = parent = `Universal Rules Updates: ${h}`;
        } else if (NUMBERED.test(h)) {
          section = h;
          if (!ENTRY.test(h)) parent = h;
        } else if (NUMBERED.test(parent)) {
          section = parent;
          setHeading(parent, t); // a part of the numbered section it is in
          continue;
        } else {
          section = parent = t; // a chapter's name is repeated over its opening
        }
        const [name, rule] = /^(Universal Rules Updates): (.+)$/.exec(section)?.slice(1) ?? [section];
        setHeading(name!, rule);
      }
      continue;
    }
    if (!pages.length) continue;
    if (raw.startsWith("\u0002")) {
      const t = raw.slice(1).trim();
      answer = faq;
      if (t) {
        add(faq ? `Q: ${t}` : t);
        starts.add(lines.at(-1)!);
      }
      continue;
    }
    const t = inline(raw.replace("\u0003", ""));
    if (!t || t === "•") continue;
    add(answer ? `A: ${t}` : t);
    answer = false;
  }
  if (!pages.length) return null;
  keepTitle();
  for (const p of pages) p.lines = keepItemsWhole(p.lines, starts);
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

export const versionFor = (r: CoreRules) => coreRulesFile(r.version, r.hash);

export interface CoreRulesReport {
  version: string | null;
  sections: number;
  changed: boolean;
  /** Its text is new, but today's embeddings can't hold all of it: the copy we have stays until a run that can. */
  waiting?: boolean;
  /** Indexing this text failed MAX_ATTEMPTS times, so it is left alone until the page changes again (or FORCE). */
  gaveUp?: boolean;
  skipped?: string;
}

type Fetch = typeof fetch;
/** True when it put the version before back. */
export type Undo = () => Promise<boolean>;
/** Deletes chunks and their vectors. */
type Remove = (ids: string[]) => Promise<void>;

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

/** For when the version before is about to be deleted, its vectors first: from then on it can't be put back. */
export async function forgetPrevious(query: Query): Promise<void> {
  await query("DELETE FROM document_versions WHERE object_id = ?1", [ONLINE_CORE_RULES_DOC]);
}

interface Finished {
  file: string;
  last_updated: string | null;
  sha256: string;
  fetched_at: string;
}
const CHUNKS = "chunks:";

/**
 * Puts a finished version back in use, noting which text failed how often, and clears away what was indexed of that text.
 * False when some of the version's chunks are gone: then going on with the new one is all there is.
 */
async function putBack(query: Query, v: Finished, chunks: number, failed: { attempts: number; file: string }, now: string, remove: Remove): Promise<boolean> {
  const [left] = await query<{ n: number }>("SELECT COUNT(*) AS n FROM chunks WHERE doc_id = ?1 AND doc_version = ?2", [ONLINE_CORE_RULES_DOC, v.file]);
  if (!chunks || (left?.n ?? 0) < chunks) return false;
  await query("UPDATE documents SET file = ?1, last_updated = ?2, sha256 = ?3, fetched_at = ?4 WHERE object_id = ?5",
    [v.file, v.last_updated, v.sha256, v.fetched_at, ONLINE_CORE_RULES_DOC]);
  await query(
    `INSERT INTO index_jobs (object_id, file, status, chunks, updated_at, attempts, error) VALUES (?1, ?2, 'done', ?3, ?4, ?5, ?6)
     ON CONFLICT (object_id) DO UPDATE SET file = excluded.file, status = 'done', chunks = excluded.chunks, attempts = excluded.attempts,
       error = excluded.error, updated_at = excluded.updated_at`,
    [ONLINE_CORE_RULES_DOC, v.file, chunks, now, failed.attempts, failed.file]);
  if (failed.file !== v.file) {
    const rows = await query<{ id: string }>("SELECT id FROM chunks WHERE doc_id = ?1 AND doc_version = ?2", [ONLINE_CORE_RULES_DOC, failed.file]);
    if (rows.length) await remove(rows.map((r) => r.id));
  }
  return true;
}

/** Puts back the version a killed run took out of use, if the one that was to replace it isn't done. Being killed counts as a failure. */
async function recover(query: Query, now: string, remove: Remove): Promise<void> {
  const [v] = await query<Finished & { r2_key: string; next: string }>(
    `SELECT v.file, v.last_updated, v.sha256, v.fetched_at, v.r2_key, d.file AS next FROM document_versions v JOIN documents d ON d.object_id = v.object_id
     WHERE v.object_id = ?1 AND d.removed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM index_jobs j WHERE j.object_id = d.object_id AND j.file = d.file AND j.status = 'done')
     ORDER BY v.id DESC LIMIT 1`, [ONLINE_CORE_RULES_DOC]);
  if (!v?.r2_key.startsWith(CHUNKS)) return;
  const [chunks, failures] = v.r2_key.slice(CHUNKS.length).split(":").map(Number);
  await putBack(query, v, chunks || 0, { attempts: (failures || 0) + 1, file: v.next }, now, remove);
}

/** How many chunks the indexer will make of it. */
export const chunkCount = (r: CoreRules) => chunkPages(ONLINE_CORE_RULES_DOC, versionFor(r), r.pages, bodySize(r.pages), null).chunks.length;

/**
 * Checks the page and records it as a document, for the indexer to pick up when its text is new. Recording a new version
 * takes the one before out of use, so with one in place it waits for a run with `room` (chunks left to embed) for all of
 * it. A page bigger than `most`, all that any run can have, would wait for ever: that one goes ahead, over several runs.
 * Its date is the day GW released the rules version it shows (from the update log), or the day we first saw the text
 * when that isn't known, or when we already had a text of that version: GW corrects the page without a new number too.
 *
 * `undo` puts the version before back in use, for when the run couldn't finish the new one: the next run starts it again.
 * It also clears away what was indexed of the new one (`remove`), which would take live rules' places in a search.
 * There is none when there was no finished version, or when the new one is too big for a single run to finish.
 *
 * A run killed before it could undo leaves the version before on record (document_versions), and the next one puts it back.
 *
 * A text that failed MAX_ATTEMPTS times is left alone: the restored job counts its failures, with its version in `error`.
 *
 * `force` is for a run that indexes the document again even if its text is the same, which takes it out of use as well.
 *
 * `rules` is null when there is nothing for this run to index: the run must then leave the document alone (JobScope.except).
 */
export async function checkCoreRules(query: Query, opts: { fetch?: Fetch; now?: Date; room?: number; most?: number; force?: boolean; remove?: Remove } = {}): Promise<{ report: CoreRulesReport; rules: CoreRules | null; undo?: Undo }> {
  const now = (opts.now ?? new Date()).toISOString();
  const remove = opts.remove ?? (async () => {});
  await recover(query, now, remove); // before the page is read: the version we have is wanted most when it can't be
  const rules = await fetchCoreRules(opts.fetch);
  if (!rules) return { report: { version: null, sections: 0, changed: false, skipped: "robots.txt disallows the page" }, rules: null };
  const file = versionFor(rules);
  const [prev] = await query<Finished & { removed_at: string | null; chunks: number | null; attempts: number | null; error: string | null }>(
    `SELECT d.file, d.last_updated, d.removed_at, d.sha256, d.fetched_at, j.chunks, j.attempts, j.error FROM documents d
     LEFT JOIN index_jobs j ON j.object_id = d.object_id AND j.file = d.file AND j.status = 'done' WHERE d.object_id = ?1`, [ONLINE_CORE_RULES_DOC]);
  const changed = !prev || prev.file !== file || prev.removed_at !== null;
  const size = chunkCount(rules);
  const most = opts.most ?? Infinity;
  const replaces = !!prev && !prev.removed_at && (prev.file !== file || !!opts.force);
  const failures = prev?.error === file ? prev.attempts ?? 0 : 0;
  if (replaces && failures >= MAX_ATTEMPTS && !opts.force) {
    return { report: { version: rules.version, sections: rules.sections, changed, gaveUp: true }, rules: null };
  }
  if (replaces && Math.min(size, most) > (opts.room ?? Infinity)) {
    return { report: { version: rules.version, sections: rules.sections, changed, waiting: true }, rules: null };
  }
  const [release] = rules.version
    ? await query<{ released: string }>("SELECT released FROM update_log_versions WHERE version = ?1", [rules.version])
    : [];
  const released = release?.released ?? now.slice(0, 10);
  const updated = !prev?.last_updated ? released
    : prev.file === file ? prev.last_updated
    : prev.last_updated >= released ? now.slice(0, 10) : released;
  const undo = prev && replaces && prev.chunks !== null && size <= most
    ? async () => {
      const [job] = await query<{ status: string }>("SELECT status FROM index_jobs WHERE object_id = ?1 AND file = ?2", [ONLINE_CORE_RULES_DOC, file]);
      if (job?.status === "done") return false;
      const [kept] = await query("SELECT 1 FROM document_versions WHERE object_id = ?1 AND file = ?2", [ONLINE_CORE_RULES_DOC, prev.file]);
      if (!kept) return false; // see forgetPrevious
      return putBack(query, prev, prev.chunks!, { attempts: failures + (job?.status === "failed" ? 1 : 0), file }, now, remove);
    }
    : undefined;
  await forgetPrevious(query);
  if (prev && undo) {
    // There is no PDF to archive, so the key's place holds how many chunks the version has, and how often the new text has failed.
    await query("INSERT INTO document_versions (object_id, file, last_updated, r2_key, sha256, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
      [ONLINE_CORE_RULES_DOC, prev.file, prev.last_updated, `${CHUNKS}${prev.chunks}:${failures}`, prev.sha256, prev.fetched_at]);
  }
  await query(
    `INSERT INTO documents (object_id, title, slug, category, file, url, file_size, created_at, last_updated, r2_key, sha256, fetched_at, removed_at)
     VALUES (?1, ?2, 'core-rules-online', ?3, ?4, ?5, NULL, ?6, ?6, '', ?7, ?8, NULL)
     ON CONFLICT (object_id) DO UPDATE SET title = excluded.title, slug = excluded.slug, category = excluded.category, file = excluded.file,
       url = excluded.url, last_updated = excluded.last_updated, sha256 = excluded.sha256, fetched_at = excluded.fetched_at, removed_at = NULL`,
    [ONLINE_CORE_RULES_DOC, TITLE, CATEGORY, file, CORE_RULES_URL, updated, rules.hash, now],
  );
  return { report: { version: rules.version, sections: rules.sections, changed }, rules, ...(undo ? { undo } : {}) };
}

/** Opens the document for the indexer: the copy this run read, and only if it is the version on record. */
export function coreRulesLoader(rules: CoreRules | null): (doc: Pick<IndexDoc, "file">) => Promise<PdfHandle> {
  return async (doc) => {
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
  return `- Online Core Rules: ${r.version ?? "no version shown"}, ${r.sections} sections, ${r.gaveUp ? "changed, but indexing the new text kept failing, so the version before stays" : r.waiting ? "changed, waiting for a run with enough embeddings left" : r.changed ? "new or changed" : "unchanged"}\n`;
}
