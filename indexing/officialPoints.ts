// Points changes from Games Workshop's Munitorum Field Manual, which since December 2026 lives on the rules website
// (https://40k-rules.warhammer-community.com/en/<faction>) rather than in a PDF. Each faction's page shows the current
// version ("v1.7") and marks every cost that changed in it: "▼ (-10) 60 pts", "▲ (+5) 10 pts". Those marks are GW's
// own list of points changes, so they go into rule_changes (source 'official-log', one or more rows per faction) for
// "what changed?" questions, cited as the Munitorum Field Manual.
//
// Pages are read at most once every 20 hours, or once after 3 when the update log moves to a new version, one request
// a second, robots.txt honoured. Never embedded, never in this repo or its logs.

import { createHash } from "node:crypto";
import { USER_AGENT, cappedText, robotsAllows, MAX_RESPONSE_BYTES } from "./community";
import { decode } from "./rapidIngress";
import { SITE, MAX_ROW_CHARS } from "./updateLog";
import { FACTIONS } from "../workers/bot/src/glossaryData";
import { resolveFactionByName } from "../workers/bot/src/glossary";

type Query = <Row>(sql: string, params?: unknown[]) => Promise<Row[]>;

export const SITEMAP_URL = `${SITE}/sitemap.xml`;
export const POINTS_HEADING = "Points";
const REFRESH_HOURS = 20;
const EARLY_HOURS = 3;
const MAX_PAGES = 60;
const ROWS_PER_INSERT = 8;

/** The page's text, one line per element. */
export function pageLines(html: string): string[] {
  const body = html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, "");
  return decode(body.replace(/<[^>]*>/g, "\n"))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const CHANGED_COST = /^([▲▼])\s*\(([+-]\d+)\)\s*(\d+)\s*pts$/;
const COST = /^(?:[▲▼]\s*\([+-]\d+\)\s*)?\d+\s*pts$/;
const MODELS = /^\d+\s+models?$/i;
const BRACKET = /^YOUR\b.*\bCOSTS?$/i;
const MARKER = /^[▲▼]+$/;
const DP = /^\d+\s*DP$/i;
const VERSION = /^v\d+(?:\.\d+)*$/;

export interface PointsChange {
  /** "CHRONOMANCER", or an enhancement's name. */
  item: string;
  /** The detachment an enhancement belongs to; null for a unit. */
  detachment: string | null;
  /** "1st unit", "3rd+ units"; null when every unit costs the same. */
  bracket: string | null;
  /** "1 model"; null for an enhancement. */
  models: string | null;
  delta: number;
  points: number;
}

export interface PointsPage {
  version: string;
  changes: PointsChange[];
}

/** "YOUR 3RD + UNIT COSTS" → "3rd+ unit"; "YOUR UNIT COSTS" → null (every unit costs the same). */
function bracketName(line: string): string | null {
  const b = line.replace(/^YOUR\s+/i, "").replace(/\s+COSTS?$/i, "").replace(/\s*\+\s*/g, "+ ").trim().toLowerCase();
  return b === "unit" || b === "units" ? null : b;
}

const WARGEAR = /^WARGEAR OPTIONS$/i;

/** A faction's points page: its version and every cost it marks as changed. Null when it has no version. */
export function parsePointsPage(html: string): PointsPage | null {
  const lines = pageLines(html);
  const version = lines.find((l) => VERSION.test(l));
  if (!version) return null;
  const changes: PointsChange[] = [];
  let detachment: string | null = null;
  // The unit whose costs come next: the line before its first bracket ("YOUR UNIT COSTS"), or before its change mark.
  let unit: string | null = null;
  let bracket: string | null = null;
  let wargear = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1] ?? "";
    if (DP.test(next) && !COST.test(line)) detachment = line;
    const isName = !BRACKET.test(line) && !MARKER.test(line) && !COST.test(line) && !MODELS.test(line);
    if (isName && (BRACKET.test(next) || (MARKER.test(next) && BRACKET.test(lines[i + 2] ?? "")))) {
      unit = line;
      bracket = null;
      wargear = false;
    }
    if (BRACKET.test(line)) bracket = bracketName(line);
    if (WARGEAR.test(line)) wargear = true;
    const m = CHANGED_COST.exec(line);
    if (!m) continue;
    const prev = lines[i - 1] ?? "";
    const delta = Number(m[2]);
    const points = Number(m[3]);
    if (wargear && unit) {
      changes.push({ item: `${unit}, wargear ${prev}`, detachment: null, bracket: null, models: null, delta, points });
    } else if (unit) {
      // Units come after the detachments' enhancements: once one has begun, every cost is a unit's.
      changes.push({ item: unit, detachment: null, bracket, models: MODELS.test(prev) ? prev : null, delta, points });
    } else {
      changes.push({ item: prev, detachment, bracket: null, models: null, delta, points });
    }
  }
  return { version, changes };
}

const signed = (n: number) => (n > 0 ? `up ${n}` : `down ${-n}`);

/** The changes as lines of text, one per unit or enhancement. */
export function changeLines(changes: PointsChange[]): string[] {
  const byItem = new Map<string, PointsChange[]>();
  for (const c of changes) {
    const key = `${c.detachment ?? ""}\u0000${c.item}`;
    byItem.set(key, [...(byItem.get(key) ?? []), c]);
  }
  // Biggest moves first, so a clipped row (an overview) still names them.
  const biggest = (cs: PointsChange[]) => Math.max(...cs.map((c) => Math.abs(c.delta)));
  return [...byItem.values()].sort((a, b) => biggest(b) - biggest(a)).map((cs) => {
    const first = cs[0]!;
    const costs = cs.map((c) => {
      const where = [c.bracket ? `your ${c.bracket}` : null, c.models].filter(Boolean).join(", ");
      return `${c.points} pts (${signed(c.delta)})${where ? ` for ${where}` : ""}`;
    });
    const name = first.detachment ? `Enhancement ${first.item} (${first.detachment})` : first.item;
    return `- ${name}: ${costs.join("; ")}`;
  });
}

/** Lines (biggest moves first) packed into rows of at most MAX_ROW_CHARS, each opening with what they are. */
export function pointsRows(version: string, lines: string[]): string[] {
  const head = `Points changes in Munitorum Field Manual ${version} (from the previous version):`;
  const rows: string[] = [];
  let cur = head;
  for (const l of lines) {
    const line = l.length > MAX_ROW_CHARS - head.length - 1 ? `${l.slice(0, MAX_ROW_CHARS - head.length - 2)}…` : l;
    if (cur.length + 1 + line.length > MAX_ROW_CHARS) {
      rows.push(cur);
      cur = head;
    }
    cur += `\n${line}`;
  }
  if (cur !== head) rows.push(cur);
  return rows;
}

/** The army pages the sitemap lists, with their armies: "/necrons" or "/en/necrons" → "necrons". */
export function factionPages(sitemap: string): { slug: string; faction: string }[] {
  const slugs = [...sitemap.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)]
    .map((m) => {
      try {
        const u = new URL(m[1]!);
        const path = /^\/(?:en\/)?([a-z0-9-]+)\/?$/.exec(u.pathname);
        return u.origin === SITE && path && path[1] !== "en" ? path[1]! : null;
      } catch {
        return null;
      }
    })
    .filter((s): s is string => !!s);
  return [...new Set(slugs)]
    .map((slug) => ({ slug, faction: slugFaction(slug) }))
    .filter((p): p is { slug: string; faction: string } => !!p.faction)
    // Main armies before their chapters, so a chapter's page can leave out the main army's changes it repeats.
    .sort((a, b) => Number(!!FACTIONS.find((x) => x.key === a.faction)?.parent) - Number(!!FACTIONS.find((x) => x.key === b.faction)?.parent))
    .slice(0, MAX_PAGES);
}

/** The army a page is for, by its slug: "imperial-agents" → "agents-of-the-imperium". */
export function slugFaction(slug: string): string | null {
  return FACTIONS.find((f) => f.key === slug)?.key ?? resolveFactionByName(slug.replace(/-/g, " "))?.key ?? null;
}

export interface PointsReport {
  version?: string;
  pages: number;
  changed: string[];
  failed: string[];
  skipped?: string;
}

/** Reads every faction's points page and rewrites the changes of any whose marked changes moved. */
export async function checkOfficialPoints(
  query: Query,
  opts: { fetch?: typeof fetch; now?: Date; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void } = {},
): Promise<PointsReport> {
  const f = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const nowDate = opts.now ?? new Date();
  const now = nowDate.toISOString();
  const [logVersion] = await query<{ version: string; released: string }>(
    "SELECT version, released FROM update_log_versions ORDER BY released DESC, fetched_at DESC LIMIT 1",
  );
  const [last] = await query<{ log_version: string | null; fetched_at: string }>(
    "SELECT log_version, fetched_at FROM points_pages ORDER BY fetched_at DESC LIMIT 1",
  );
  const age = last ? nowDate.getTime() - Date.parse(last.fetched_at) : Infinity;
  // A new update log version usually means new points too: read again after a few hours instead of 20, once per log
  // version (the points pages may keep their own version when an update changes no points).
  const newVersion = !!logVersion && !!last && logVersion.version !== last.log_version;
  if (age < (newVersion ? EARLY_HOURS : REFRESH_HOURS) * 3600_000) {
    return { pages: 0, changed: [], failed: [], skipped: `read in the last ${newVersion ? EARLY_HOURS : REFRESH_HOURS} hours` };
  }

  const get = async (url: string) => {
    const res = await f(url, { headers: { "user-agent": USER_AGENT, accept: "text/html, application/xml, text/plain" }, signal: AbortSignal.timeout(30_000) });
    if (res.url && new URL(res.url).host !== new URL(SITE).host) throw new Error(`${new URL(url).pathname} redirected off the site`);
    return { status: res.status, body: await cappedText(res, url, MAX_RESPONSE_BYTES) };
  };
  const robots = await get(`${SITE}/robots.txt`);
  if (robots.status >= 500) throw new Error(`robots.txt returned HTTP ${robots.status}`);
  const rules = robots.status === 200 ? robots.body : "";
  const sitemap = await get(SITEMAP_URL);
  if (sitemap.status !== 200) throw new Error(`sitemap returned HTTP ${sitemap.status}`);
  const slugs = factionPages(sitemap.body);
  const report: PointsReport = { pages: 0, changed: [], failed: [] };
  const seen = new Map<string, Set<string>>();
  for (const { slug, faction } of slugs) {
    const path = `/en/${slug}`;
    if (!robotsAllows(rules, path)) {
      report.failed.push(`${slug}: robots.txt disallows it`);
      continue;
    }
    try {
      await sleep(1_000);
      const page = await get(`${SITE}${path}`);
      if (page.status !== 200) throw new Error(`HTTP ${page.status}`);
      const parsed = parsePointsPage(page.body);
      // Never the page itself in an error: it is rules text, and the logs are public.
      if (!parsed) throw new Error(`no version found (${page.body.length} characters)`);
      report.pages++;
      report.version = parsed.version;
      const lines = changeLines(parsed.changes);
      const parent = FACTIONS.find((x) => x.key === faction)?.parent;
      const repeated = parent ? seen.get(parent) : undefined;
      // Without its main army's page from this run, a chapter's own changes can't be told apart: keep its old rows.
      if (parent && !repeated) throw new Error(`its main army's page (${parent}) was not read`);
      const own = repeated ? lines.filter((l) => !repeated.has(l)) : lines;
      seen.set(faction, new Set(lines));
      const rows = pointsRows(parsed.version, own);
      const hash = createHash("sha256").update(JSON.stringify([parsed.version, rows])).digest("hex");
      const [known] = await query<{ hash: string; version: string }>("SELECT hash, version FROM points_pages WHERE slug = ?1", [slug]);
      if (known?.hash !== hash) {
        const ref = `${SITE}${path}#${parsed.version}`;
        const pending = `${ref}#pending`;
        const title = `Munitorum Field Manual ${parsed.version}`;
        const [ofVersion] = await query<{ released: string }>("SELECT released FROM update_log_versions WHERE version = ?1", [parsed.version]);
        const released = ofVersion?.released ?? now.slice(0, 10);
        // As in updateLog.ts: the new rows go in under a ref the bot never reads, then replace the old ones.
        await query("DELETE FROM rule_changes WHERE source = 'official-log' AND ref = ?1", [pending]);
        for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
          const batch = rows.slice(i, i + ROWS_PER_INSERT);
          const params = batch.flatMap((text) => [pending, parsed.version, title, `${SITE}${path}`, released, faction, POINTS_HEADING, text, now]);
          const values = batch.map((_, j) => `('official-log', ${Array.from({ length: 9 }, (_, k) => `?${j * 9 + k + 1}`).join(", ")})`).join(", ");
          await query(`INSERT INTO rule_changes (source, ref, version, title, url, released, faction, heading, added, created_at) VALUES ${values}`, params);
        }
        await query("DELETE FROM rule_changes WHERE source = 'official-log' AND ref = ?1", [ref]);
        await query("UPDATE rule_changes SET ref = ?1 WHERE source = 'official-log' AND ref = ?2", [ref, pending]);
        report.changed.push(slug);
        opts.log?.(`Points ${parsed.version} ${slug}: ${own.length} changed unit(s) or enhancement(s)`);
      }
      await query(
        `INSERT INTO points_pages (slug, version, hash, log_version, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (slug) DO UPDATE SET version = excluded.version, hash = excluded.hash, log_version = excluded.log_version, fetched_at = excluded.fetched_at`,
        [slug, parsed.version, hash, logVersion?.version ?? null, now],
      );
    } catch (err) {
      report.failed.push(`${slug}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return report;
}

export function pointsSummary(r: PointsReport): string {
  if (r.skipped) return `- Official points: skipped (${r.skipped})\n`;
  return `- Official points: ${r.version ?? "no version"}, ${r.pages} page(s) read, ${r.changed.length} new or changed${r.failed.length ? `, ${r.failed.length} failed` : ""}\n`;
}
