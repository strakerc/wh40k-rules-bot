// Faction rules, detachments, stratagems, enhancements, datasheets and the mission deck from
// Wahapedia (wahapedia.ru, Warhammer 40,000 11th edition).
//
// Faction content comes from Wahapedia's own data export (a set of "|"-separated CSV files the
// site publishes for tools like this one) and each faction's own page, so a refresh is about fifty
// requests, not a crawl of 1,300 pages. The mission deck isn't in the export, so that page is read as HTML.
//
// Everything here is pure: it turns the export and the page into documents made of heading and
// body lines, and documents into Markdown and back. The network, the private data repository and
// Cloudflare are in wahapediaSync.ts. Wahapedia reproduces Games Workshop's text, so this public
// repo never holds any of it: the documents live in a private repository and in D1.

import { createHash } from "node:crypto";
import { DEFAULT_CHUNK_OPTIONS } from "../workers/ingest/src/chunk";
import type { Line } from "../workers/ingest/src/extract";
import { decode } from "./rapidIngress";

export const CATEGORY = "wahapedia";
export const BASE = "https://wahapedia.ru";
export const ROOT = `${BASE}/wh40k11ed`;

/** The export files read, by key. Last_update.csv tells us whether anything changed. */
export const EXPORT_FILES = {
  factions: "Factions",
  sources: "Source",
  detachments: "Detachments",
  detachmentAbilities: "Detachment_abilities",
  stratagems: "Stratagems",
  enhancements: "Enhancements",
  abilities: "Abilities",
  datasheets: "Datasheets",
  dsAbilities: "Datasheets_abilities",
  dsKeywords: "Datasheets_keywords",
  dsModels: "Datasheets_models",
  dsOptions: "Datasheets_options",
  dsWargear: "Datasheets_wargear",
  dsComposition: "Datasheets_unit_composition",
  dsLeader: "Datasheets_leader",
} as const;
export type ExportKey = keyof typeof EXPORT_FILES;
export type Row = Record<string, string>;
export type Export = Record<ExportKey, Row[]>;

export const exportUrl = (file: string) => `${ROOT}/${file}.csv`;

// Sizes that make the chunker treat "###" lines as headings and everything else as body text.
const SIZE = { h1: 24, h2: 18, h3: 14, body: 10 } as const;

export interface WahaDoc {
  objectId: string;
  title: string;
  url: string;
  /** Where the Markdown lives in the private data repository, relative to its docs folder. */
  path: string;
  lines: Line[];
  /** The latest GW errata Wahapedia says this text includes (ISO date), when it says. */
  errataDate: string | null;
}

/**
 * Parses one export file: a header row, then one row per line, fields separated by "|" with a
 * trailing "|". A row with too few fields continues on the next line (a field with a line break).
 */
/** Most lines one export row may span; fields with line breaks are rare and short. */
const MAX_JOINED_LINES = 20;

export function parseCsv(text: string): Row[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const header = (lines.shift() ?? "").split("|").map((h) => h.trim());
  // Every line ends with "|", so a whole row has one more field than there are columns.
  const trailing = header.length > 1 && header[header.length - 1] === "";
  while (header.length && header[header.length - 1] === "") header.pop();
  if (!header.length) return [];
  const rows: Row[] = [];
  let pending = "";
  let joined = 0;
  for (const line of lines) {
    pending = pending ? `${pending}\n${line}` : line;
    const fields = pending.split("|");
    if (fields.length < header.length + (trailing ? 1 : 0)) {
      // A short row that never completes would swallow the rows after it: drop it instead.
      if (++joined > MAX_JOINED_LINES) [pending, joined] = ["", 0];
      continue;
    }
    joined = 0;
    const row: Row = {};
    header.forEach((h, i) => (row[h] = (fields[i] ?? "").trim()));
    rows.push(row);
    pending = "";
  }
  return rows;
}

const tagsOut = (s: string) =>
  // Soft hyphens (&shy; or the character itself) only mark where a long word may break.
  decode(s.replace(/<[^>]*>/g, "").replace(/&shy;/gi, "")).replace(/\u00ad/g, "").replace(/[ \t ]+/g, " ").replace(/ ([:,;.])/g, "$1").trim();

/** Turns a field of the site's HTML into plain lines: list items become bullets, fluff is dropped. */
export function htmlToLines(html: string): string[] {
  const marked = html
    .replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<p\b[^>]*\bShowFluff\b[^>]*>[\s\S]*?<\/p>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/td>\s*<td\b[^>]*>/gi, " ")
    .replace(/<\/?(p|li|ul|ol|div|table|tbody|tr|h[1-6]|section|article|dl|dt|dd)\b[^>]*>/gi, "\n");
  return marked.split("\n").map(tagsOut).filter((l) => l && l !== "•");
}

const text = (html: string) => htmlToLines(html).join(" ");

/** "14.10.2026 0:00:00" → "2026-10-14"; Wahapedia writes 01.01.0001 for "no errata". */
export function errataIso(date: string | undefined): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(date ?? "");
  if (!m || Number(m[3]) < 2000) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/** A file-name-safe slug: lowercase ASCII letters, digits and dashes. */
export function slugify(s: string, max = 60): string {
  const slug = s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.slice(0, max).replace(/-+$/, "") || "x";
}

const byLine = (a: Row, b: Row) => Number(a.line || 0) - Number(b.line || 0) || Number(a.line_in_wargear || 0) - Number(b.line_in_wargear || 0);

function group(rows: Row[], key: string): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const r of rows) {
    const k = r[key] ?? "";
    if (!k) continue;
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

/** Collects heading and body lines; a heading is written only once text follows it. */
class Doc {
  readonly lines: Line[] = [];
  private heading: string | null = null;

  section(heading: string) {
    this.heading = heading.replace(/\s+/g, " ").trim();
  }

  add(...texts: (string | null | undefined | false)[]) {
    for (const t of texts) {
      const clean = t ? t.replace(/\s+/g, " ").trim() : "";
      if (!clean) continue;
      if (this.heading) {
        this.lines.push({ text: this.heading, size: SIZE.h3 });
        this.heading = null;
      }
      this.lines.push({ text: clean, size: SIZE.body });
    }
  }
}

/**
 * An enhancement that gives its bearer a weapon ends its text there ("This model has the following weapon:"): the export
 * leaves the weapon's profile out, so it is read from the faction's page (see enhancementWeapons).
 */
const GIVES_WEAPON = /following weapons?\s*[:.]?\s*(?:<\/p>\s*)?$/i;
export const givesWeapon = (e: Row) => GIVES_WEAPON.test((e.description ?? "").trim());

/** An enhancement's name as a key: case, curly quotes and spacing don't count. */
export const enhancementKey = (name: string) => tagsOut(name).replace(/[‘’`´]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();

/** An enhancement the export has no text for at all: its page has it, as it is the weapon's box (TL-4Ø9). */
const hasNoText = (e: Row) => !htmlToLines(e.description ?? "").length;

/** The enhancements of the detachments we index whose weapon has to be read from the faction's page. */
export function weaponEnhancements(exp: Pick<Export, "enhancements" | "detachments">): Row[] {
  const live = new Set(exp.detachments.filter((d) => !SKIPPED_TYPES.test(d.type ?? "")).map((d) => d.id));
  return exp.enhancements.filter((e) => live.has(e.detachment_id) && (givesWeapon(e) || hasNoText(e)));
}

/** The weapons in one of the pages' weapon tables, as lines in the datasheets' style. */
function weaponLines(table: string): string[] {
  const lines: string[] = [];
  // One table can hold a RANGED WEAPONS and a MELEE WEAPONS header row, each above its own weapons.
  let melee = false;
  for (const row of table.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
    if (!/\bclass="dsWeaponRow"/i.test(row[1]!)) {
      if (/MELEE WEAPONS/i.test(row[2]!)) melee = true;
      else if (/RANGED WEAPONS/i.test(row[2]!)) melee = false;
      continue;
    }
    const cells = [...row[2]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]!);
    if (cells.length !== 7) continue;
    const name = tagsOut(/<b\b[^>]*\bdsWeaponName\b[^>]*>([\s\S]*?)<\/b>/i.exec(cells[0]!)?.[1] ?? "");
    const abilities = [...cells[0]!.matchAll(/<span\b[^>]*\bkwbw\b[^>]*>([\s\S]*?)<\/span>(?=\s*(?:<span\b[^>]*\bkwbw\b|<\/span>\s*$))/gi)]
      .map((a) => tagsOut(a[1]!)).filter(Boolean);
    const [range, a, skill, str, ap, dmg] = cells.slice(1).map((c) => tagsOut(c));
    if (!name) continue;
    const isMelee = melee || /^melee$/i.test(range ?? "");
    const stats = [isMelee ? "Melee" : `Range ${range}`, `A ${a}`, `${isMelee ? "WS" : "BS"} ${skill}`, `S ${str}`, `AP ${ap}`, `D ${dmg}`].join(", ");
    lines.push(`${name}: ${stats}${abilities.length ? ` [${abilities.join(", ")}]` : ""}`);
  }
  return lines;
}

/** Most weapon profiles one enhancement gives; more means we are reading something other than its table. */
const MAX_ENHANCEMENT_WEAPONS = 4;

/**
 * The weapons each enhancement on a faction page gives, by enhancement name (see enhancementKey), as lines in the
 * datasheets' style ("Big Sword: Melee, A 6, WS 2+, S 7, AP -3, D 3 [Lethal Hits]"), followed by any rule printed
 * under the table for one of its abilities. For the enhancements in `whole` (by key), which the export has no text for,
 * the text above the table comes first. An enhancement named twice on the page with different weapons is left out
 * rather than guessed at.
 */
export function enhancementWeapons(html: string, whole: ReadonlySet<string> = new Set()): Map<string, string[]> {
  const page = html.replace(/<(script|style|svg|noscript|select|form|button)\b[\s\S]*?<\/\1>/gi, "");
  const out = new Map<string, string[]>();
  const clash = new Set<string>();
  const boxes = [...page.matchAll(/<ul\b[^>]*\bclass="EnhancementsPts"[^>]*>\s*<li\b[^>]*>\s*<span\b[^>]*>([\s\S]*?)<\/span>/gi)];
  for (const [i, m] of boxes.entries()) {
    // The enhancement's own box ends where its layout table does, and before the next enhancement's; its weapon table
    // is the last table inside.
    const rest = page.slice(m.index, boxes[i + 1]?.index);
    const end = rest.search(/<\/tbody>\s*<\/tbody>\s*<\/table>/i);
    if (end < 0) continue;
    const block = rest.slice(0, end);
    // An upgrade's "UPGRADE" tag sits inside the name's span: the name is the text before it.
    const key = enhancementKey(m[1]!.replace(/<span\b[^>]*\bEnhUpgrade\b[\s\S]*$/i, ""));
    const tables = [...block.matchAll(/<table\b[^>]*\bclass="wTable"[^>]*>[\s\S]*?<\/table>/gi)];
    if (!key || !tables.length) continue;
    const lines = tables.flatMap((t) => weaponLines(t[0]));
    if (!lines.length || lines.length > MAX_ENHANCEMENT_WEAPONS) continue;
    // A rule printed under the table, such as what a weapon's own ability does.
    const last = tables[tables.length - 1]!;
    lines.push(...htmlToLines(block.slice(last.index! + last[0].length)));
    if (whole.has(key)) lines.unshift(...htmlToLines(block.slice(block.indexOf("</ul>") + 5, tables[0]!.index)));
    const prev = out.get(key);
    if (prev && prev.join("\n") !== lines.join("\n")) clash.add(key);
    else out.set(key, lines);
  }
  for (const key of clash) out.delete(key);
  return out;
}

/**
 * A faction's army rules: `whole` when they are the document as it was last written, for a page that can't be read, with
 * the errata date it had then. Once they are `old` too, the export's text is used for every rule it has.
 */
export interface ArmyPage {
  rules: Line[];
  errataDate?: string | null;
  whole?: boolean;
  old?: boolean;
}
/**
 * The names an army rule's heading can stand for, as keys: also without what the page adds to a name ("Oaths (Red Hands)"
 * is "Oaths"), and either part of "Oaths: Vows".
 */
const ruleNames = (heading: string) => [heading, ...heading.split(": ")].map(enhancementKey)
  .flatMap((name) => [name, name.replace(/(?:\s*\([^()]*\))+$/, "")]);

/** Army rules without the sections named, by key. */
function withoutRules(rules: Line[], names: ReadonlySet<string>): Line[] {
  let drop = false;
  return rules.filter((l) => {
    if (l.size === SIZE.h3) drop = ruleNames(l.text).some((n) => names.has(n));
    return !drop;
  });
}

/** A line in capitals, such as the name of an ability in a list ("SALVUS") or what kind it is ("KA'TAH ABILITY"). */
const isName = (l: Line) => /^['‘’“"]?\p{Lu}[\p{Lu}\d '‘’“”"(),.!?&/–-]{2,59}(?: \(D6 result [^()]+\))?$/u.test(l.text);

/**
 * Army rules with a long section's heading repeated where the chunker would otherwise cut it in the middle of an ability.
 * The chunker cuts wherever a chunk is full: an ability's name could end one chunk and its text start the next, where no
 * search finds it by name. Here the cut comes before the last name that fits. Text with no names in capitals, and an
 * ability too long for one chunk, is left to the chunker.
 */
export function cutAtNames(lines: Line[]): Line[] {
  const out: Line[] = [];
  let heading: Line | null = null;
  let part: Line[] = []; // the lines of the chunk being filled
  const size = (ls: Line[]) => ls.reduce((n, l) => n + l.text.length + 1, 0);
  for (const l of lines) {
    if (l.size !== SIZE.body) {
      out.push(...part, l);
      [heading, part] = [l, []];
      continue;
    }
    // The chunker's own sum: when this line doesn't fit, it starts the next chunk.
    if (part.length && size(part) + l.text.length > DEFAULT_CHUNK_OPTIONS.maxChars) {
      let at = isName(l) ? part.length : part.map(isName).lastIndexOf(true);
      // The first of the capitals in a row: the name, not the kind under it.
      while (at > 0 && isName(part[at - 1]!)) at--;
      const cut = heading && at > 0 && size(part.slice(at)) + l.text.length <= DEFAULT_CHUNK_OPTIONS.maxChars;
      out.push(...part.slice(0, cut ? at : undefined), ...(cut ? [{ ...heading! }] : []));
      part = cut ? part.slice(at) : [];
    }
    part.push(l);
  }
  return [...out, ...part];
}

export const armyDocId = (factionId: string) => `wp::army::${factionId}`;

/** Every faction's own page, by faction id: only a page on Wahapedia's 11th edition faction pages, null for any other link. */
export function factionPages(exp: Pick<Export, "factions">): { factionId: string; url: string | null }[] {
  const page = new RegExp(`^${ROOT.replace(/\./g, "\\.")}/factions/[a-z0-9-]+/?$`);
  return exp.factions.filter((f) => f.id && f.name).map((f) => ({ factionId: f.id!, url: page.test(f.link ?? "") ? f.link!.replace(/\/?$/, "/") : null }));
}

/** Battle formats we don't index: their detachments and stratagems only apply in that format. */
const SKIPPED_TYPES = /^boarding actions/i;
/**
 * Warhammer Legends datasheets, most of which are left out to save embedding budget: only those of the armies whose
 * Legends are in the official app are read, and each says that it is one.
 */
const LEGENDS = /legends/i;
const READ_LEGENDS = /^(?:Space Marines|Orks|Adeptus Custodes) \(Warhammer Legends\)$/i;
const skippedSource = (name: string) => LEGENDS.test(name) && !READ_LEGENDS.test(name);

/**
 * Builds the faction documents from the export: one with each faction's army rules, one per
 * detachment (its rules, enhancements and stratagems) and one per datasheet. `weapons` holds, by faction id, the
 * weapons the enhancements on that faction's page give (see enhancementWeapons), which the export leaves out, and
 * `armies` its army rules as that page has them (see parseArmyRules).
 */
export function buildFactionDocs(
  exp: Export, weapons: ReadonlyMap<string, ReadonlyMap<string, string[]>> = new Map(), armies: ReadonlyMap<string, ArmyPage> = new Map(),
): WahaDoc[] {
  const factions = new Map(exp.factions.filter((f) => f.id && f.name).map((f) => [f.id!, f]));
  const sources = new Map(exp.sources.map((s) => [s.id!, s]));
  // A faction's own book (its codex or faction pack entry) says which errata Wahapedia has applied.
  const factionErrata = new Map<string, string | null>();
  for (const [id, f] of factions) {
    const own = exp.sources.find((s) => s.name === f.name && s.edition === "11");
    factionErrata.set(id, errataIso(own?.errata_date));
  }
  const factionUrl = (id: string) => {
    const link = factions.get(id)?.link ?? "";
    return link.startsWith(`${ROOT}/`) ? link : ROOT;
  };
  // The faction's folder: its page name on Wahapedia, or its name and id if the link looks odd.
  const factionSlug = (id: string) => {
    const link = factions.get(id)?.link ?? "";
    const m = new RegExp(`^${ROOT.replace(/\./g, "\\.")}/factions/([^/?#]+)/?$`).exec(link);
    return m ? slugify(m[1]!) : `${slugify(factions.get(id)?.name ?? "")}-${slugify(id)}`;
  };
  const docs: WahaDoc[] = [];

  // Army rules: those on the faction's page, then the faction abilities of the export the page doesn't have (Dark Pacts for
  // units shared with another army). The export alone leaves out some rules, and everything drawn as a picture or a table.
  const abilities = new Map(exp.abilities.map((a) => [a.id!, a]));
  const shared = group(exp.abilities, "faction_id");
  for (const [fid, f] of factions) {
    const page = armies.get(fid);
    const d = new Doc();
    const rows = shared.get(fid) ?? [];
    const rules = page?.old
      ? withoutRules(page.rules, new Set(rows.filter((a) => htmlToLines(a.description ?? "").length).map((a) => enhancementKey(a.name ?? ""))))
      : page?.rules ?? [];
    const onPage = new Set(rules.filter((l) => l.size === SIZE.h3).flatMap((l) => ruleNames(l.text)));
    for (const a of page?.whole && !page.old ? [] : rows) {
      if (onPage.has(enhancementKey(a.name ?? ""))) continue;
      d.section(a.name ?? "");
      d.add(...htmlToLines(a.description ?? ""));
    }
    const lines = cutAtNames([...rules, ...d.lines]);
    if (!lines.length) continue;
    docs.push({ objectId: armyDocId(fid), title: `Wahapedia: ${f.name} - Army rules`, url: factionUrl(fid), path: `${factionSlug(fid)}/army-rules.md`, lines, errataDate: (page?.whole && !page.old ? page.errataDate : factionErrata.get(fid)) ?? null });
  }

  // Detachments.
  const detAbilities = group(exp.detachmentAbilities, "detachment_id");
  const enhancements = group(exp.enhancements, "detachment_id");
  const stratagems = group(exp.stratagems, "detachment_id");
  for (const det of exp.detachments) {
    const f = factions.get(det.faction_id ?? "");
    if (!f || !det.id || !det.name || SKIPPED_TYPES.test(det.type ?? "")) continue;
    const d = new Doc();
    d.section(`Detachment: ${det.name}`);
    d.add(
      [det.force_disposition && `Force Disposition: ${det.force_disposition}.`, det.dp && `Detachment Points: ${det.dp}.`].filter(Boolean).join(" ") ||
        `${f.name} detachment.`,
    );
    for (const a of detAbilities.get(det.id) ?? []) {
      d.section(`Detachment rule: ${a.name}`);
      d.add(...htmlToLines(a.description ?? ""));
    }
    for (const e of enhancements.get(det.id) ?? []) {
      const cost = e.cost ? ` (${e.cost} pts)` : "";
      d.section(`${e.upgrade === "true" ? "Upgrade" : "Enhancement"}: ${e.name}${cost}`);
      d.add(...htmlToLines(e.support_leader ?? ""), ...htmlToLines(e.description ?? ""));
      if (givesWeapon(e) || hasNoText(e)) {
        // Not the text above the table again, read for another enhancement of the same name (see enhancementWeapons).
        const text = htmlToLines(e.description ?? "");
        d.add(...(weapons.get(e.faction_id ?? "")?.get(enhancementKey(e.name ?? "")) ?? []).filter((l) => !text.includes(l)));
      }
    }
    for (const s of stratagems.get(det.id) ?? []) {
      if (SKIPPED_TYPES.test(s.type ?? "")) continue;
      const cp = s.cp_cost ? ` (${s.cp_cost}CP)` : "";
      d.section(`Stratagem: ${s.name}${cp}`);
      d.add([s.type, s.turn, s.phase].filter(Boolean).join(", "), ...htmlToLines(s.description ?? ""));
    }
    docs.push({
      objectId: `wp::det::${det.id}`,
      title: `Wahapedia: ${f.name} - ${det.name}`,
      url: factionUrl(det.faction_id!),
      path: `${factionSlug(det.faction_id!)}/detachments/${slugify(det.name)}-${slugify(det.id)}.md`,
      lines: d.lines,
      errataDate: factionErrata.get(det.faction_id!) ?? null,
    });
  }

  // Datasheets.
  const names = new Map(exp.datasheets.map((s) => [s.id!, s.name ?? ""]));
  const models = group(exp.dsModels, "datasheet_id");
  const keywords = group(exp.dsKeywords, "datasheet_id");
  const wargear = group(exp.dsWargear, "datasheet_id");
  const dsAbilities = group(exp.dsAbilities, "datasheet_id");
  const options = group(exp.dsOptions, "datasheet_id");
  const composition = group(exp.dsComposition, "datasheet_id");
  const leads = group(exp.dsLeader, "leader_id");
  const ledBy = group(exp.dsLeader, "attached_id");
  for (const ds of exp.datasheets) {
    const f = factions.get(ds.faction_id ?? "");
    const source = sources.get(ds.source_id ?? "");
    if (!f || !ds.id || !ds.name || ds.virtual === "true" || skippedSource(source?.name ?? "")) continue;
    const d = new Doc();
    const id = ds.id;

    d.section(ds.name);
    for (const m of [...(models.get(id) ?? [])].sort(byLine)) {
      const stats = [["M", m.M], ["T", m.T], ["Sv", m.Sv], ["W", m.W], ["Ld", m.Ld], ["OC", m.OC]].filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(", ");
      const inv = m.inv_sv && m.inv_sv !== "-" ? `; invulnerable save ${m.inv_sv}+${m.inv_sv_descr ? ` (${text(m.inv_sv_descr)})` : ""}` : "";
      d.add(`${m.name}: ${stats}${inv}${m.base_size ? `; base ${m.base_size}` : ""}`);
    }
    const kw = keywords.get(id) ?? [];
    const kwList = (faction: boolean) =>
      kw.filter((k) => (k.is_faction_keyword === "true") === faction).map((k) => (k.model ? `${k.keyword} (${k.model})` : k.keyword)).join(", ");
    d.add(kwList(false) && `Keywords: ${kwList(false)}`, kwList(true) && `Faction keywords: ${kwList(true)}`);
    if (ds.role) d.add(`Battlefield role: ${ds.role}`);
    if (LEGENDS.test(source?.name ?? "")) d.add("This is a Warhammer Legends datasheet.");
    // The Titans' army rules let each datasheet stand for its Chaos version, which Wahapedia has no page for.
    if (shared.get(ds.faction_id!)?.some((a) => /^titanicus traitoris$/i.test(a.name ?? ""))) {
      d.add(`Also the datasheet of the Chaos ${ds.name}: a TITANICUS TRAITORIS model, with CHAOS in place of every IMPERIUM keyword (army rule: Titanicus Traitoris).`);
    }

    d.section("Wargear");
    for (const w of [...(wargear.get(id) ?? [])].sort(byLine)) {
      const melee = /melee/i.test(w.type ?? "") || /melee/i.test(w.range ?? "");
      const skill = w.BS_WS ? `${melee ? "WS" : "BS"} ${/^\d$/.test(w.BS_WS) ? `${w.BS_WS}+` : w.BS_WS}` : "";
      const stats = [melee ? "Melee" : w.range && `Range ${w.range}`, w.A && `A ${w.A}`, skill, w.S && `S ${w.S}`, w.AP && `AP ${w.AP}`, w.D && `D ${w.D}`].filter(Boolean).join(", ");
      const rules = w.description ? ` [${text(w.description)}]` : "";
      d.add(`${w.dice ? `${w.dice}: ` : ""}${w.name}: ${stats}${rules}`);
    }

    d.section("Abilities");
    const named: Record<string, string[]> = {};
    for (const a of [...(dsAbilities.get(id) ?? [])].sort(byLine)) {
      const shared = a.ability_id ? abilities.get(a.ability_id) : undefined;
      const name = `${shared?.name ?? a.name ?? ""}${a.parameter ? ` ${a.parameter}` : ""}`.trim();
      const who = a.model ? ` (${a.model})` : "";
      // Core and faction abilities are written out in the Core Rules and the army rules.
      if (/^(core|faction)$/i.test(a.type ?? "")) {
        if (name) (named[a.type!] ??= []).push(`${name}${who}`);
        continue;
      }
      const body = text(a.description || shared?.description || "");
      const label = /wargear/i.test(a.type ?? "") ? `Wargear ability, ${name}` : name;
      d.add(body ? `${label}${who}: ${body}` : `${label}${who}`);
    }
    for (const [type, list] of Object.entries(named)) d.add(`${type[0]!.toUpperCase()}${type.slice(1).toLowerCase()}: ${list.join(", ")}`);
    if (ds.damaged_w) d.add(`Damaged (${ds.damaged_w}): ${text(ds.damaged_description ?? "")}`);

    d.section("Unit composition");
    for (const c of [...(composition.get(id) ?? [])].sort(byLine)) d.add(text(c.description ?? ""));
    d.add(ds.loadout && text(ds.loadout), ds.transport && `Transport: ${text(ds.transport)}`);
    for (const o of [...(options.get(id) ?? [])].sort(byLine)) d.add(`Wargear option: ${text(o.description ?? "")}`);
    const leadNames = (leads.get(id) ?? []).map((l) => names.get(l.attached_id ?? "")).filter(Boolean);
    if (leadNames.length) d.add(`${ds.is_support === "true" ? "Support" : "Leader"}: this model can be attached to ${leadNames.join(", ")}.`, ds.leader_footer && text(ds.leader_footer));
    const ledNames = (ledBy.get(id) ?? []).map((l) => names.get(l.leader_id ?? "")).filter(Boolean);
    if (ledNames.length) d.add(`Can be led by: ${ledNames.join(", ")}.`);

    if (!d.lines.length) continue;
    docs.push({
      objectId: `wp::unit::${id}`,
      title: `Wahapedia: ${f.name} - ${ds.name}${LEGENDS.test(source?.name ?? "") ? " (Warhammer Legends)" : ""}`,
      url: ds.link?.startsWith(`${ROOT}/`) ? ds.link : factionUrl(ds.faction_id!),
      path: `${factionSlug(ds.faction_id!)}/units/${slugify(ds.name)}-${slugify(id)}.md`,
      lines: d.lines,
      errataDate: errataIso(source?.errata_date) ?? factionErrata.get(ds.faction_id!) ?? null,
    });
  }
  return docs;
}

/** The newest mission deck page listed in the site map (".../the-rules/mission-deck-2026-27"), with its last-modified time. */
export function missionPages(sitemap: string): { url: string; lastmod: string | null }[] {
  const out: { url: string; lastmod: string | null }[] = [];
  for (const m of sitemap.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)) {
    const url = m[1]!.trim().replace(/\/$/, "");
    if (/^https:\/\/wahapedia\.ru\/wh40k11ed\/the-rules\/mission-deck-[0-9-]+$/.test(url)) out.push({ url, lastmod: m[2]?.trim() ?? null });
  }
  return out.sort((a, b) => b.url.localeCompare(a.url)).slice(0, 1);
}

/** Sections of the mission page that are site furniture or an interactive tool, not rules. */
const SKIPPED_SECTIONS = /^(books|mission generator|disable ads)$/i;

/** Reads the mission deck page: the mission sequence, its FAQ and every card in the decks. */
export function parseMissionPage(url: string, html: string): WahaDoc | null {
  const start = html.search(/<h1\b/);
  if (start < 0) return null;
  let body = html.slice(start);
  const end = body.search(/<!--noindex-->|class="tooltip_templates"|<footer\b/);
  if (end > 0) body = body.slice(0, end);
  body = body.replace(/<(script|style|svg|noscript|select|form|button)\b[\s\S]*?<\/\1>/gi, "");
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(body);
  const name = tagsOut(h1?.[1] ?? "");
  if (!name) return null;
  body = body.slice((h1?.index ?? 0) + (h1?.[0].length ?? 0));

  const marked = body
    .replace(/<p\b[^>]*\bShowFluff\b[^>]*>[\s\S]*?<\/p>/gi, "")
    // Section headings (h2, and h3 that start a part of the page) and item headings (other h3, cards).
    .replace(/<h([23])\b([^>]*)>([\s\S]*?)<\/h\1>/gi, (_, level: string, attrs: string, inner: string) =>
      `\n\u0001${level === "2" || /outline_header/.test(attrs) ? "S" : "I"}${tagsOut(inner)}\n`)
    .replace(/<div class="ca7Name">([\s\S]*?)<\/div>/gi, (_, inner: string) => `\n\u0001I${tagsOut(inner)}\n`)
    .replace(/<\/span>/gi, "</span> ")
    // FAQ entries are a table: a "Q:" or "A:" cell, then the text.
    .replace(/<td\b[^>]*\bclass="faq_([QA])"[^>]*>[\s\S]*?<\/td>/gi, (_, qa: string) => `\n${qa}: `)
    .replace(/<\/td>\s*<td\b[^>]*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/?(p|li|ul|ol|div|section|article|header|dl|dt|dd|tr|table|tbody|h[1-6])\b[^>]*>/gi, "\n");

  const d = new Doc();
  let section: string | null = null;
  let skipping = false;
  for (const raw of marked.split("\n")) {
    if (raw.startsWith("\u0001")) {
      const t = raw.slice(2).trim();
      if (!t) continue;
      if (raw[1] === "S") {
        section = t;
        skipping = SKIPPED_SECTIONS.test(t);
        if (!skipping) d.section(t);
      } else if (!skipping) {
        d.section(section ? `${section}: ${t}` : t);
      }
      continue;
    }
    // Skip the contents list above the first section, step numbers, and the opponent label of a card's force disposition icons.
    if (skipping || section === null) continue;
    if (/^\s*(\d{1,2}|Opponent)\s*$/.test(raw.replace(/<[^>]*>/g, ""))) continue;
    // "Q: …" and "A: …" come with the cell's text on the next lines; join them up.
    const t = tagsOut(raw).replace(/^([QA]):\s*$/, "$1:");
    if (t) d.add(t);
  }
  const lines = joinFaq(d.lines);
  if (lines.filter((l) => l.size === SIZE.body).length < 20) return null;
  const slug = slugify(url.split("/").pop() ?? "missions");
  return { objectId: `wp::mission::${slug}`, title: `Wahapedia: ${name}`, url, path: `missions/${slug}.md`, lines, errataDate: null };
}

/** The Core Rules page on Wahapedia. */
export const CORE_RULES_URL = `${ROOT}/the-rules/core-rules`;
export const CORE_RULES_DOC = "wp::rules::core-rules-app-only";
/**
 * The Core Rules sections Games Workshop publishes only in the Warhammer 40,000 app, not in the
 * Core Rules PDF (which stops at section 24 and the Rules Appendix), by their anchor on Wahapedia's
 * page. Only these are read: the other sections come from the official PDF, which always wins.
 */
const APP_ONLY_SECTIONS = new Set(["Muster-Armies"]);
/** Most body lines the app-only sections should come to (section 25 is about 40); far more means the page layout changed under us. */
const MAX_CORE_BODY_LINES = 300;
/** Where the page's content ends: the tooltip templates and the footer. */
const CONTENT_END = /(?:<!--noindex-->\s*)?<[^<>]*\bclass="[^"]*\btooltip_templates\b|<footer\b/i;
/** A section heading: an <h2> with an id (an attribute of its own, not data-id). */
const SECTION_H2 = /<h2\b[^>]*\sid="([^"]*)"[^>]*>/gi;

/** The Core Rules page's entry in the site map; the page itself (with no last-modified time) when it isn't listed. */
export function coreRulesPage(sitemap: string): { url: string; lastmod: string | null } {
  for (const m of sitemap.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)) {
    if (m[1]!.trim().replace(/\/$/, "") === CORE_RULES_URL) return { url: CORE_RULES_URL, lastmod: m[2]?.trim() ?? null };
  }
  return { url: CORE_RULES_URL, lastmod: null };
}

/** "Select Battle Size <span class="h_number">25.03</span>" → "25.03 Select Battle Size"; the number is null when there's none. */
function numberedHeading(inner: string): { name: string; number: string | null } {
  const num = /<(?:span|div)\b[^>]*\bclass="h_number(?:_red)?"[^>]*>([\s\S]*?)<\/(?:span|div)>/i.exec(inner);
  const name = tagsOut(num ? inner.replace(num[0], "") : inner);
  const number = num ? tagsOut(num[1]!) : "";
  return { name, number: /^\d{1,2}(\.\d{1,2})*$/.test(number) ? number : null };
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const NUMERIC = /^[\d.,+\-"'%]+$/;
/** Markup that makes a cell more than a short value (a line break is fine): then the table is page layout, not data. */
const BLOCK_IN_CELL = /<(p|div|ul|ol|li|h[1-6]|table)\b|\u0001/i;

/**
 * A data table as lines a reader can follow out of context: with a header row, each other row
 * becomes "STRIKE FORCE: Points Total 2000, Enhancement Limit 4" (a bare column of numbers is no
 * use to an answer); without one, each row is its cells joined up. A table used for page layout
 * (its cells hold paragraphs, lists or headings) is unwrapped and its content left as it was.
 * The result is still HTML, escaped, since the rest of the page is read after this.
 */
function tableLines(table: string): string {
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1]!.matchAll(/<(t[dh])\b([^>]*)>([\s\S]*?)<\/\1>/gi)]);
  if (rows.length < 2 || rows.some((r) => r.some((c) => BLOCK_IN_CELL.test(c[3]!)))) {
    return table.replace(/<\/?(table|tbody|thead|tr|td|th)\b[^>]*>/gi, "\n");
  }
  const cells = rows.map((r) => r.map((c) => tagsOut(c[3]!.replace(/<br\s*\/?>/gi, " "))));
  // Cells spanning rows, or columns of the header, would put values under the wrong column names: such a table gets
  // none. A row with a cell spanning columns (a note across the table) is left as it is.
  const spanned = (r: RegExpExecArray[], kind: "row" | "col") => r.some((c) => (kind === "row" ? /\browspan\b/i : /\bcolspan\b/i).test(c[2]!));
  const spans = rows.some((r) => spanned(r, "row")) || spanned(rows[0]!, "col");
  const [head, ...body] = cells;
  // The first row names the columns when it's marked as a header, or when it has no numbers and the rows below
  // do. It labels the rows with as many cells as it has; others (a note across the table) are left as they are.
  const fits = (r: string[], i: number) => r.length === head!.length && !spanned(rows[i + 1]!, "col");
  const headed = !spans && head!.length >= 2 && body.some(fits) &&
    (rows[0]!.every((c) => c[1]!.toLowerCase() === "th") || (!head!.some((v) => NUMERIC.test(v)) && body.some((r, i) => fits(r, i) && r.some((v) => NUMERIC.test(v)))));
  const out = headed
    ? body.map((r, i) => (fits(r, i) ? `${r[0]}: ${r.slice(1).map((v, i) => `${head![i + 1]} ${v}`).join(", ")}` : r.filter(Boolean).join(" ")))
    : cells.map((r) => r.filter(Boolean).join(" "));
  return out.map((l) => `\n${escapeHtml(l)}\n`).join("");
}

/**
 * Reads the app-only sections of the Core Rules page (Muster Armies: battle sizes, the enhancement
 * limit, how to fill an army roster) into one document. Headings carry their section numbers, so
 * answers can cite "25.03 Select Battle Size"; an unnumbered step belongs to the numbered section
 * before it ("25.04 Fill Your Army Roster: Select Enhancements"). Null when they aren't on the page,
 * or when far more than they should be is.
 */
export function parseCoreRulesPage(url: string, html: string): WahaDoc | null {
  // Each app-only section runs from its own <h2> to the next section's <h2>, or to the end of the page's
  // content (searched for after the section, since the page has tooltip templates near the top too).
  // Ad and navigation blocks go first, so a heading inside one can't end the section early.
  const page = html.replace(/<(script|style|svg|noscript|select|form|button)\b[\s\S]*?<\/\1>/gi, "");
  let body = "";
  for (const h of page.matchAll(SECTION_H2)) {
    if (!APP_ONLY_SECTIONS.has(h[1]!)) continue;
    let rest = page.slice(h.index);
    const end = rest.search(CONTENT_END);
    if (end >= 0) rest = rest.slice(0, end);
    // A block is an opening marker, no other opening marker, then its closing one; a marker left over is dropped on its own.
    rest = rest.replace(/<!--noindex-->(?:(?!<!--noindex-->)[\s\S])*?<!--\/noindex-->/gi, "").replace(/<!--\/?noindex-->/gi, "");
    const next = [...rest.matchAll(SECTION_H2)].find((m) => m.index > 0);
    body += next ? rest.slice(0, next.index) : rest;
  }
  if (!body) return null;
  const marked = markRulesBody(body, (level, _attrs, inner) => {
    const { name, number } = numberedHeading(inner);
    return `${level === "2" || number ? "S" : "I"}${number ? `${number} ` : ""}${name}`;
  });

  const d = new Doc();
  let section: string | null = null;
  for (const raw of marked) {
    if (raw.startsWith("\u0001")) {
      const t = raw.slice(2).trim();
      if (!t) continue;
      if (raw[1] === "S") d.section((section = t));
      else d.section(section ? `${section}: ${t}` : t);
      continue;
    }
    if (section === null) continue;
    const t = tagsOut(raw).replace(/^([QA]):\s*$/, "$1:");
    if (t) d.add(t);
  }
  const lines = joinFaq(d.lines);
  const bodyLines = lines.filter((l) => l.size === SIZE.body).length;
  if (bodyLines < 5 || bodyLines > MAX_CORE_BODY_LINES) return null;
  return { objectId: CORE_RULES_DOC, title: "Wahapedia: Core Rules - Muster Armies (app-only sections)", url, path: "rules/core-rules-app-only.md", lines, errataDate: null };
}

/**
 * A rules page's content as lines, ready to read: fluff and the FAQ toggles dropped, each <h2>/<h3> turned into a
 * marker line ("\u0001" then what `mark` returns for it: "S…" starts a section, "I…" an item inside it, "X" a part
 * that isn't read), data tables written row by row (see tableLines), FAQ entries as "Q:" and "A:" lines and list
 * items as bullets.
 */
function markRulesBody(body: string, mark: (level: string, attrs: string, inner: string) => string): string[] {
  body = body
    .replace(/<p\b[^>]*\bShowFluff\b[^>]*>[\s\S]*?<\/p>/gi, "")
    // The FAQ's "Show"/"Hide" toggle.
    .replace(/<span\b[^>]*\bFaqErrataToggleText\b[^>]*>[\s\S]*?<\/span>/gi, "")
    // Headings become markers first, so a heading inside a layout table survives it.
    .replace(/<h([23])\b([^>]*)>([\s\S]*?)<\/h\1>/gi, (_, level: string, attrs: string, inner: string) => `\n\u0001${mark(level, attrs, inner)}\n`);
  // Innermost tables first (the battle size table sits inside a layout table). FAQ entries are tables too, read below.
  // One table per pass, so at most as many passes as tables.
  for (let left = (body.match(/<table\b/gi)?.length ?? 0) + 1; left > 0; left--) {
    const next = body.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/i, (t: string) =>
      // Only the table's own cells count: an FAQ table already found inside it doesn't make it one.
      /\bfaq_[QA]\b/.test(t.replace(/<faqtable\b[\s\S]*?<\/faqtable>/gi, "")) ? t.replace(/<(\/?)table\b/gi, "<$1faqtable") : tableLines(t));
    if (next === body) break;
    body = next;
  }
  body = body.replace(/<(\/?)faqtable\b/gi, "<$1table");

  // Unlike the mission cards, spans here are keywords inside running text ("<span>Enhancement</span>s"), so they add no spaces.
  return body
    .replace(/<td\b[^>]*\bclass="faq_([QA])"[^>]*>[\s\S]*?<\/td>/gi, (_, qa: string) => `\n${qa}: `)
    .replace(/<\/td>\s*<td\b[^>]*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/?(p|li|ul|ol|div|section|article|header|dl|dt|dd|tr|table|tbody|h[1-6])\b[^>]*>/gi, "\n")
    .split("\n");
}

/** The sections of a faction's page that hold its army rules, by their anchor: "Drones" is the T'au's wargear rules. */
const ARMY_SECTIONS = /<h2\b(?=[^>]*\sid="(?:Army-Rules|Drones)")[^>]*>/gi;
/** Any section of a faction's page: the army rules, each detachment, and so on. */
const PAGE_SECTION = /<h2\b[^>]*\bclass="[^"]*\boutline_header\b[^"]*"[^>]*>/gi;
/** Most body lines a faction's army rules should come to (about 150 at most); far more means the page layout changed. */
const MAX_ARMY_BODY_LINES = 500;
/** Even the shortest have five; fewer means the page no longer holds the rules themselves. */
const MIN_ARMY_BODY_LINES = 3;

/** Rules the page prints as a picture, by the picture's file name. */
const PICTURES: Record<string, string> = {
  "ContagionRange1.png": '1st battle round: Contagion Range is 3"',
  "ContagionRange2.png": '2nd battle round: Contagion Range is 6"',
  "ContagionRange3.png": '3rd battle round onwards: Contagion Range is 9"',
  "plusts.png": "+ one more D6", // Channel the Warp, in the Psychic test sequence
};

/** A table row of two cells: an option and, as pictures, the D6 results that pick it. */
const OPTION_ROW = /<tr\b[^>]*>\s*<td\b[^>]*>((?:(?!<\/?td\b)[\s\S])*)<\/td>\s*<td\b[^>]*>((?:(?!<\/?td\b)[\s\S])*?\/d[1-6]\.png"(?:(?!<\/?td\b)[\s\S])*)<\/td>\s*<\/tr>/gi;

/** Dice drawn side by side as words: two of a kind is "a double 4+", three "any triple" (every number is 1 or more). */
function diceWords(dice: string): string {
  const one = (part: string) => {
    const n = [...part.matchAll(/cruD(\d)w/g)].map((m) => m[1]!);
    const kind = ({ 2: "double", 3: "triple" } as Record<number, string>)[n.length];
    const plus = /cruPlusw/.test(part) ? "+" : "";
    if (!kind || new Set(n).size > 1) return n.map((v) => v + plus).join(", ");
    return n[0] === "1" && plus ? `any ${kind}` : `a ${kind} ${n[0]}${plus}`;
  };
  return dice.split(/<div\b[^>]*\bcruORw\b[^>]*>/).map(one).filter(Boolean).join(" or ");
}

/** Whether a page came through to its end. */
export const isWholePage = (html: string) => /<\/html>/i.test(html);

/** A weapon table as lines: its weapons, then any other row's text (a rule printed in the table). Not a weapon table: as it is. */
function weaponTable(table: string): string {
  const weapons = weaponLines(table);
  if (!weapons.length) return table;
  // Besides the header rows, a weapon has its name in a row of its own for narrow screens.
  const others = [...table.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)]
    .filter((r) => !/\b(?:dsWeaponRow|wTable2_long)\b/.test(r[1]!) && !/\bwTable_WEAPON\b/.test(r[2]!)).flatMap((r) => htmlToLines(r[2]!));
  return [...weapons, ...others].map((l) => `<br>${escapeHtml(l)}<br>`).join("");
}

/**
 * Reads the army rules from a faction's page. The export leaves some out altogether (Martial Ka'tah) and loses whatever
 * the page shows as a picture, dice or a table: the Contagion Range of each battle round, the dice a Blessing of Khorne
 * needs, a drone's weapon. A rule only one Chapter or subfaction has says whose it is, as the page's logo does. Null
 * when the page is cut off, has no army rules section, or has far more or less in it than there should be.
 */
export function parseArmyRules(html: string): Line[] | null {
  if (!isWholePage(html)) return null;
  const page = html.replace(/<(script|style|svg|noscript|select|form|button)\b[\s\S]*?<\/\1>/gi, "")
    // Ads and navigation, whose own headings would end a section early.
    .replace(/<!--noindex-->(?:(?!<!--noindex-->)[\s\S])*?<!--\/noindex-->/gi, "").replace(/<!--\/?noindex-->/gi, "");
  let body = "";
  for (const h of page.matchAll(ARMY_SECTIONS)) {
    let rest = page.slice(h.index);
    const next = [...rest.matchAll(PAGE_SECTION)].find((m) => m.index > 0);
    if (next) rest = rest.slice(0, next.index);
    const end = rest.search(CONTENT_END);
    if (end >= 0) rest = rest.slice(0, end);
    body += rest;
  }
  if (!/<h2\b[^>]*\sid="Army-Rules"/i.test(body)) return null;
  body = body
    .replace(/<table\b[^>]*\bclass="wTable"[^>]*>[\s\S]*?<\/table>/gi, weaponTable)
    .replace(/<div class="cruWEwrap">((?:\s*<div class="cru\w+">\s*<\/div>)+)\s*<\/div>/gi, (_, dice: string) => `<br>Requires ${diceWords(dice)}<br>`)
    .replace(/<div class="cruD6wrap">((?:\s*<div class="cruD\d">\s*<\/div>)+)\s*<\/div>/gi, (_, dice: string) =>
      ` (D6 result ${[...dice.matchAll(/cruD(\d)/g)].map((m) => m[1]).join(" or ")})`)
    .replace(/<div class="cruD6wrap">\s*N\/A\s*<\/div>/gi, "")
    // A table of options with the dice that pick each in its last cell: the dice go first, with the option's name.
    .replace(OPTION_ROW, (row, option: string, dice: string) => {
      const n = [...dice.matchAll(/\/d([1-6])\.png"/g)].map((m) => m[1]);
      if (tagsOut(dice)) return row;
      const name = tagsOut(/<p\b[^>]*\bShowFluff\b[^>]*>([\s\S]*?)<\/p>/i.exec(option)?.[1] ?? "").replace(/(?:\.{3}|…)$/, "");
      return `<tr><td>D6 result ${n.join(" or ")}${name && `, ${escapeHtml(name)}`}: ${option}</td></tr>`;
    })
    .replace(/(WARP CHARGE)<\/div>\s*<div\b[^>]*>\s*<div\b[^>]*>/gi, "$1 ")
    .replace(/<span class="h_number">([^<]*)<\/span>/gi, " ($1)")
    .replace(/<img\b[^>]*\bsrc="[^"]*?([^"/]+)"[^>]*>/gi, (_, file: string) => {
      const logo = /^(\w+)_logo\d*\.png$/.exec(file);
      if (logo) return `<\u0002${logo[1]}>`; // read with its heading, and no more than a tag anywhere else
      const picture = Object.hasOwn(PICTURES, file) ? PICTURES[file] : undefined;
      return picture ? `<br>${escapeHtml(picture)}<br>` : /^d[1-6]\.png$/.test(file) ? ` ${file[1]} ` : "";
    });
  const marked = markRulesBody(body, (level, attrs, inner) => {
    const whose = [...inner.matchAll(/<\u0002(\w+)>/g)].map((m) => m[1]!.replace(/([a-z])([A-Z])/g, "$1 $2")).join(", ");
    const name = tagsOut(inner.replace(/<\u0002\w+>/g, "")) + (whose ? ` (${whose})` : "");
    return /\sid="/.test(attrs) || level === "2" ? `S${name}` : `I${name}`;
  });

  const d = new Doc();
  let section: string | null = null;
  for (const raw of marked) {
    if (raw.startsWith("\u0001")) {
      const t = raw.slice(2).trim();
      if (t && raw[1] === "S") d.section((section = t));
      else if (t && section) d.section(`${section}: ${t}`);
      continue;
    }
    if (section === null) continue;
    const t = tagsOut(raw).replace(/^([QA]):\s*$/, "$1:");
    if (t && t !== "•") d.add(t);
  }
  const lines = joinFaq(d.lines);
  const bodyLines = lines.filter((l) => l.size === SIZE.body).length;
  return bodyLines >= MIN_ARMY_BODY_LINES && bodyLines <= MAX_ARMY_BODY_LINES ? lines : null;
}

/** The Rules Appendix page on Wahapedia. */
export const RULES_APPENDIX_URL = `${ROOT}/the-rules/rules-appendix`;
export const RULES_APPENDIX_DOC = "wp::rules::rules-appendix";
/**
 * Most body lines the appendix should come to (about 120 entries, some with an FAQ or a table; about 600 in December
 * 2026); far more means the page layout changed under us, far fewer that we no longer find the entries.
 */
const MIN_APPENDIX_BODY_LINES = 100;
const MAX_APPENDIX_BODY_LINES = 3000;
/** An appendix entry's own number: the Core Rules section it explains and one more part ("05.02.01"). */
const ENTRY_NUMBER = /^\d{2}\.\d{2}\.\d{2}$/;

/** The Rules Appendix page's entry in the site map; the page itself (with no last-modified time) when it isn't listed. */
export function rulesAppendixPage(sitemap: string): { url: string; lastmod: string | null } {
  for (const m of sitemap.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)) {
    if (m[1]!.trim().replace(/\/$/, "") === RULES_APPENDIX_URL) return { url: RULES_APPENDIX_URL, lastmod: m[2]?.trim() ?? null };
  }
  return { url: RULES_APPENDIX_URL, lastmod: null };
}

/**
 * Reads the Rules Appendix: the entries Games Workshop publishes in the Warhammer 40,000 app to explain how the Core
 * Rules work ("05.02.01 Multiple Toughness Characteristics": which Toughness a unit with several uses). The Core
 * Rules PDF prints only a handful of them. Each numbered entry is a section of its own, with its FAQ filed under it
 * ("05.02.01 …: FAQ"); everything else on the page (chapter titles, the step headings they sit under, the official
 * Universal Rules Updates, which come from Games Workshop's own document) is left out. Null when the entries aren't
 * on the page, or when far more than they should be is.
 */
export function parseRulesAppendixPage(url: string, html: string): WahaDoc | null {
  let page = html.replace(/<(script|style|svg|noscript|select|form|button)\b[\s\S]*?<\/\1>/gi, "");
  // From the first numbered entry under the page's title to the end of its content (tooltip templates come before the
  // title as well as after the content).
  const title = page.search(/<h1\b/i);
  if (title > 0) page = page.slice(title);
  const first = [...page.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi)].find((h) => ENTRY_NUMBER.test(numberedHeading(h[1]!).number ?? ""));
  if (!first) return null;
  let body = page.slice(first.index);
  const end = body.search(CONTENT_END);
  if (end >= 0) body = body.slice(0, end);
  body = body.replace(/<!--noindex-->(?:(?!<!--noindex-->)[\s\S])*?<!--\/noindex-->/gi, "").replace(/<!--\/?noindex-->/gi, "");
  const marked = markRulesBody(body, (level, attrs, inner) => {
    const { name, number } = numberedHeading(inner);
    if (level !== "3" || /\boutline_header\b/.test(attrs)) return "X";
    if (number && ENTRY_NUMBER.test(number) && name) return `S${number} ${name}`;
    // An unnumbered <h3> is part of the entry above it: a step ("Applying Modifiers"), its FAQ or its errata.
    return number ? "X" : `I${name}`;
  });

  const d = new Doc();
  let section: string | null = null;
  for (const raw of marked) {
    if (raw.startsWith("\u0001")) {
      const kind = raw[1];
      const t = raw.slice(2).trim();
      if (kind === "S" && t) d.section((section = t));
      else if (kind === "I" && t && section) d.section(`${section}: ${t}`);
      else if (kind === "X") section = null;
      continue;
    }
    if (section === null) continue;
    const t = tagsOut(raw).replace(/^([QA]):\s*$/, "$1:");
    if (t) d.add(t);
  }
  const lines = joinFaq(d.lines);
  const bodyLines = lines.filter((l) => l.size === SIZE.body).length;
  if (bodyLines < MIN_APPENDIX_BODY_LINES || bodyLines > MAX_APPENDIX_BODY_LINES) return null;
  return { objectId: RULES_APPENDIX_DOC, title: "Wahapedia: Core Rules - Rules Appendix (app-only entries)", url, path: "rules/rules-appendix.md", lines, errataDate: null };
}

function joinFaq(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const l of lines) {
    const prev = out[out.length - 1];
    if (prev && prev.size === SIZE.body && /^[QA]:$/.test(prev.text) && l.size === SIZE.body) prev.text = `${prev.text} ${l.text}`;
    else out.push({ ...l });
  }
  return out;
}

const PREFIX: Record<number, string> = { [SIZE.h1]: "# ", [SIZE.h2]: "## ", [SIZE.h3]: "### " };

/** A document as Markdown for the private data repository: "### " headings, one body line per line. */
export function toMarkdown(doc: WahaDoc): string {
  const body = doc.lines.map((l) => {
    const p = PREFIX[l.size];
    if (p) return p + l.text;
    return /^(#|<!--|\\)/.test(l.text) ? `\\${l.text}` : l.text;
  });
  return [`<!-- ${doc.title.replace(/-{2,}/g, "-")} | ${doc.url} -->`, ...body].join("\n") + "\n";
}

/** The lines of a document read back from its Markdown (toMarkdown's inverse). */
export function fromMarkdown(md: string): Line[] {
  const lines: Line[] = [];
  for (const raw of md.split("\n")) {
    if (!raw || raw.startsWith("<!--")) continue;
    const h = /^(#{1,3}) (.*)$/.exec(raw);
    if (h) lines.push({ text: h[2]!, size: [SIZE.h1, SIZE.h2, SIZE.h3][h[1]!.length - 1]! });
    else lines.push({ text: raw.startsWith("\\") ? raw.slice(1) : raw, size: SIZE.body });
  }
  return lines;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** The "file" of a document version: changes whenever its Markdown does, so the indexer replaces it. */
export const versionFor = (md: string) => `wahapedia-${sha256(md).slice(0, 16)}`;
