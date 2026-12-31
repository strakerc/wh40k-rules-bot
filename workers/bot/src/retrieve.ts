// Finds the rules text and community notes relevant to a question.

import { AMENDMENT_KINDS, classifyChunk, ruleTerms, termMatches, type SourceKind } from "./authority";
import { Glossary, type TermHit } from "./glossary";
import { loreFor, loreUrl } from "./lore";
import { ONLINE_CORE_RULES_DOC, rulesEdition } from "../../shared/coreRules";
import { cleanHeading, sectionNumber } from "../../shared/heading";
import { askedAbout, facesNamed, pairingExcerpt, pairingLines, pairingQuestion, readPairings, type Pairing } from "./pairings";
import { asksBattleOrder, battleSequenceLines, firstTurnStep, readBattleSequences, stepChunks, type BattleSequence } from "./battleSteps";
import { withSectionRules } from "./sections";
import { closestCoreRules } from "./coreSearch";
import { coreRulesContents, type CoreRules } from "./coreContents";
import type { Disposition } from "./matchupNotes";
import { APP_ONLY_CORE_RULES_DOC, RULES_APPENDIX_DOC, type ChunkRow, type CorrectionRow, type Store } from "./store";
import { changeSourcesFor, type ChangeContext, type ChangeStore } from "./changes";

export const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";

export interface Search {
  embed(text: string): Promise<number[]>;
  queryRules(vector: number[], topK: number): Promise<{ id: string; score: number }[]>;
  queryNotes(vector: number[], topK: number): Promise<{ id: string; score: number }[]>;
  /** The stored vectors of these rules chunks (ids not in the index are left out). Without it, the Core Rules aren't searched on their own. */
  rulesVectors?(ids: string[]): Promise<{ id: string; values: ArrayLike<number> }[]>;
  upsertNote(id: number, vector: number[]): Promise<void>;
  deleteNote(id: number): Promise<void>;
}

export interface Source {
  key: string; // "S1"
  chunkId: string;
  docId: string;
  docTitle: string;
  docVersion: string;
  page: number; // 0 for a text that has no pages
  heading: string | null;
  text: string;
  url: string; // official PDF link opened at the page, the online Core Rules at the section, or the summary's or Wahapedia's web page
  /** A community summary (Rapid Ingress), not Games Workshop text: it has no pages and official text beats it. */
  unofficial?: boolean;
  /** What kind of rules text this is: core rules, faction rules, a rules update or FAQ, and so on. */
  kind?: SourceKind;
  /** The document's date on the downloads page (YYYY-MM-DD), when known. */
  updated?: string | null;
  /** The text is only a line of the chunk's (a mission pairing), so the whole of it can still be looked up. */
  excerpt?: true;
}

export interface Note {
  key: string; // "N1"
  id: number;
  question: string;
  correction: string;
  reference: string | null;
  verified: boolean;
  authorName: string;
  /** A rules document this note was based on has been updated since. */
  outdated: boolean;
}

/** Background story that fits the question (the Chaos Gods, old feuds). Flavour only, never rules. */
export interface Lore {
  key: string; // "L1"
  title: string;
  text: string;
  /** The wiki page it was summarised from. */
  url: string;
}

export interface Context {
  sources: Source[];
  notes: Note[];
  /** Shorthand in the question and what the bot read it as. */
  terms?: TermHit[];
  /** Left out when no lore fits. */
  lore?: Lore[];
  /** For a "what changed?" question: what the changelog holds, so the answer can say which update it is about. */
  changelog?: ChangeContext["status"];
  /** For a question about Force Dispositions' missions: who plays what in each matchup, one line each, citing the sources. */
  pairings?: string[];
  /** For a question about what happens before the first turn: the steps of a battle in order, one line per source, citing it. */
  battleSequence?: string[];
  /** The online Core Rules' table of contents and sections, for Claude to open the ones it needs. */
  coreRules?: CoreRules;
}

/** Closest rules chunks used per answer. */
export const RULES_TOP_K = 10;
/**
 * Hits fetched from Vectorize. Past RULES_TOP_K only rules updates and FAQs are kept: an update is often worded
 * unlike the question ("Change to: …"), so it ranks lower than the rule it changes.
 */
export const RULES_LIVE_K = 30;
/**
 * Hits asked of Vectorize, of which the best RULES_LIVE_K still in use are kept: the index also holds the vectors of the
 * older Core Rules copies the online ones replaced (store.ts NOT_SUPERSEDED), which would take places from live rules.
 */
export const RULES_QUERY_K = 50;
/**
 * The most FAQs and errata of the online Core Rules among those. Nearly every section there has some, and they'd leave
 * no room for the army's own updates.
 */
export const MAX_CORE_AMENDMENTS = 2;
/** Rules updates and FAQs added on top of RULES_TOP_K, from lower vector hits and from searching for rule names. */
export const MAX_EXTRA_AMENDMENTS = 6;
/**
 * A chunk this short is usually a whole rule under its own heading ("Unless otherwise stated, they can only do so from
 * the second battle round onwards."). Its embedding carries little, so it ranks below the longer rules around it even
 * when it is the line that decides the question. Short chunks next to a found chunk are added beside it.
 */
export const SHORT_CHUNK_CHARS = 400;
export const MAX_SHORT_NEIGHBOURS = 4;
/**
 * Core Rules sections the question names ("Fire Overwatch", "Rapid Ingress", "Melta"), added beside the closest
 * chunks. A long question about many rules embeds as a blur of all of them, so a rule it names outright can rank
 * below the top hits; looking it up by name means a stacked question still gets each rule's own text.
 */
export const MAX_NAMED_RULES = 4;
/** At most this many chunks are added by name in all, so a question naming many rules can't swamp the sources. */
export const MAX_NAMED_CHUNKS = 6;
/**
 * A short rule a question names often leaves what it does to another section: Stealth only says the unit "has the
 * benefit of cover (13.08)", and 13.08 says what cover does. So the sections a named rule of at most
 * SHORT_CHUNK_CHARS refers to come with it, at most this many chunks in all, whole sections only.
 */
export const MAX_NAMED_REFS = 3;
/**
 * Everyday words for a rule whose own name members rarely write out. "Cover" is too common a heading to look up by
 * name (COMMON_NAMES), but a question that says it is nearly always about 13.08.
 */
const RULE_ALIASES = new Map([["benefit of cover", /\bcover\b/i]]);
/** Rule names too common in questions to mean "this rule": they would crowd out the ones that do. */
const COMMON_NAMES = new Set([
  "shooting", "charge", "charging", "movement", "fight", "fighting", "command", "stratagems", "stratagem", "objectives",
  "objective", "cover", "units", "models", "weapons", "terrain", "battle", "attacks", "engaged", "visible", "the battle",
  "abilities", "keywords", "transports", "aircraft", "monsters", "vehicles", "characters", "missions", "deployment",
  "example", "examples", "glossary", "introduction", "contents", "appendix", "rules appendix", "notes", "designer's note",
  "designer’s note", "designer's notes", "designer’s notes", "engagement", "engagement range", "mortal wounds",
  "measuring distances", "units and models", "moving units", "visibility", "coherency", "unit coherency", "battle-shock",
  "battle-shock rolls", "dice", "re-rolls", "modifiers", "making attacks", "datasheets",
]);

/** "15.08 Fire Overwatch 1CP" → "Fire Overwatch". null for headings that aren't one rule's name (diagrams, steps, continuations). */
export function ruleName(heading: string): string | null {
  const h = cleanHeading(heading)?.replace(/\s+/g, " ").trim() ?? "";
  if (/[:►]|,\s*continued\b|^see also\b/i.test(h)) return null;
  const name = h
    .replace(/^\d{1,2}\.\d{2}\s+/, "")
    .replace(/\s+\d+\s*CP$/i, "")
    .replace(/^\[(.+)\]$/, "$1")
    .replace(/\s+X\+?["”]?$/, "") // "Melta X", "Feel No Pain X+": the question says "Melta 2"
    .trim();
  if (name.length < 5 || name.length > 40 || !/^[\p{L}][\p{L} '’-]*$/u.test(name)) return null;
  const key = name.toLowerCase();
  if (COMMON_NAMES.has(key) || /\bphase$/.test(key)) return null;
  return name;
}

/** A stratagem ("… 1CP") or a weapon or unit ability ("[Melta X]"): one specific rule, not a general concept. */
const isSpecificRule = (heading: string) => /\d\s*CP\s*$|\[[^\]]+\]/i.test(heading);
const isAbility = (heading: string) => /\[[^\]]+\]/.test(heading);
const hasSectionNumber = (heading: string) => /^\s*\d{1,2}\.\d{2}\b/.test(heading);

/**
 * Whether the question names this rule. A one-word weapon ability ("Assault", "Heavy", "Pistol") is also an everyday
 * word and part of unit and wargear names ("Assault Intercessors", "Bolt Pistol"), so it only counts written as the
 * ability: in brackets, with its value ("Melta 2"), or capitalised on its own ("for Heavy", "Lance weapons").
 */
function names(question: string, rule: NamedRule): boolean {
  if (RULE_ALIASES.get(rule.name.toLowerCase())?.test(question)) return true;
  if (!termMatches({ heading: null, text: question }, [rule.name])) return false;
  if (!rule.ability || /\s/.test(rule.name)) return true;
  const word = rule.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\[\\s*${word}\\b|\\b${word}\\s+\\d`, "i").test(question)) return true;
  // Capitalised, and not part of a longer capitalised name on either side.
  return new RegExp(`(?<![\\p{Lu}][\\p{L}'’-]*\\s)\\b${word[0]!.toUpperCase()}${word.slice(1).toLowerCase()}\\b(?!\\s+\\p{Lu})`, "u").test(question);
}

interface NamedRule {
  name: string;
  specific: boolean;
  /** A weapon or unit ability ("[Heavy]"). */
  ability: boolean;
  /** Its heading has a section number: the rule itself, not a summary or quick-reference line. */
  numbered: boolean;
  /** The first chunk under the heading, and the one right after it when that one carries on under the same heading. */
  ids: string[];
}

/**
 * The Core Rules' rules by name, read from their chunks' headings. A rule's second chunk is kept only when it comes
 * right after the first (next on the page, or first on the next page), so a later mention of the name isn't taken
 * for its text.
 */
function rulesByName(headings: { id: string; heading: string }[]): Map<string, NamedRule> {
  const byName = new Map<string, NamedRule>();
  const ids = new Set(headings.map((h) => h.id));
  for (const h of [...headings].sort((a, b) => compareChunkIds(a.id, b.id))) {
    const name = ruleName(h.heading);
    if (!name) continue;
    const rule = byName.get(name.toLowerCase());
    const numbered = hasSectionNumber(h.heading);
    // The first chunk under the name, unless a later one is the numbered section and the first only mentions it.
    if (!rule || (numbered && !rule.numbered)) {
      byName.set(name.toLowerCase(), { name, specific: isSpecificRule(h.heading), ability: isAbility(h.heading), numbered, ids: [h.id] });
    } else if (rule.ids.length === 1 && followsOn(rule.ids[0]!, h.id, ids)) rule.ids.push(h.id);
  }
  return byName;
}

/**
 * b is the chunk right after a: the next one on its page, or the first on the next page when a ends its page (no
 * headed chunk after it there). `ids` holds every headed Core Rules chunk.
 */
function followsOn(a: string, b: string, ids: ReadonlySet<string>): boolean {
  const pa = /^(.*):(\d+):(\d+)$/.exec(a), pb = /^(.*):(\d+):(\d+)$/.exec(b);
  if (!pa || !pb || pa[1] !== pb[1]) return false;
  const [page, n] = [Number(pa[2]), Number(pa[3])], [page2, n2] = [Number(pb[2]), Number(pb[3])];
  if (page2 === page) return n2 === n + 1;
  return page2 === page + 1 && n2 === 0 && !ids.has(`${pa[1]}:${page}:${n + 1}`);
}

/**
 * Ids of the Core Rules chunks whose rule the question names: at most `max` rules and MAX_NAMED_CHUNKS chunks. Specific
 * rules (stratagems, abilities) come first, then longer names (they say more). A name inside one already picked
 * ("Overwatch" after "Fire Overwatch") is skipped, and so is a rule whose chunk is in `found` (the vector search
 * has it already), so it doesn't take a place.
 */
export function namedRuleIds(
  question: string, headings: { id: string; heading: string }[], max = MAX_NAMED_RULES, found: ReadonlySet<string> = new Set(),
): string[] {
  return rulesNamed(question, headings)
    .filter((r) => !r.ids.some((id) => found.has(id)))
    .slice(0, max)
    .flatMap((r) => r.ids)
    .slice(0, MAX_NAMED_CHUNKS);
}

/** The rules the question names, in namedRuleIds' order, without one whose name is inside another's. */
function rulesNamed(question: string, headings: { id: string; heading: string }[]): NamedRule[] {
  const matching = [...rulesByName(headings).values()]
    .filter((r) => names(question, r))
    .sort((a, b) => Number(b.specific) - Number(a.specific) || b.name.length - a.name.length);
  const inLonger = (r: NamedRule) => matching.some((o) => o !== r && o.name.length > r.name.length && termMatches({ heading: null, text: o.name }, [r.name]) > 0);
  return matching.filter((r) => !inLonger(r));
}

/** Chunk ids end in ":<page>:<n>": document, then page order, then reading order. */
function compareChunkIds(a: string, b: string): number {
  const pa = /^(.*):(\d+):(\d+)$/.exec(a), pb = /^(.*):(\d+):(\d+)$/.exec(b);
  if (!pa || !pb) return a.localeCompare(b);
  return pa[1]!.localeCompare(pb[1]!) || Number(pa[2]) - Number(pb[2]) || Number(pa[3]) - Number(pb[3]);
}

/** The live chunks with these ids, in this order. */
export async function chunksInOrder(ids: string[], store: Store): Promise<ChunkRow[]> {
  if (!ids.length) return [];
  const order = new Map(ids.map((id, i) => [id, i]));
  return (await store.getChunks(ids)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

/** The Core Rules sections the question names that the closest hits don't have, and what the short ones point at. Extra context only: a failure adds none. */
async function namedCoreRules(
  question: string, headings: Promise<HeadingRef[]>, closest: ChunkRow[], store: Store,
): Promise<ChunkRow[]> {
  let named: ChunkRow[] = [];
  try {
    // By the PDF's names only: section 25 is Wahapedia text, and comes in by its links (linkedSections); the Rules
    // Appendix comes in by the Core Rules' own search (closestCoreRules).
    const pdf = (await headings).filter((h) => h.doc_id !== APP_ONLY_CORE_RULES_DOC && h.doc_id !== RULES_APPENDIX_DOC);
    const found = new Set(closest.map((c) => c.id));
    named = await chunksInOrder(namedRuleIds(question, pdf, MAX_NAMED_RULES, found), store);
    // What the short ones among them, and among the closest hits, point at.
    const byId = new Map([...closest, ...named].map((c) => [c.id, c]));
    const short = rulesNamed(question, pdf).flatMap((r) => r.ids.flatMap((id) => byId.get(id) ?? []))
      .filter((c) => c.text.length <= SHORT_CHUNK_CHARS);
    const refs: string[] = [];
    for (const c of short) for (const n of sectionRefs(c.text)) {
      const list = ownSections(pdf).get(n);
      const section = list?.find((x) => x.doc_id === c.doc_id) ?? list?.[0];
      const ids = section && !section.tooLong ? section.ids.filter((id) => !byId.has(id) && !refs.includes(id)) : [];
      if (refs.length + ids.length <= MAX_NAMED_REFS) refs.push(...ids);
    }
    return [...named, ...(await chunksInOrder(refs, store))];
  } catch (err) {
    console.error("named rule lookup failed", err);
    return named; // the rules themselves, when only what they point at couldn't be read
  }
}

/**
 * Core Rules section 25 (Muster Armies, from the app) leans on its other sections: "You cannot exceed any of the values
 * presented in the Select Battle Size table (25.03)". That table is what answers "how many enhancements can I take?",
 * but such a question embeds close to the enhancement rules, not the table. So a section 25 chunk brings in the
 * sections it refers to, and a subsection ("25.04 Fill Your Army Roster: Select Enhancements") its section's own text,
 * at most this many chunks in all, whole sections only. References in the PDF's rules aren't followed: nearly every rule there has some ("in
 * coherency (03.03)"), and they would crowd out the rules the question found.
 */
export const MAX_LINKED_CHUNKS = 4;
/** Most chunks one section is read as, when it carries on under the same heading (a long table). */
const MAX_SECTION_CHUNKS = 3;
/** A section number on its own: not part of a date or a longer number ("15.06.2025", "12.505"). */
const SECTION = String.raw`(?<!\d|\d\.)\d{2}\.\d{2}(?!\d|\.\d)`;

/**
 * Section numbers a text refers to: brackets that hold only section numbers ("(25.03)", "(see 25.03 and 25.04)"), or a
 * number after "see", with a range in one chapter ("25.02–25.04") read as every section in it. A number in running
 * text ("the table in 25.03") or in brackets with other words ("(12.50 inches)") isn't taken for a reference.
 */
export function sectionRefs(text: string): string[] {
  const out: string[] = [];
  const read = (s: string) => {
    for (const [, from, to] of s.matchAll(new RegExp(`(${SECTION})(?:\\s*[-–—]\\s*(${SECTION}))?`, "g"))) {
      const [chapter, a] = from!.split("."), [chapter2, b] = (to ?? from!).split(".");
      if (chapter !== chapter2 || Number(b) < Number(a) || Number(b) - Number(a) > 10) { out.push(from!, ...(to ? [to] : [])); continue; }
      for (let i = Number(a); i <= Number(b); i++) out.push(`${chapter}.${String(i).padStart(2, "0")}`);
    }
  };
  const refsOnly = new RegExp(`^\\s*(?:see\\s+)?(?:sections?\\s+)?${SECTION}(?:\\s*(?:,|&|and|or|[-–—])\\s*${SECTION})*\\s*$`, "i");
  for (const [, inside] of text.matchAll(/\(([^()]*)\)/g)) if (refsOnly.test(inside!)) read(inside!);
  const list = `${SECTION}(?:\\s*(?:,|&|and|or|[-–—])\\s*${SECTION})*`;
  for (const [, n] of text.matchAll(new RegExp(`\\bsee\\s+(?:sections?\\s+)?(${list})`, "gi"))) read(n!);
  return [...new Set(out)];
}

/** A chunk of section 25 (Muster Armies): in its own document from Wahapedia, or in the online Core Rules. */
export const isMusterChunk = (c: Pick<ChunkRow, "doc_id" | "heading">) =>
  c.doc_id === APP_ONLY_CORE_RULES_DOC || (c.doc_id === ONLINE_CORE_RULES_DOC && /^25\.\d{2}\b/.test(cleanHeading(c.heading) ?? ""));

export type HeadingRef = { id: string; heading: string; doc_id: string };
type OwnSection = { doc_id: string; ids: string[]; heading: string; tooLong?: boolean };

/**
 * Each section's own chunks by number, in each document: the first one headed with the number and title alone, and the
 * ones right after it that carry on under the same heading (a table split over chunks); one with more than
 * MAX_SECTION_CHUNKS is marked tooLong. A
 * number's documents are listed with the one holding the most headings (the whole Core Rules) first.
 */
const ownSectionsCache = new WeakMap<HeadingRef[], Map<string, OwnSection[]>>();
function ownSections(headings: HeadingRef[]): Map<string, OwnSection[]> {
  const hit = ownSectionsCache.get(headings);
  if (hit) return hit;
  const own = new Map<string, OwnSection[]>();
  const ids = new Set(headings.map((h) => h.id));
  const size = new Map<string, number>();
  for (const h of headings) size.set(h.doc_id, (size.get(h.doc_id) ?? 0) + 1);
  for (const h of [...headings].sort((a, b) => compareChunkIds(a.id, b.id))) {
    const clean = cleanHeading(h.heading) ?? "";
    const n = sectionNumber(clean);
    if (!n || /[:►]|,\s*continued\b/i.test(clean)) continue;
    const list = own.get(n) ?? [];
    const mine = list.find((x) => x.doc_id === h.doc_id);
    if (!mine) own.set(n, [...list, { doc_id: h.doc_id, ids: [h.id], heading: clean }]);
    else if (!mine.tooLong && mine.heading === clean && followsOn(mine.ids.at(-1)!, h.id, ids)) {
      // A section longer than this isn't linked at all, rather than linked without its end.
      if (mine.ids.length < MAX_SECTION_CHUNKS) mine.ids.push(h.id);
      else mine.tooLong = true;
    }
  }
  for (const list of own.values()) list.sort((a, b) => (size.get(b.doc_id) ?? 0) - (size.get(a.doc_id) ?? 0));
  ownSectionsCache.set(headings, own); // the same list for every lookup of one question
  return own;
}

/**
 * The sections one section 25 chunk refers to, and the section it is part of when it is a subsection, each as its
 * chunk ids not in `have` yet (the rest of a section the search found part of, too): from the same document when it
 * has the section, else from the PDF's Core Rules (unless sameDocOnly).
 */
export function linkedSectionIds(
  c: Pick<ChunkRow, "doc_id" | "heading" | "text">, headings: HeadingRef[], have: ReadonlySet<string>, sameDocOnly = false,
): LinkedSection[] {
  if (!isMusterChunk(c)) return [];
  const own = ownSections(headings);
  const out: LinkedSection[] = [];
  const add = (n: string, parent: boolean) => {
    // The online Core Rules hold every section in one document: there, section 25's own part of it is what comes first.
    if (sameDocOnly && c.doc_id === ONLINE_CORE_RULES_DOC && !n.startsWith("25.")) return;
    const list = own.get(n);
    // The section a subsection is part of is in its own document; a reference may point into the PDF.
    const section = list?.find((x) => x.doc_id === c.doc_id) ?? (sameDocOnly || parent ? undefined : list?.[0]);
    // A section too long to link whole: as a subsection's section, its first chunks are still read for references.
    if (section?.tooLong && !parent) return;
    const ids = section?.ids.filter((id) => !have.has(id) && !out.some((o) => o.ids.includes(id))) ?? [];
    if (ids.length) out.push({ ids, parent });
  };
  const heading = cleanHeading(c.heading);
  const n = sectionNumber(heading);
  // A subsection ("25.04 Fill Your Army Roster: Select Enhancements") brings its section, whose first chunk is sure of a
  // place; a chunk of the section itself brings the rest of it, whole, like a section it refers to.
  if (n) add(n, /[:►]/.test(heading ?? ""));
  for (const ref of sectionRefs(c.text)) add(ref, false);
  return out;
}

/** A section's chunks to add, and whether it is the section the chunk is part of rather than one it refers to. */
export interface LinkedSection { ids: string[]; parent: boolean }

/**
 * The chunks the found section 25 chunks link to, up to MAX_LINKED_CHUNKS. Links within section 25 come first (the
 * question is about building an army, and the battle size table is one), then those into the PDF's rules. Within each,
 * the best hit's links are followed to the end before the next hit's: a subsection's section, then the table that
 * section points at, never more than two links from a found chunk. A section referred to is added with all its chunks
 * the sources don't have yet, or not at all.
 * The section a chunk is part of is all read for its references, but only its first chunk is sure of a place: the rest
 * are added at the end if there is room, so a long section can't keep out the table it points at. Extra context only:
 * a section whose lookup fails is skipped.
 */
async function linkedSections(found: ChunkRow[], headings: HeadingRef[], seen: Set<string>, store: Store): Promise<ChunkRow[]> {
  const linked: ChunkRow[] = [];
  const later: ChunkRow[] = []; // the rest of the sections added for the chunks that are part of them
  const depthOf = new Map<string, number>(); // how many links from a found chunk each linked one is
  let sameDocOnly = true;
  const follow = async (c: ChunkRow, depth: number): Promise<void> => {
    const added: ChunkRow[] = [];
    for (const { ids, parent } of linkedSectionIds(c, headings, seen, sameDocOnly)) {
      const sure = parent ? 1 : ids.length;
      if (linked.length + sure > MAX_LINKED_CHUNKS) continue;
      let rows: ChunkRow[];
      try {
        rows = await store.getChunks(ids);
      } catch (err) {
        console.error("linked section lookup failed", err); // skip this one; the other links may still be found
        continue;
      }
      if (rows.length !== ids.length) continue; // re-indexed since the headings were read
      const order = new Map(ids.map((id, i) => [id, i]));
      rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!).forEach((row, i) => {
        seen.add(row.id); // so it isn't linked again; dropped below if it never gets a place
        depthOf.set(row.id, depth);
        (i < sure ? linked : later).push(row);
        added.push(row);
      });
    }
    if (depth < 2) for (const row of added) await follow(row, depth + 1);
  };
  try {
    for (const pass of [true, false]) {
      sameDocOnly = pass;
      // The second pass also looks at what the first added one link from a found chunk (whichever way it was reached
      // first), so a section 25 rule it reached can point into the PDF.
      const direct = new Set(found.flatMap((c) => linkedSectionIds(c, headings, new Set(), true).flatMap((l) => l.ids)));
      // Not the rest of a section, which may get no place: its references into the PDF would then be unexplained.
      const from = pass ? found : [...found, ...linked.filter((c) => direct.has(c.id))];
      for (const c of from) {
        if (linked.length >= MAX_LINKED_CHUNKS) break;
        await follow(c, depthOf.has(c.id) ? 2 : 1);
      }
    }
  } catch (err) {
    console.error("linked section lookup failed", err);
  }
  // The rest of each section, while there is room: after the section's last chunk here, or first when the section's
  // other chunks are among the found ones (which come before these).
  for (const row of later) {
    if (linked.length >= MAX_LINKED_CHUNKS) { seen.delete(row.id); continue; }
    let at = linked.length - 1;
    const heading = cleanHeading(row.heading);
    while (at >= 0 && !(linked[at]!.doc_id === row.doc_id && cleanHeading(linked[at]!.heading) === heading)) at--;
    linked.splice(at + 1, 0, row);
  }
  return linked;
}

/** Notes used per answer. We fetch more hits than this so stale vectors can't crowd out good notes. */
export const NOTES_TOP_K = 5;
const NOTES_QUERY_K = 15;
/** Below this cosine score a note is about something else. Tuned for bge-base; revisit with real data. */
export const NOTE_MIN_SCORE = 0.72;

export function noteEmbeddingText(question: string, correction: string): string {
  return `Question: ${question}\nRuling: ${correction}`;
}

export { UNOFFICIAL_CATEGORIES } from "./authority";

export function pageUrl(url: string, page: number): string {
  return `${url.split("#")[0]}#page=${page}`;
}

/**
 * `current` holds live documents only, so a cited document that was removed also counts as outdated. The online Core Rules
 * only count as changed with GW's version number: they are one document, and any typo fixed there changes its text.
 * The current text goes to Claude beside the note either way, and wins.
 */
export function isOutdated(c: Pick<CorrectionRow, "doc_versions">, current: Record<string, string>): boolean {
  const then = JSON.parse(c.doc_versions || "{}") as Record<string, string>;
  return Object.entries(then).some(([docId, file]) => current[docId] === undefined || rulesEdition(current[docId]) !== rulesEdition(file));
}

export async function retrieve(question: string, search: Search, store: Store, glossary: Glossary = Glossary.builtin): Promise<Context> {
  // "Can PBs..." is searched as "Can PBs (Plaguebearers)...", so slang finds the right datasheets and notes.
  const { text, hits: terms } = glossary.expand(question);
  // Read alongside the vector search; which named rules to add depends on what it found.
  const headings = store.coreRuleHeadings();
  headings.catch(() => {}); // a failure is logged where it is awaited
  // Notes are embedded from the question as members wrote it, so they are searched the same way.
  const [vector, noteVector] = text === question
    ? await search.embed(text).then((v) => [v, v] as const)
    : await Promise.all([search.embed(text), search.embed(question)]);
  const [ruleHits, noteHits] = await Promise.all([
    search.queryRules(vector, RULES_QUERY_K),
    search.queryNotes(noteVector, NOTES_QUERY_K),
  ]);

  // "What changed?" questions also get the changelog. It is a nice-to-have: if it can't be read, answer from the rules.
  const contents = coreRulesContents(store); // never rejects
  const changes: Promise<ChangeContext | null> = hasChangelog(store)
    ? changeSourcesFor(question, store, glossary).catch((err) => {
        console.error(JSON.stringify({ event: "changelog_failed", error: String(err) }));
        return null;
      })
    : Promise.resolve(null);
  // Read first: a hit on a copy no longer in use isn't found, so its place goes to the next one.
  const live = new Map((await store.getChunks(ruleHits.map((h) => h.id))).map((c) => [c.id, c]));
  const liveHits = ruleHits.filter((h) => live.has(h.id)).slice(0, RULES_LIVE_K);
  const closestHits = liveHits.slice(0, RULES_TOP_K);
  const [pairings, named, core] = await Promise.all([
    missionPairings(text, store),
    namedCoreRules(text, headings, closestHits.map((h) => live.get(h.id)!), store),
    closestCoreRules(vector, headings, closestHits, search, store),
  ]);
  const chunks = await rulesWithAmendments(liveHits.map((h) => live.get(h.id)!), store, named, await headings.catch(() => []), core);
  // Changes first, so an overview reads them before the rules they changed; then every source is numbered S1, S2….
  const changelog = await changes;
  // The pairings' own chunks too, for the answer to cite.
  const found = new Set(chunks.map((c) => c.id));
  const sequences = asksBattleOrder(question, chunks) ? await battleSequences(question, store) : [];
  const unfound = (list: Source[]) => list.filter((s) => !found.has(s.chunkId));
  const cited = unfound(pairings ? pairingSources([...pairings.all.values()], pairings.named, pairings.faced) : []);
  const steps = unfound(stepChunks(sequences).map((c) => toSource(c, 0)));
  const sources: Source[] = [...(changelog?.sources ?? []), ...cited, ...chunks.map((c, i) => toSource(c, i)), ...steps]
    .map((s, i) => ({ ...s, key: `S${i + 1}` }));
  const keyOf = new Map(sources.map((s) => [s.chunkId, s.key]));

  const noteIds = noteHits.filter((h) => h.score >= NOTE_MIN_SCORE).map((h) => Number(h.id.replace(/^c:/, "")));
  const rows = await store.getCorrections(noteIds.filter(Number.isFinite));
  const docIds = [...new Set(rows.flatMap((r) => Object.keys(JSON.parse(r.doc_versions || "{}"))))];
  const current = await store.currentFiles(docIds);
  const noteOrder = new Map(noteIds.map((id, i) => [id, i]));
  const notes: Note[] = rows
    .sort((a, b) => (noteOrder.get(a.id) ?? 0) - (noteOrder.get(b.id) ?? 0))
    .slice(0, NOTES_TOP_K)
    .map((r, i) => ({
      key: `N${i + 1}`,
      id: r.id,
      question: r.question,
      correction: r.correction,
      reference: r.reference,
      verified: r.status === "verified",
      authorName: r.author_name,
      outdated: isOutdated(r, current),
    }));

  const lore: Lore[] = loreFor(question, glossary).map((e, i) => ({ key: `L${i + 1}`, title: e.title, text: e.text, url: loreUrl(e) }));
  const coreRules = await contents;
  return {
    sources, notes, terms, ...(coreRules ? { coreRules } : {}), ...(lore.length ? { lore } : {}), ...(changelog ? { changelog: changelog.status } : {}),
    ...(pairings ? { pairings: pairingLines(pairings.all, (p) => ` [${keyOf.get(p.row.id)}]`) } : {}),
    ...(sequences.length ? { battleSequence: battleSequenceLines(sequences, (s) => ` [${keyOf.get(firstTurnStep(s)!.id)}]`) } : {}),
  };
}

/**
 * For a question about which missions Force Dispositions play, every pairing the sources give (see pairings.ts), and the
 * dispositions it names. null for any other question, and when they can't be read: the prompt then rules out guessing
 * one. All of them each time, not only the named ones': a follow-up ("and the others?") may be about the rest.
 */
async function missionPairings(question: string, store: Store) {
  try {
    const all = readPairings(await store.missionRows());
    // None at all means the sources have changed shape; a table of "not known" would overrule what the search finds.
    const named = all.size ? pairingQuestion(question, all) : null;
    return named && { all, named, faced: facesNamed(question) };
  } catch (err) {
    console.error(JSON.stringify({ event: "mission_pairings_failed", error: String(err) }));
    return null;
  }
}

/** The order of a battle's steps in each source. Extra context only: none when it can't be read. */
async function battleSequences(question: string, store: Store): Promise<BattleSequence[]> {
  try {
    return readBattleSequences(await store.battleStepRows(), question);
  } catch (err) {
    console.error(JSON.stringify({ event: "battle_steps_failed", error: String(err) }));
    return [];
  }
}

/** Each pairing's chunk, cut to what it says about the pairing, and the whole summary of each mission asked about; those first. */
function pairingSources(pairings: Pairing[], named: Disposition[], faced: boolean): Source[] {
  const whole = pairings.flatMap((p) => (askedAbout(p, named, faced) && p.summary ? [toSource(p.summary, 0)] : []));
  const out = new Map(whole.map((s) => [s.chunkId, s]));
  for (const p of pairings) if (!out.has(p.row.id)) out.set(p.row.id, { ...toSource(p.row, 0), ...pairingExcerpt(p), excerpt: true });
  return [...out.values()];
}

function hasChangelog(store: Store): store is Store & ChangeStore {
  return typeof store.ruleChanges === "function" && typeof store.changelogStatus === "function";
}

/** The online Core Rules at a chunk's section ("…/core-rules#24.18"), or at its chapter when its heading has no number. */
export function sectionUrl(c: Pick<ChunkRow, "url" | "heading" | "page">): string {
  const number = /^\d{2}\.\d{2}(?:\.\d{2})?(?=\s|$)/.exec(cleanHeading(c.heading) ?? "")?.[0] ?? String(c.page).padStart(2, "0");
  return `${c.url.split("#")[0]}#${number}`;
}

export function toSource(c: ChunkRow, i: number): Source {
  const kind = classifyChunk(c);
  const unofficial = kind === "unofficial-summary";
  // Summaries and Wahapedia are web pages: link the page itself, not a PDF page anchor.
  const webPage = unofficial || kind === "community-reference";
  // The online Core Rules too, but each section there has an anchor. Its chunks' "pages" are chapters, not pages to cite.
  const online = c.doc_id === ONLINE_CORE_RULES_DOC;
  return {
    key: `S${i + 1}`,
    chunkId: c.id,
    docId: c.doc_id,
    docTitle: c.title,
    docVersion: c.doc_version,
    page: online ? 0 : c.page,
    // Chunks indexed before headings were cleaned at indexing time still hold the PDF's raw characters. Cleaning here
    // fixes those, but only re-indexing gives an unnumbered subsection its section's number.
    heading: cleanHeading(c.heading),
    text: c.text,
    url: online ? sectionUrl(c) : webPage ? c.url : pageUrl(c.url, c.page),
    ...(unofficial ? { unofficial: true } : {}),
    kind,
    updated: c.last_updated ?? null,
  };
}

const isAmendment = (c: ChunkRow) => AMENDMENT_KINDS.has(classifyChunk(c));
/** An FAQ or erratum of one section of the online Core Rules: "24.18 [Ignores Cover]: Errata". */
const isCoreAmendment = (c: ChunkRow) => c.doc_id === ONLINE_CORE_RULES_DOC && isAmendment(c) && !/^universal rules updates/i.test(c.heading ?? "");

/** The candidates in order, without the core amendments past MAX_CORE_AMENDMENTS, of which `had` are in already. */
function capCoreAmendments(candidates: ChunkRow[], had = 0): ChunkRow[] {
  let n = had;
  return candidates.filter((c) => !isCoreAmendment(c) || n++ < MAX_CORE_AMENDMENTS);
}

/**
 * `all` is the search's hits, closest first. The closest RULES_TOP_K chunks (and the Core Rules sections the question names), the sections the found section 25
 * rules refer to (`headings`, see linkedSectionIds), then the rules updates and FAQs that may change them: amendments among the lower
 * vector hits first, then ones that name a rule or section the found text is about. Without this, a question about a
 * stratagem finds the stratagem and misses the faction pack line that rewrote it. Updates in `have` (the answer's
 * sources already hold them) aren't added again and take no places.
 */
export async function rulesWithAmendments(
  all: ChunkRow[], store: Store, named: ChunkRow[] = [],
  headings: { id: string; heading: string; doc_id: string }[] = [], core: ChunkRow[] = [],
  have: ReadonlySet<string> = new Set(),
): Promise<ChunkRow[]> {
  const closest = all.slice(0, RULES_TOP_K);
  // Rules the question names, and the Core Rules closest to it among themselves (closestCoreRules), count as found too:
  // their neighbours, sections and updates are looked up like the rest.
  const top: ChunkRow[] = [];
  for (const c of [...closest, ...named, ...core]) if (!top.some((x) => x.id === c.id)) top.push(c);
  const sectionRules: ChunkRow[] = [];
  const base = await withSectionRules(await withShortNeighbours(top, store), store, new Set(top.map((c) => c.id)), sectionRules);
  const seen = new Set([...base.map((c) => c.id), ...have]);
  // The sections the found section 25 rules point at, such as the battle size table.
  const linked = await linkedSections(top, headings, seen, store);
  const extra = capCoreAmendments(all.slice(RULES_TOP_K).filter((c) => !seen.has(c.id) && isAmendment(c))).slice(0, MAX_EXTRA_AMENDMENTS);
  extra.forEach((c) => seen.add(c.id));

  const room = MAX_EXTRA_AMENDMENTS - extra.length;
  // Amendments are searched for the rules the question found and the section rules added for its diagrams (the answer
  // rules from those), not for the short rules added beside them.
  // Section 25's linked sections too (an update to the battle size table), but not the PDF rules they point at.
  // The Core Rules added by their own search go last, so their names never push out the others'.
  const guessed = new Set(core.filter((c) => !closest.some((x) => x.id === c.id) && !named.some((x) => x.id === c.id)).map((c) => c.id));
  const official = [...top.filter((c) => !guessed.has(c.id)), ...sectionRules, ...linked.filter(isMusterChunk),
    ...top.filter((c) => guessed.has(c.id))].filter((c) => classifyChunk(c) !== "unofficial-summary");
  // ruleTerms keeps only the first few names, so the rules the question names get their own places after them. The Core
  // Rules added by their own search get no places of their own: they are a guess.
  const namedTerms = named.flatMap((c) => (c.heading ? [ruleName(c.heading)] : [])).filter((n): n is string => !!n);
  const terms: string[] = [];
  // Once per rule, however it is written ("[Melta X]" also gives "Melta"): each match adds to an update's score.
  for (const t of [...ruleTerms(official.map((c) => c.heading)), ...namedTerms]) {
    if (!terms.some((x) => termMatches({ heading: null, text: x }, [t]) > 0)) terms.push(t);
  }
  if (room > 0 && terms.length) {
    const baseDocs = new Set(official.map((c) => c.doc_id));
    // Mostly by how many of the rule's names it mentions; then the rule's own document (a faction's own updates),
    // then the Core Rules' and universal updates. One more name matched outweighs both bonuses together.
    // Some of the Core Rules are among the sources of nearly every question, so the online ones' updates don't get the
    // document's bonus, and their FAQs and errata neither.
    const score = (c: ChunkRow) =>
      termMatches(c, terms) * 4 + (isCoreAmendment(c) ? 0 : (baseDocs.has(c.doc_id) && c.doc_id !== ONLINE_CORE_RULES_DOC ? 2 : 0) + (c.category === "core-rules-and-key-downloads" ? 1 : 0));
    // And only those of the sections found: one that only mentions a rule's name is about another section.
    const sections = new Set([...top, ...sectionRules, ...linked].flatMap((c) => sectionNumber(entrySection(c.heading)) ?? []));
    const about = (c: ChunkRow) => {
      const n = isCoreAmendment(c) ? sectionNumber(cleanHeading(c.heading)) : null;
      return n === null || sections.has(n); // one under a chapter's own name has no number, and counts by the rule it names
    };
    let candidates: ChunkRow[] = [];
    try {
      candidates = await store.amendmentCandidates();
    } catch (err) {
      // Extra context only: answer from the closest chunks rather than not at all.
      console.error("amendment lookup failed", err);
    }
    const found = capCoreAmendments(candidates
      .filter((c) => !seen.has(c.id) && termMatches(c, terms) > 0 && isAmendment(c) && about(c))
      .map((c, i) => ({ c, i, s: score(c) }))
      .sort((a, b) => b.s - a.s || a.i - b.i) // ties keep the store's order: newest documents first
      .map((x) => x.c), extra.filter(isCoreAmendment).length)
      .slice(0, room);
    extra.push(...found);
  }
  return [...base, ...linked, ...extra];
}

/** A heading with an appendix entry's number cut to its section's: "05.02.01 Multiple Toughness…" is part of 05.02. */
const entrySection = (heading: string | null) => cleanHeading(heading)?.replace(/^(\d{2}\.\d{2})\.\d{2}(?=\s|$)/, "$1") ?? null;

interface Neighbour {
  id: string;
  /** Shown before the found chunk (the one before it on its page) or after it. */
  before: boolean;
  /** Only a neighbour when this chunk doesn't exist: the next page's first chunk, when the found one ends its page. */
  unless?: string;
}

/** The chunks next to one: the one after it on its page (or the next page's first), and the one before it on its page. */
export function neighbourIds(id: string): Neighbour[] {
  const m = /^(.+):(\d+):(\d+)$/.exec(id);
  if (!m) return [];
  const [, prefix, p, n] = m;
  const page = Number(p);
  const i = Number(n);
  const next = `${prefix}:${page}:${i + 1}`;
  return [
    { id: next, before: false },
    { id: `${prefix}:${page + 1}:0`, before: false, unless: next },
    ...(i > 0 ? [{ id: `${prefix}:${page}:${i - 1}`, before: true }] : []),
  ];
}

/**
 * Neighbours are only added beside the Core Rules, whose sections run on across chunks and pages. In faction packs,
 * FAQs and rules updates nearly every entry is short and about its own stratagem, datasheet or rule.
 */
const NEIGHBOUR_KINDS = new Set(["core-rules"]);

/**
 * The found chunks with the short chunks next to them in page order (up to MAX_SHORT_NEIGHBOURS in all, nearest the
 * best hit first). A short rule at the very end of the page before a found chunk is not looked for. Extra context
 * only: a failed lookup adds none.
 */
async function withShortNeighbours(found: ChunkRow[], store: Store): Promise<ChunkRow[]> {
  const have = new Set(found.map((c) => c.id));
  const wanted = new Map<string, Neighbour & { owner: string }>();
  for (const c of found) {
    if (!NEIGHBOUR_KINDS.has(classifyChunk(c))) continue;
    for (const n of neighbourIds(c.id)) {
      if (!have.has(n.id) && !wanted.has(n.id) && !(n.unless && have.has(n.unless))) wanted.set(n.id, { ...n, owner: c.id });
    }
  }
  if (!wanted.size) return found;
  let rows: ChunkRow[] = [];
  try {
    rows = await store.getChunks([...wanted.keys()]);
  } catch (err) {
    console.error("neighbour lookup failed", err);
    return found;
  }
  const present = new Set(rows.map((c) => c.id));
  const order = [...wanted.keys()];
  const kept = rows
    .filter((c) => {
      const n = wanted.get(c.id)!;
      return c.text.length <= SHORT_CHUNK_CHARS && NEIGHBOUR_KINDS.has(classifyChunk(c)) && !(n.unless && present.has(n.unless));
    })
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    .slice(0, MAX_SHORT_NEIGHBOURS);
  const of = (owner: string, before: boolean) => kept.filter((k) => wanted.get(k.id)!.owner === owner && wanted.get(k.id)!.before === before);
  return found.flatMap((c) => [...of(c.id, true), c, ...of(c.id, false)]);
}

/** Vectors read from Vectorize per call, and calls made at once. */
const VECTOR_BATCH = 20;
const VECTOR_CALLS = 4;

/** Bindings-backed search: Workers AI for embeddings, Vectorize for both indexes. */
export function cloudflareSearch(env: { AI: Ai; VECTORIZE: VectorizeIndex; NOTES_INDEX: VectorizeIndex }): Search {
  return {
    async embed(text) {
      const out = (await env.AI.run(EMBEDDING_MODEL, { text: [text] })) as { data: number[][] };
      const v = out.data[0];
      if (!v) throw new Error("embedding model returned no vector");
      return v;
    },
    async queryRules(vector, topK) {
      const res = await env.VECTORIZE.query(vector, { topK });
      return res.matches.map((m) => ({ id: m.id, score: m.score }));
    },
    async queryNotes(vector, topK) {
      const res = await env.NOTES_INDEX.query(vector, { topK });
      return res.matches.map((m) => ({ id: m.id, score: m.score }));
    },
    async rulesVectors(ids) {
      const found: { id: string; values: ArrayLike<number> }[] = [];
      // A few calls at a time, not every batch at once.
      for (let i = 0; i < ids.length; i += VECTOR_BATCH * VECTOR_CALLS) {
        const calls: Promise<VectorizeVector[]>[] = [];
        for (let j = i; j < Math.min(ids.length, i + VECTOR_BATCH * VECTOR_CALLS); j += VECTOR_BATCH) {
          calls.push(env.VECTORIZE.getByIds(ids.slice(j, j + VECTOR_BATCH)));
        }
        for (const v of (await Promise.all(calls)).flat()) if (v.values) found.push({ id: v.id, values: v.values });
      }
      return found;
    },
    async upsertNote(id, vector) {
      await env.NOTES_INDEX.upsert([{ id: `c:${id}`, values: vector }]);
    },
    async deleteNote(id) {
      await env.NOTES_INDEX.deleteByIds([`c:${id}`]);
    },
  };
}
