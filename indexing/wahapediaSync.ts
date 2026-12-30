// Keeps the Wahapedia documents (see wahapedia.ts) up to date in the private data repository and
// in D1, and opens them for the indexer.
//
// The data repository holds manifest.json and one Markdown file per document under docs/. The
// "Refresh Wahapedia rules" workflow in that repository runs this code from the public repo,
// commits what changed, and so keeps a history of every rules change. Its logs are private.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { Line, PdfHandle } from "../workers/ingest/src/extract";
import type { IndexDoc } from "../workers/ingest/src/indexer";
import type { Cloudflare } from "./cloudflare";
import {
  BASE, CATEGORY, CORE_RULES_DOC, EXPORT_FILES, ROOT, RULES_APPENDIX_DOC, SIZE, armyDocId, buildFactionDocs, coreRulesPage, enhancementKey, enhancementWeapons,
  exportUrl, factionPages, fromMarkdown, givesWeapon, htmlToLines, missionPages, parseArmyRules, parseCoreRulesPage, parseCsv, parseMissionPage, parseRulesAppendixPage,
  ruleNames, rulesAppendixPage, sha256, toMarkdown, versionFor, weaponEnhancements, type ArmyPage, type Export, type ExportKey, type WahaDoc,
} from "./wahapedia";

/** No user agent of a browser, and nothing that identifies the people using the bot. */
const USER_AGENT = "wh40k-rules-bot/1.0 (rules index; daily)";
/** Look at the site at most this often (it says when the export last changed, so a check is two requests). */
export const CHECK_EVERY_MS = 20 * 3600_000;
/** Read everything again after this long even if Wahapedia says nothing changed. */
export const FULL_REFRESH_MS = 7 * 24 * 3600_000;
/** Raise this when we read more of the factions than before, so the next run reads them all again. 2: army rules pages, Legends. */
export const FACTION_READER = 2;
/** A faction page with less than this share of the army rules it had, or the export has for the same rules, looks half loaded. */
const MIN_KEPT_ARMY_SHARE = 0.5;
/** Army rules read from a page are kept this long while the page can't be read; after that the export's are used. */
export const ARMY_KEPT_MS = 30 * 24 * 3600_000;
const bodyLines = (lines: Line[]) => lines.filter((l) => l.size === SIZE.body).length;
/** An export that yields far fewer documents than last time looks like a site change, not an update. */
const MIN_KEPT_SHARE = 0.8;
const MIN_FACTION_DOCS = 200;
/** Removing more than this share of live documents from D1 at once needs FORCE. */
const MAX_REMOVED_SHARE = 0.2;

export interface ManifestDoc {
  title: string;
  url: string;
  path: string;
  file: string;
  sha256: string;
  /** When this version of the text first appeared (ISO date). */
  firstSeen: string;
  errataDate: string | null;
}

export interface Manifest {
  exportUpdate: string | null;
  exportCheckedAt: string | null;
  missions: PageCheck | null;
  /** The Core Rules page, read for the sections that are only in the app (see parseCoreRulesPage). */
  coreRules: PageCheck | null;
  /** The Rules Appendix page, whose entries are only in the app (see parseRulesAppendixPage). */
  rulesAppendix?: PageCheck | null;
  /** The export's Last_update that was read again once because a faction page could not be read. */
  exportRetried?: string | null;
  /**
   * The weapons enhancements give, as last read from each faction's page (by faction id, then enhancement key; see
   * enhancementWeapons): used again when that page can't be read, so one failed request doesn't take them out.
   */
  enhancementWeapons?: Record<string, Record<string, string[]>>;
  /** When each faction's army rules were last read from its page, and how many lines that gave, by faction id; without one they are the export's. */
  armyPages?: Record<string, { readAt: string; lines: number }>;
  /** The version of our reading of the factions (FACTION_READER) that made these documents. */
  factionReader?: number;
  checkedAt: string | null;
  docs: Record<string, ManifestDoc>;
}

/** A page read as HTML: its address, its last-modified time in the site map, when we last looked and when we last read it. */
export interface PageCheck {
  url: string;
  lastmod: string | null;
  checkedAt: string;
  /** Missing in manifests from before it was recorded: the page is then read on the next check. */
  readAt?: string;
}

export const emptyManifest = (): Manifest => ({ exportUpdate: null, exportCheckedAt: null, missions: null, coreRules: null, rulesAppendix: null, checkedAt: null, docs: {} });

/** One polite request: our user agent, a timeout, at least a second since the last one, and only ever wahapedia.ru. */
export function politeFetcher(get: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let last = 0;
  return async (url: string): Promise<string> => {
    if (!url.startsWith(`${BASE}/`)) throw new Error(`Not a Wahapedia address: ${url}`);
    const wait = last + 1000 - Date.now();
    if (last && wait > 0) await sleep(wait);
    last = Date.now();
    // Redirects are followed by hand, so nothing is ever requested from another site.
    let target = url;
    for (let hop = 0; ; hop++) {
      const res = await get(target, { headers: { "user-agent": USER_AGENT }, redirect: "manual", signal: AbortSignal.timeout(60_000) });
      if (res.status >= 300 && res.status < 400) {
        const next = new URL(res.headers.get("location") ?? "", target).toString();
        if (!next.startsWith(`${BASE}/`)) throw new Error(`${url} redirected off Wahapedia`);
        if (hop >= 3) throw new Error(`${url} redirected too many times`);
        target = next;
        continue;
      }
      if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
      if (res.url && !res.url.startsWith(`${BASE}/`)) throw new Error(`${url} redirected off Wahapedia`);
      return res.text();
    }
  };
}

/** Where a document's Markdown lives; refuses anything that would land outside docs/. */
export function docPath(dataDir: string, rel: string): string {
  const root = resolve(dataDir, "docs");
  const full = resolve(root, rel);
  if (!full.startsWith(root + sep) || !full.endsWith(".md")) throw new Error(`Unsafe document path: ${rel}`);
  return full;
}

export async function loadManifest(dataDir: string): Promise<Manifest> {
  try {
    return { ...emptyManifest(), ...(JSON.parse(await readFile(join(dataDir, "manifest.json"), "utf8")) as Partial<Manifest>) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyManifest();
    throw err;
  }
}

async function saveManifest(dataDir: string, m: Manifest) {
  await mkdir(dataDir, { recursive: true });
  const docs = Object.fromEntries(Object.entries(m.docs).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(join(dataDir, "manifest.json"), JSON.stringify({ ...m, docs }, null, 1) + "\n");
}

export interface SyncOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** Read Wahapedia again even if it was checked within the day. */
  force?: boolean;
  log?: (line: string) => void;
}

export interface SyncReport {
  skipped: boolean;
  factions: "unchanged" | "refreshed" | "failed";
  missions: "unchanged" | "refreshed" | "failed";
  coreRules: "unchanged" | "refreshed" | "failed";
  rulesAppendix: "unchanged" | "refreshed" | "failed";
  added: string[];
  changed: string[];
  removed: string[];
  warnings: string[];
}

const isMission = (id: string) => id.startsWith("wp::mission::");
const isCoreRules = (id: string) => id === CORE_RULES_DOC;
const isRulesAppendix = (id: string) => id === RULES_APPENDIX_DOC;
/** Faction documents: everything the export makes, so everything not read from a page. */
const isFaction = (id: string) => !isMission(id) && !id.startsWith("wp::rules::");

/**
 * Replaces one group of documents (the faction export, or one page) in the manifest and
 * the docs folder: writes new and changed Markdown, deletes what the group no longer has.
 */
async function applyGroup(dataDir: string, m: Manifest, inGroup: (id: string) => boolean, docs: WahaDoc[], today: string, report: SyncReport) {
  const seen = new Set<string>();
  const oldPaths = new Set<string>();
  const usedPaths = new Set<string>();
  for (const doc of docs) {
    if (seen.has(doc.objectId)) continue;
    // Two documents can't share a file: the second would overwrite the first.
    if (usedPaths.has(doc.path)) {
      report.warnings.push(`Two Wahapedia documents map to ${doc.path}; skipped ${doc.title}`);
      continue;
    }
    seen.add(doc.objectId);
    usedPaths.add(doc.path);
    const md = toMarkdown(doc);
    const file = versionFor(md);
    const prev = m.docs[doc.objectId];
    if (prev && prev.path !== doc.path) oldPaths.add(prev.path);
    const full = docPath(dataDir, doc.path);
    const onDisk = await readFile(full, "utf8").then((t) => t === md, () => false);
    if (onDisk && prev?.file === file && prev.path === doc.path && prev.title === doc.title && prev.url === doc.url && prev.errataDate === doc.errataDate) continue;
    if (!onDisk) {
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, md);
    }
    m.docs[doc.objectId] = {
      title: doc.title, url: doc.url, path: doc.path, file, sha256: sha256(md),
      firstSeen: prev?.file === file ? prev.firstSeen : today, errataDate: doc.errataDate,
    };
    if (!prev) report.added.push(doc.title);
    else if (prev.file !== file) report.changed.push(doc.title);
  }
  for (const [id, prev] of Object.entries(m.docs)) {
    if (!inGroup(id) || seen.has(id)) continue;
    oldPaths.add(prev.path);
    delete m.docs[id];
    report.removed.push(prev.title);
  }
  // Only once every document is written: a file one document left may be another's now.
  const live = new Set(Object.values(m.docs).map((d) => d.path));
  for (const p of oldPaths) if (!live.has(p)) await rm(docPath(dataDir, p), { force: true });
}

/**
 * What only the factions' own pages have (one page a second): the weapons enhancements give and the army rules, by
 * faction id. A page that can't be read, or an enhancement not found on its page, is a warning rather than holding back
 * the whole export: for that page, the weapons read last time (`last`) and the army rules as last written are used.
 * A faction whose page gave none for a month (ARMY_KEPT_MS), or never, gets the export's. `retry` says some page wasn't read, so the export should be read again at the next check rather than a week later.
 */
async function readFactionPages(
  exp: Export, page: (url: string) => Promise<string>, report: SyncReport, last: Manifest["enhancementWeapons"] = {},
  lastArmy: (factionId: string) => Promise<{ rules: Line[]; errataDate: string | null; lines: number } | null>,
): Promise<{ weapons: Map<string, Map<string, string[]>>; armies: Map<string, ArmyPage>; retry: boolean }> {
  const weapons = new Map<string, Map<string, string[]>>();
  const armies = new Map<string, ArmyPage>();
  const withWeapons = new Set(weaponEnhancements(exp).map((e) => e.faction_id ?? ""));
  const noText = (id: string) =>
    new Set(weaponEnhancements(exp).filter((e) => e.faction_id === id && !givesWeapon(e)).map((e) => enhancementKey(e.name ?? "")));
  let retry = false;
  for (const { factionId, url } of factionPages(exp)) {
    const kept = Object.hasOwn(last, factionId) ? last[factionId] : undefined;
    let html: string | null = null;
    try {
      html = await page(url);
    } catch (err) {
      report.warnings.push(`Wahapedia faction page (using what was read last time): ${err instanceof Error ? err.message : String(err)}`);
    }
    if (withWeapons.has(factionId)) {
      // What the page no longer shows (its layout changed, say) keeps what was read before.
      if (html !== null) weapons.set(factionId, new Map([...Object.entries(kept ?? {}), ...enhancementWeapons(html, noText(factionId))]));
      else if (kept) weapons.set(factionId, new Map(Object.entries(kept)));
      else retry = true;
    }
    const rules = html === null ? null : parseArmyRules(html);
    const before = await lastArmy(factionId);
    // The lines the page gave last time or, when it hasn't been read before, those the export has for the same rules (it
    // also has other armies' rules, for the units they share).
    const names = ruleNames(rules ?? []);
    const abilities = exp.abilities.filter((a) => a.faction_id === factionId);
    const usual = before?.lines ??
      abilities.filter((a) => names.has(enhancementKey(a.name ?? ""))).reduce((n, a) => n + htmlToLines(a.description ?? "").length, 0);
    if (rules && bodyLines(rules) >= usual * MIN_KEPT_ARMY_SHARE) armies.set(factionId, { rules });
    else {
      if (before) armies.set(factionId, { rules: before.rules, errataDate: before.errataDate, whole: true });
      const expected = !!before || abilities.length > 0;
      if (html === null || expected) retry = true;
      if (html !== null && expected) {
        report.warnings.push(`Wahapedia: ${rules ? "far fewer" : "no"} army rules found on ${url} (has the page changed?); ${before ? "keeping the ones read before" : "using the export's"}`);
      }
    }
  }
  const missing = weaponEnhancements(exp)
    .filter((e) => weapons.has(e.faction_id ?? "") && !weapons.get(e.faction_id ?? "")!.has(enhancementKey(e.name ?? "")))
    .map((e) => e.name);
  if (missing.length) report.warnings.push(`Wahapedia: no weapon profile found for the enhancements ${missing.join(", ")}`);
  return { weapons, armies, retry };
}

/**
 * Brings the data repository up to date with Wahapedia: at most once a day, two small requests
 * say whether the export or the pages (the mission deck, the Core Rules) changed, and only then
 * are they read again (about fifty files, one a second). A source that fails leaves its documents
 * as they were.
 */
export async function syncWahapedia(dataDir: string, opts: SyncOptions = {}): Promise<{ manifest: Manifest; report: SyncReport }> {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const m = await loadManifest(dataDir);
  const report: SyncReport = {
    skipped: false, factions: "unchanged", missions: "unchanged", coreRules: "unchanged", rulesAppendix: "unchanged", added: [], changed: [], removed: [], warnings: [],
  };
  const at = now();
  const age = (iso: string | null | undefined) => (iso ? at.getTime() - Date.parse(iso) : Infinity);
  // A manifest from before the Core Rules, the Rules Appendix or the army rules pages were read gets them on the next run, not a day later.
  if (!opts.force && age(m.checkedAt) < CHECK_EVERY_MS && m.coreRules && m.rulesAppendix && m.factionReader === FACTION_READER) {
    report.skipped = true;
    return { manifest: m, report };
  }
  const page = politeFetcher(opts.fetch, opts.sleep);
  const today = at.toISOString().slice(0, 10);

  try {
    let update = parseCsv(await page(exportUrl("Last_update")))[0]?.last_update ?? null;
    if (!update) throw new Error("Last_update.csv has no date");
    if (opts.force || m.factionReader !== FACTION_READER || update !== m.exportUpdate || age(m.exportCheckedAt) >= FULL_REFRESH_MS) {
      const exp = {} as Export;
      for (const [key, file] of Object.entries(EXPORT_FILES) as [ExportKey, string][]) exp[key] = parseCsv(await page(exportUrl(file)));
      const armyPages = m.armyPages ?? {};
      const { weapons, armies, retry } = await readFactionPages(exp, page, report, m.enhancementWeapons, async (id) => {
        // Not for ever: a page that stays unreadable must not hold back what the export has corrected since.
        const doc = age(armyPages[id]?.readAt) < ARMY_KEPT_MS ? m.docs[armyDocId(id)] : undefined;
        const rules = doc && (await readFile(docPath(dataDir, doc.path), "utf8").then(fromMarkdown, () => null));
        return rules ? { rules, errataDate: doc.errataDate, lines: armyPages[id]!.lines } : null;
      });
      const docs = buildFactionDocs(exp, weapons, armies);
      const before = Object.keys(m.docs).filter(isFaction).length;
      if (docs.length < MIN_FACTION_DOCS || docs.length < before * MIN_KEPT_SHARE) {
        throw new Error(`the export gave only ${docs.length} documents (had ${before}); keeping the old ones`);
      }
      await applyGroup(dataDir, m, isFaction, docs, today, report);
      m.enhancementWeapons = Object.fromEntries([...weapons].map(([id, w]) => [id, Object.fromEntries(w)]));
      m.armyPages = Object.fromEntries([...armies].map(([id, a]) => [id, a.whole ? armyPages[id]! : { readAt: at.toISOString(), lines: bodyLines(a.rules) }]));
      report.factions = "refreshed";
      // Some pages could not be read: read the export again at the next check (a day later), once.
      if (retry && (m.exportRetried !== update || m.factionReader !== FACTION_READER)) {
        m.exportRetried = update;
        m.exportUpdate = update = null;
      }
      m.factionReader = FACTION_READER;
    }
    if (update) {
      m.exportUpdate = update;
      m.exportCheckedAt = at.toISOString();
    }
  } catch (err) {
    report.factions = "failed";
    report.warnings.push(`Wahapedia faction export: ${err instanceof Error ? err.message : String(err)}`);
  }

  // The pages read as HTML. Each is read again when the site map says it changed, or once a week.
  const pages = [
    {
      key: "missions" as const, label: "Wahapedia mission deck", inGroup: isMission, parse: parseMissionPage,
      find: (map: string) => {
        const [deck] = missionPages(map);
        if (!deck) throw new Error("the site map lists no mission deck page");
        return deck;
      },
    },
    { key: "coreRules" as const, label: "Wahapedia Core Rules", inGroup: isCoreRules, parse: parseCoreRulesPage, find: coreRulesPage },
    { key: "rulesAppendix" as const, label: "Wahapedia Rules Appendix", inGroup: isRulesAppendix, parse: parseRulesAppendixPage, find: rulesAppendixPage },
  ];
  let siteMap: string | null = null;
  try {
    siteMap = await page(`${ROOT}/SiteMap.xml`);
  } catch (err) {
    for (const p of pages) report[p.key] = "failed";
    report.warnings.push(`Wahapedia site map: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const p of siteMap === null ? [] : pages) {
    try {
      const found = p.find(siteMap!);
      const prev = m[p.key];
      let readAt = prev?.readAt;
      if (opts.force || !prev || prev.url !== found.url || prev.lastmod !== found.lastmod || age(readAt) >= FULL_REFRESH_MS) {
        const doc = p.parse(found.url, await page(`${found.url}/`));
        if (!doc) throw new Error(`${found.url} doesn't have the sections we read, or has far more than expected (has the page changed?)`);
        await applyGroup(dataDir, m, p.inGroup, [doc], today, report);
        report[p.key] = "refreshed";
        readAt = at.toISOString();
      }
      m[p.key] = { url: found.url, lastmod: found.lastmod, checkedAt: at.toISOString(), ...(readAt ? { readAt } : {}) };
    } catch (err) {
      report[p.key] = "failed";
      report.warnings.push(`${p.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // A failed source is tried again on the next run rather than a day later.
  if ([report.factions, report.missions, report.coreRules, report.rulesAppendix].every((r) => r !== "failed")) m.checkedAt = at.toISOString();
  await saveManifest(dataDir, m);
  log(`Wahapedia: factions ${report.factions}, missions ${report.missions}, core rules ${report.coreRules}, rules appendix ${report.rulesAppendix}; ${report.added.length} added, ${report.changed.length} changed, ${report.removed.length} removed`);
  return { manifest: m, report };
}

export interface DocRow {
  objectId: string;
  title: string;
  slug: string;
  file: string;
  url: string;
  createdAt: string;
  lastUpdated: string;
  sha256: string;
}

export interface WahaStore {
  /** Every Wahapedia document row in D1, removed ones included. */
  rows(): Promise<{ object_id: string; file: string; title: string; url: string; last_updated: string | null; removed_at: string | null }[]>;
  upsert(rows: DocRow[], at: string): Promise<void>;
  /** Marks documents removed and deletes their chunks and vectors. */
  remove(ids: string[], at: string): Promise<void>;
}

export function rowFor(id: string, d: ManifestDoc): DocRow {
  const slug = d.path.replace(/\.md$/, "").replace(/\//g, "--").slice(0, 120);
  return { objectId: id, title: d.title, slug, file: d.file, url: d.url, createdAt: d.firstSeen, lastUpdated: d.errataDate ?? d.firstSeen, sha256: d.sha256 };
}

/**
 * Makes D1's Wahapedia rows match the manifest. New and changed rows are always written; a removal of
 * more than MAX_REMOVED_SHARE of the live rows is held back (and reported) unless forced.
 */
export async function reconcile(m: Manifest, store: WahaStore, at: string, force = false): Promise<{ upserted: number; removed: number; heldBack: number }> {
  const rows = new Map((await store.rows()).map((r) => [r.object_id, r]));
  const want = Object.entries(m.docs).map(([id, d]) => rowFor(id, d));
  const stale = want.filter((w) => {
    const r = rows.get(w.objectId);
    return !r || r.removed_at !== null || r.file !== w.file || r.title !== w.title || r.url !== w.url || r.last_updated !== w.lastUpdated;
  });
  const live = [...rows.values()].filter((r) => r.removed_at === null);
  const gone = live.filter((r) => !m.docs[r.object_id]).map((r) => r.object_id);
  if (stale.length) await store.upsert(stale, at);
  if (!force && gone.length > Math.max(3, live.length * MAX_REMOVED_SHARE)) return { upserted: stale.length, removed: 0, heldBack: gone.length };
  if (gone.length) await store.remove(gone, at);
  return { upserted: stale.length, removed: gone.length, heldBack: 0 };
}

/** Opens a document for the indexer from the data repository, only if it is the version D1 describes. */
export function docLoader(dataDir: string, m: Manifest): (doc: IndexDoc) => Promise<PdfHandle> {
  return async (doc) => {
    const entry = m.docs[doc.objectId];
    if (!entry || entry.file !== doc.file) throw new Error("Wahapedia document changed since it was recorded; it is picked up after the next refresh");
    const md = await readFile(docPath(dataDir, entry.path), "utf8");
    if (versionFor(md) !== entry.file) throw new Error("Wahapedia document file doesn't match its manifest entry");
    const page = { page: 1, lines: fromMarkdown(md) };
    return { numPages: 1, page: async () => page, close: async () => {} };
  };
}

const ROWS_PER_INSERT = 11; // 9 bound columns each; D1 allows 100 parameters
const IDS_PER_STATEMENT = 90;

/** WahaStore over the Cloudflare REST API. */
export function restWahaStore(cf: Pick<Cloudflare, "query" | "deleteVectors">): WahaStore {
  return {
    async rows() {
      return cf.query("SELECT object_id, file, title, url, last_updated, removed_at FROM documents WHERE category = ?1", [CATEGORY]);
    },

    async upsert(rows, at) {
      for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
        const batch = rows.slice(i, i + ROWS_PER_INSERT);
        const values = batch
          .map((_, j) => {
            const p = (k: number) => `?${j * 9 + k}`;
            return `(${p(1)}, ${p(2)}, ${p(3)}, '${CATEGORY}', ${p(4)}, ${p(5)}, NULL, ${p(6)}, ${p(7)}, '', ${p(8)}, ${p(9)}, NULL)`;
          })
          .join(", ");
        const params = batch.flatMap((r) => [r.objectId, r.title, r.slug, r.file, r.url, r.createdAt, r.lastUpdated, r.sha256, at]);
        await cf.query(
          `INSERT INTO documents (object_id, title, slug, category, file, url, file_size, created_at, last_updated, r2_key, sha256, fetched_at, removed_at)
           VALUES ${values}
           ON CONFLICT (object_id) DO UPDATE SET title = excluded.title, slug = excluded.slug, category = excluded.category,
             file = excluded.file, url = excluded.url, created_at = excluded.created_at, last_updated = excluded.last_updated,
             sha256 = excluded.sha256, fetched_at = excluded.fetched_at, removed_at = NULL`,
          params,
        );
      }
    },

    async remove(ids, at) {
      for (let i = 0; i < ids.length; i += IDS_PER_STATEMENT) {
        const batch = ids.slice(i, i + IDS_PER_STATEMENT);
        const list = batch.map((_, j) => `?${j + 2}`).join(", ");
        await cf.query(`UPDATE documents SET removed_at = ?1 WHERE object_id IN (${list}) AND category = '${CATEGORY}'`, [at, ...batch]);
        const chunkIds = (await cf.query<{ id: string }>(`SELECT id FROM chunks WHERE doc_id IN (${batch.map((_, j) => `?${j + 1}`).join(", ")})`, batch)).map((r) => r.id);
        // Vectors before their D1 rows, since the rows are how they're found.
        for (let k = 0; k < chunkIds.length; k += IDS_PER_STATEMENT) {
          const part = chunkIds.slice(k, k + IDS_PER_STATEMENT);
          await cf.deleteVectors(part);
          await cf.query(`DELETE FROM chunks WHERE id IN (${part.map((_, j) => `?${j + 1}`).join(", ")})`, part);
        }
        await cf.query(`DELETE FROM index_jobs WHERE object_id IN (${batch.map((_, j) => `?${j + 1}`).join(", ")})`, batch);
      }
    },
  };
}
