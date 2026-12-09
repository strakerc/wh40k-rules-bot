// Games Workshop's official rules update log (https://40k-rules.warhammer-community.com/en/update-log): for the
// current rules version ("v1.7 - December 9, 2026"), every erratum and FAQ, under its army and publication. It is
// GW's own changelog, so the bot reads it first for "what changed?" questions, ahead of its own comparison of PDF
// versions and the Warhammer Community preview articles.
//
// One page holds the whole log for the current version. It is read once a run (robots.txt allows it), and rewritten
// into rule_changes (source 'official-log') only when its text changed. Never embedded, never in this repo or its logs.

import { createHash } from "node:crypto";
import { USER_AGENT, cappedText, robotsAllows, MAX_RESPONSE_BYTES } from "./community";
import { decode } from "./rapidIngress";
import { factionOfHeading } from "./changelog";

type Query = <Row>(sql: string, params?: unknown[]) => Promise<Row[]>;

export const SITE = "https://40k-rules.warhammer-community.com";
export const LOG_URL = `${SITE}/en/update-log`;
/**
 * Each row's text: entries are kept whole, so a long part is split between entries. The bot sends an update-log row
 * whole for one army's changes and for core errata (changes.ts OFFICIAL_CHARS), so this must not be larger.
 */
export const MAX_ROW_CHARS = 1_200;

export interface LogRow {
  faction: string | null;
  /** "Codex: Necrons – Errata" */
  heading: string;
  text: string;
}

export interface UpdateLog {
  version: string;
  released: string;
  rows: LogRow[];
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "December 9, 2026" → "2026-12-09", or null. */
export function isoDate(s: string): string | null {
  const m = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(s.trim());
  const month = m ? MONTHS.indexOf(m[1]!.toLowerCase()) : -1;
  if (!m || month < 0) return null;
  return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
}

const plain = (html: string) =>
  decode(html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/?(?:p|div|li|ul|ol|span|tr|table)\b[^>]*>/gi, "\n").replace(/<[^>]*>/g, ""))
    .replace(/[ \t ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();

const VERSION = /^(v\d+(?:\.\d+)*)\s*[-–—]\s*(.+)$/;
const PART = /^(?:errata|faqs?|rules updates?|clarifications?)$/i;

/**
 * The update log page as rows. Headings nest as: the version (h2 "v1.7 - December 9, 2026"), an army (h3 "Necrons",
 * or "Core Rules"), a publication (h2 "Codex: Necrons"), then Errata or FAQs (h3), then one box per entry. The army
 * comes from the publication's name, else the army heading ("Asuryani" is under "Codex: Aeldari"); Core Rules and
 * the Event Companion are general.
 */
export function parseUpdateLog(html: string): UpdateLog | null {
  const start = html.search(/<h1[^>]*>\s*UPDATE LOG\s*<\/h1>/i);
  if (start < 0) return null;
  const endAt = html.indexOf("<footer", start);
  const body = html
    .slice(start, endAt > 0 ? endAt : undefined)
    .replace(/<(script|style|svg|template|button|noscript)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  let version: string | null = null;
  let released: string | null = null;
  let army: string | null = null;
  let publication: string | null = null;
  let part: string | null = null;
  const parts = new Map<string, { faction: string | null; heading: string; entries: string[] }>();
  const add = (text: string) => {
    if (!version || !publication) return;
    const heading = part ? `${publication} – ${part}` : publication;
    const faction = factionOfHeading(publication)?.key ?? (army ? factionOfHeading(army)?.key ?? null : null);
    const key = `${faction ?? ""}|${heading}`;
    const p = parts.get(key) ?? { faction, heading, entries: [] };
    parts.set(key, p);
    // One entry per box: the box marker starts each.
    for (const e of text.split("\u0002").map((x) => x.trim()).filter((x) => /[A-Za-z]/.test(x))) p.entries.push(e);
  };

  const tokens = body.split(/(<h[1-3][^>]*>[\s\S]*?<\/h[1-3]>)/i);
  for (const t of tokens) {
    const h = /^<h([1-3])[^>]*>([\s\S]*?)<\/h\1>$/i.exec(t);
    if (!h) {
      add(plain(t.replace(/<div[^>]*\bbg-accent\b[^>]*>/gi, "\u0002")));
      continue;
    }
    const text = plain(h[2]!).replace(/\s+/g, " ");
    const v = VERSION.exec(text);
    if (v && isoDate(v[2]!)) {
      if (version) break; // only the current version: the page may show an older one below it
      [version, released] = [v[1]!, isoDate(v[2]!)];
      army = publication = part = null;
    } else if (PART.test(text)) {
      part = text;
    } else if (h[1] === "3") {
      army = text;
      publication = text === "Core Rules" ? "Core Rules" : null;
      part = null;
    } else if (h[1] === "2") {
      publication = text;
      part = null;
    }
  }
  if (!version || !released) return null;

  const rows: LogRow[] = [];
  for (const p of parts.values()) {
    let buf: string[] = [];
    let len = 0;
    const flush = () => {
      if (buf.length) rows.push({ faction: p.faction, heading: p.heading, text: buf.join("\n\n") });
      buf = [];
      len = 0;
    };
    for (const e of p.entries) {
      const entry = e.length > MAX_ROW_CHARS ? `${e.slice(0, MAX_ROW_CHARS - 1)}…` : e;
      if (len + entry.length > MAX_ROW_CHARS) flush();
      buf.push(entry);
      len += entry.length + 2;
    }
    flush();
  }
  return { version, released, rows };
}

export interface LogReport {
  version?: string;
  rows: number;
  changed: boolean;
  skipped?: string;
}

const ROWS_PER_INSERT = 8;

/** Reads the update log and, when it changed, rewrites its rows in rule_changes. */
export async function checkUpdateLog(
  query: Query,
  opts: { fetch?: typeof fetch; now?: Date; log?: (line: string) => void } = {},
): Promise<LogReport> {
  const f = opts.fetch ?? fetch;
  const now = (opts.now ?? new Date()).toISOString();
  const get = async (url: string) => {
    const res = await f(url, { headers: { "user-agent": USER_AGENT, accept: "text/html, text/plain" }, signal: AbortSignal.timeout(30_000) });
    if (res.url && new URL(res.url).host !== new URL(SITE).host) throw new Error(`${new URL(url).pathname} redirected off the site`);
    return { status: res.status, body: await cappedText(res, url, MAX_RESPONSE_BYTES) };
  };
  const robots = await get(`${SITE}/robots.txt`);
  if (robots.status >= 500) throw new Error(`robots.txt returned HTTP ${robots.status}`);
  if (!robotsAllows(robots.status === 200 ? robots.body : "", new URL(LOG_URL).pathname)) {
    return { rows: 0, changed: false, skipped: "robots.txt disallows the update log" };
  }
  const page = await get(LOG_URL);
  if (page.status !== 200) throw new Error(`update log returned HTTP ${page.status}`);
  const parsed = parseUpdateLog(page.body);
  // Never the page itself in an error: it is rules text, and the logs are public.
  if (!parsed || !parsed.rows.length) throw new Error(`update log had no version or entries (${page.body.length} characters)`);

  const hash = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
  const [known] = await query<{ hash: string }>("SELECT hash FROM update_log_versions WHERE version = ?1", [parsed.version]);
  if (known?.hash === hash) {
    await query("UPDATE update_log_versions SET fetched_at = ?1 WHERE version = ?2", [now, parsed.version]);
    return { version: parsed.version, rows: parsed.rows.length, changed: false };
  }
  const ref = `${LOG_URL}#${parsed.version}`;
  const title = `Warhammer 40,000 rules update log ${parsed.version}`;
  // The new rows go in under a temporary ref that the bot never reads, and replace the old ones only once all are in, so
  // a write that fails part way leaves the old rows (and the old hash, so the next run tries again). Between the DELETE
  // and the UPDATE below the bot briefly sees no log rows at all, never half a log.
  const pending = `${ref}#pending`;
  await query("DELETE FROM rule_changes WHERE source = 'official-log' AND ref = ?1", [pending]);
  for (let i = 0; i < parsed.rows.length; i += ROWS_PER_INSERT) {
    const rows = parsed.rows.slice(i, i + ROWS_PER_INSERT);
    const params = rows.flatMap((r) => [pending, parsed.version, title, LOG_URL, parsed.released, r.faction, r.heading, r.text, now]);
    const values = rows.map((_, j) => `('official-log', ${Array.from({ length: 9 }, (_, k) => `?${j * 9 + k + 1}`).join(", ")})`).join(", ");
    await query(`INSERT INTO rule_changes (source, ref, version, title, url, released, faction, heading, added, created_at) VALUES ${values}`, params);
  }
  await query("DELETE FROM rule_changes WHERE source = 'official-log' AND ref = ?1", [ref]);
  await query("UPDATE rule_changes SET ref = ?1 WHERE source = 'official-log' AND ref = ?2", [ref, pending]);
  await query(
    `INSERT INTO update_log_versions (version, released, hash, fetched_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT (version) DO UPDATE SET released = excluded.released, hash = excluded.hash, fetched_at = excluded.fetched_at`,
    [parsed.version, parsed.released, hash, now],
  );
  opts.log?.(`Update log ${parsed.version} (${parsed.released}): ${parsed.rows.length} part(s)`);
  return { version: parsed.version, rows: parsed.rows.length, changed: true };
}

export function logSummary(r: LogReport): string {
  if (r.skipped) return `- Official update log: skipped (${r.skipped})\n`;
  return `- Official update log: ${r.version}, ${r.rows} part(s)${r.changed ? ", new or changed" : ", unchanged"}\n`;
}
