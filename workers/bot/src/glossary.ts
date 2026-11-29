// Reads 40k shorthand in a question ("can my PBs...", "Smurfs vs Custards") so retrieval and Claude see what the
// member meant. Built-in terms live in glossaryData.ts; members add their own with /glossary add, and moderators
// verify or reject those like corrections.

import { COMMON_WORDS, FACTIONS, GROUPS, NAME_MEANINGS, type Faction, type TermKind } from "./glossaryData";

export interface GlossaryEntry {
  term: string;
  meaning: string;
  kind: TermKind | "member";
  /** Faction keys; empty for general terms. */
  factions: string[];
  source: "builtin" | "member";
  /** Member terms: a moderator verified it. */
  verified?: boolean;
  /** Member terms: their row id. */
  id?: number;
}

export interface TermMeaning {
  meaning: string;
  kind: GlossaryEntry["kind"];
  /** The army it belongs to, when it belongs to exactly one. */
  faction: string | null;
  source: GlossaryEntry["source"];
  verified: boolean;
}

export interface TermHit {
  /** As written in the question. */
  text: string;
  start: number;
  end: number;
  meanings: TermMeaning[];
}

/** Enough for any real question; a question can't be blown up by a wall of shorthand. */
export const MAX_HITS = 12;
/** Lore slang read on top of MAX_HITS: it is never spelled out in the search, only explained to Claude. */
export const MAX_LORE_HITS = 4;
/** Readings each glossary remembers (see Glossary.scan). */
const MAX_CACHED_READINGS = 32;
const MAX_MEANINGS = 4;

export const TERM_LIMITS = { term: 40, meaning: 100 } as const;
const MAX_EXPANDED_CHARS = 1500;

/** A term, its singular and its plural, as keys: what the same words in a question are read by. */
export function termForms(term: string): string[] {
  const k = termKey(term);
  // A lower-case s ends a plural ("PBs", "Smurfs"), but not when it is part of the acronym ("LoS", "KoS"), and a
  // two-letter word typed in lower case ("los") is left alone.
  const raw = normalizeQuotes(term).trim();
  const plural = /[^s]'?s$/.test(raw) && (/\p{Lu}'?s$/u.test(raw) || k.length > 3);
  const single = plural ? k.replace(/(?:'s|s)$/, "") : k;
  return [...new Set([k, single, `${single}s`])];
}

/**
 * Every key a rejection of this term must cover. Questions read a term with or without an s in any case, so
 * rejecting "PB" must also stop "PBS", and rejecting "PBS" must stop "PB".
 */
export function rejectionForms(term: string): string[] {
  const k = termKey(term);
  const bare = k.length > 2 ? k.replace(/s$/, "") : k;
  return [...new Set([...termForms(term), bare, `${bare}s`])];
}

const FACTION_BY_KEY = new Map(FACTIONS.map((f) => [f.key, f]));

export function factionName(key: string): string | null {
  return FACTION_BY_KEY.get(key)?.name ?? null;
}

/** Same length as the input, so match positions still line up. */
function normalizeQuotes(s: string): string {
  return s.replace(/[‘’ʼ]/g, "'");
}

/** A meaning with case, spacing and punctuation ignored, so "Poop." and "poop" are the same meaning. */
export function meaningKey(meaning: string): string {
  return termKey(meaning).replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();
}

/** "Daemon Prince" and "Daemon Princes" are one meaning when reading a question. */
function sameMeaning(meaning: string): string {
  return meaningKey(meaning).replace(/s$/, "");
}

/** Lower-case, single spaces, straight apostrophes. Two terms with the same key are the same term. */
export function termKey(term: string): string {
  return normalizeQuotes(term).trim().replace(/\s+/g, " ").toLowerCase();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * The word and its likely base forms: "charging" → charg, charge; "ones" → one. Words under four letters are
 * only taken as written, so "los" isn't "lo".
 */
function wordForms(w: string): string[] {
  if (w.length < 4) return [w];
  if (w.length === 4) return [w, w.replace(/s$/, "")];
  const stems = [w.replace(/(?:es|s|ed|ing)$/, ""), w.replace(/(?:s|d|ing)$/, "")];
  return [w, ...stems, ...stems.map((s) => `${s}e`)];
}

/** Made only of everyday or rules words ("we", "my unit", "charges"). */
export function isCommonPhrase(term: string): boolean {
  const words = termKey(term).split(/[\s/-]+/).filter(Boolean);
  return words.length > 0 && words.every((w) => wordForms(w).some((f) => COMMON_WORDS.has(f)));
}

/** A term spelled like everyday words only matches exactly as written (capitals and all). */
function exactCase(term: string): boolean {
  return isCommonPhrase(term);
}

/**
 * The term's words, allowing a plural or possessive after it. That it stands as whole words is checked by
 * wholeMatches, not by lookarounds here: hundreds of patterns with Unicode lookbehinds took seconds of CPU to
 * compile on the first question a fresh Worker read.
 */
function termPattern(term: string): RegExp {
  const body = escapeRegExp(normalizeQuotes(term).trim()).replace(/\s+/g, "\\s+");
  // Only a plain "s": "PBs", "Smurfs". "es" would turn AP into "apes" and AC into "aces".
  const plural = /s$/i.test(term) ? "" : "s?";
  // A possessive is taken whole ("PB's"), so the spelled-out meaning goes after it.
  return new RegExp(`${body}${plural}(?:'s)?`, exactCase(term) ? "gu" : "giu");
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const DIGIT = /\p{N}/u;
const SPACE = /\s/u;

/**
 * Whether text[start..end] stands as whole words. A quote before it is fine ('CSM'), an apostrophe inside a word
 * isn't (T'au). An everyday-word term (exact) never follows a number, so "10 AM" stays a time.
 */
function wholeWord(text: string, start: number, end: number, exact: boolean): boolean {
  const prev = text[start - 1] ?? "";
  const prev2 = text[start - 2] ?? "";
  if (WORD_CHAR.test(prev) || WORD_CHAR.test(text[end] ?? "")) return false;
  if (prev === "'" && LETTER_OR_DIGIT.test(prev2)) return false;
  return !(exact && SPACE.test(prev) && DIGIT.test(prev2));
}

/** Where a term's pattern matches as whole words. A match inside a longer word is skipped, and the search goes on. */
function wholeMatches(re: RegExp, text: string, exact: boolean): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[0].length;
    if (m[0] && wholeWord(text, m.index, end, exact)) {
      out.push({ start: m.index, end });
      re.lastIndex = end;
    } else {
      re.lastIndex = m.index + 1;
    }
  }
  return out;
}

interface Compiled {
  re: RegExp;
  /** Spelled like everyday words, so matched only as written. */
  exact: boolean;
  entries: GlossaryEntry[];
}

function groupKey(term: string): string {
  return exactCase(term) ? `=${normalizeQuotes(term).trim().replace(/\s+/g, " ")}` : termKey(term);
}

/** Groups entries by term. Groups in `base` are reused (their regexes aren't built again), never changed. */
function compile(entries: GlossaryEntry[], base = new Map<string, Compiled>()): Map<string, Compiled> {
  const groups = new Map(base);
  for (const e of entries) {
    const key = groupKey(e.term);
    const g = groups.get(key);
    if (!g) groups.set(key, { re: termPattern(e.term), exact: exactCase(e.term), entries: [e] });
    else groups.set(key, { ...g, entries: [...g.entries, e] });
  }
  return groups;
}

export const BUILTIN_ENTRIES: GlossaryEntry[] = GROUPS.flatMap((g) =>
  g.rows.map(([term, meaning]) => ({ term, meaning, kind: g.kind, factions: g.factions, source: "builtin" as const })),
);

const BUILTIN = compile(BUILTIN_ENTRIES);
/** Full army names: they say which army a question is about, but need no expanding. */
const NAMES: { re: RegExp; exact: boolean; faction: string }[] = FACTIONS.flatMap((f) =>
  f.names.map((n) => ({ re: termPattern(n), exact: exactCase(n), faction: f.key })),
);
/**
 * An army's other names ("Heretic Astartes", "Imperial Guard") for /glossary lookup only: questions read them as
 * army names, never spelled out.
 */
const NAME_ENTRIES: GlossaryEntry[] = FACTIONS.flatMap((f) =>
  // Not the army's own name in another number ("Space Marine"): looking that up lists the army's shorthand instead.
  f.names.filter((n) => !termForms(n).some((k) => termForms(f.name).includes(k))).map((n) => ({ term: n, meaning: NAME_MEANINGS[termKey(n)] ?? f.name, kind: "army" as const, factions: [f.key], source: "builtin" as const })),
);

/** The faction and its main army (Blood Angels → Space Marines too). */
function withParents(keys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const k of keys) {
    out.add(k);
    const parent = FACTION_BY_KEY.get(k)?.parent;
    if (parent) out.add(parent);
  }
  return out;
}

/** One entry per meaning: the same meaning listed under several armies (or by a member too) is merged. */
function distinct(entries: GlossaryEntry[]): GlossaryEntry[] {
  const byMeaning = new Map<string, GlossaryEntry>();
  for (const e of entries) {
    const k = sameMeaning(e.meaning);
    const seen = byMeaning.get(k);
    if (!seen) byMeaning.set(k, { ...e, factions: [...e.factions] });
    else {
      seen.factions = [...new Set([...seen.factions, ...e.factions])];
      // A built-in or verified meaning is the stronger one to show.
      if (seen.source === "member" && (e.source === "builtin" || (e.verified && !seen.verified))) {
        Object.assign(seen, { ...e, factions: seen.factions });
      }
    }
  }
  return [...byMeaning.values()];
}

/**
 * Written in capitals: "IF MY UNIT CHARGES CAN IT FIGHT FIRST?". Judged on the longer words only, since a question
 * full of acronyms ("WE vs DG CSM TS GSC?") isn't shouting.
 */
function isShouting(q: string): boolean {
  const words = q.match(/\p{L}{4,}/gu) ?? [];
  const upper = words.filter((w) => w === w.toUpperCase()).length;
  return words.length >= 2 && upper / words.length > 0.7;
}

/** The meaning itself is written in the question, around the words at start..end. */
function spelledOut(q: string, meaning: string, start: number, end: number): boolean {
  const m = normalizeQuotes(meaning).trim();
  if (!m) return false;
  // Matched on the question itself (not a lower-cased copy, which can change length), so positions line up.
  for (const hit of q.matchAll(new RegExp(escapeRegExp(m), "giu"))) {
    if (hit.index <= start && hit.index + hit[0].length >= end) return true;
  }
  return false;
}

function toMeaning(e: GlossaryEntry): TermMeaning {
  return {
    meaning: e.meaning,
    kind: e.kind,
    faction: e.factions.length === 1 ? factionName(e.factions[0]!) : null,
    source: e.source,
    verified: e.source === "builtin" || !!e.verified,
  };
}

export class Glossary {
  private compiled: Compiled[];
  private constructor(groups: Map<string, Compiled>) {
    this.compiled = [...groups.values()];
  }

  static builtin = new Glossary(BUILTIN);

  /**
   * The built-in terms plus members' terms. Answers pass only verified ones: a term no moderator has looked at
   * yet never changes how a question is read. /glossary lookup passes every term that isn't rejected.
   */
  static withMemberTerms(member: GlossaryEntry[]): Glossary {
    // A member's meaning for a built-in term joins it rather than competing for the same words.
    return member.length ? new Glossary(compile(member, BUILTIN)) : Glossary.builtin;
  }

  private all(): GlossaryEntry[] {
    return this.compiled.flatMap((c) => c.entries);
  }

  /** Every entry for a term, whatever army it belongs to. */
  lookup(term: string): GlossaryEntry[] {
    // Questions read "PBs" and "CSM's" through "PB" and "CSM" as well, so lookups do too.
    const forms = new Set(termForms(term));
    return [...this.all(), ...NAME_ENTRIES].filter((e) => forms.has(termKey(e.term)));
  }

  /** Entries whose meaning contains the text (for "what's the shorthand for Plaguebearers?"). */
  reverseLookup(text: string, limit = 15): GlossaryEntry[] {
    const k = termKey(text);
    if (k.length < 3) return [];
    // Not lore slang: "Mon-keigh" mentions the Aeldari but isn't their shorthand.
    return this.all().filter((e) => e.kind !== "lore" && termKey(e.meaning).includes(k)).slice(0, limit);
  }

  /**
   * The shorthand in a question, with what it most likely means given the armies the question mentions. Each
   * reading is listed once (its first place in the question). Uses whatever members' terms this glossary was
   * built with: answers build it with verified ones only.
   */
  find(question: string): TermHit[] {
    return this.scan(question).hits;
  }

  /**
   * Recent readings, so the same text isn't scanned twice: an answer reads its question for the search and again
   * for lore, the announcer reads each member's armies for jokes and for feuds. Results are never changed by callers.
   */
  private readings = new Map<string, { hits: TermHit[]; named: string[] }>();

  private scan(question: string): { hits: TermHit[]; named: string[] } {
    const cached = this.readings.get(question);
    if (cached) return cached;
    const read = this.read(question);
    if (this.readings.size >= MAX_CACHED_READINGS) this.readings.clear();
    this.readings.set(question, read);
    return read;
  }

  private read(question: string): { hits: TermHit[]; named: string[] } {
    const q = normalizeQuotes(question);
    type Span = { start: number; end: number; group?: Compiled; faction?: string };
    const spans: Span[] = [];
    // In a question written in capitals, "IF MY UNIT..." isn't Imperial Fists.
    const shouting = isShouting(q);
    for (const group of this.compiled) {
      if (shouting && group.exact) continue;
      for (const m of wholeMatches(group.re, q, group.exact)) spans.push({ ...m, group });
    }
    for (const n of NAMES) {
      for (const m of wholeMatches(n.re, q, n.exact)) spans.push({ ...m, faction: n.faction });
    }
    // Longest first, so "Sisters of Silence" wins over "Sisters" and "Chaos Space Marines" over "Space Marines".
    // On a tie a term beats a plain army name.
    spans.sort((a, b) => b.end - b.start - (a.end - a.start) || Number(!!a.faction) - Number(!!b.faction) || a.start - b.start);
    const taken: (Span & { more?: GlossaryEntry[]; alsoArmy?: string })[] = [];
    for (const s of spans) {
      const over = taken.find((t) => s.start < t.end && t.start < s.end);
      const same = over && over.start === s.start && over.end === s.end;
      // Two terms reading exactly the same words ("PB" with its plural, and a member's "PBs") are one reading.
      if (same && s.group && over.group) over.more = [...(over.more ?? []), ...s.group.entries];
      // A term spelled exactly like an army's name (a member's from before it was one) still names that army.
      else if (same && s.faction && over.group) over.alsoArmy ??= s.faction;
      else if (!over) taken.push(s);
    }
    taken.sort((a, b) => a.start - b.start);

    // Armies the question names, or that a term which can only mean one thing belongs to.
    const named: string[] = [];
    const mentioned: string[] = [];
    const resolved = taken.flatMap((s) => {
      if (s.faction) { named.push(s.faction); mentioned.push(s.faction); return []; }
      if (s.alsoArmy) { named.push(s.alsoArmy); mentioned.push(s.alsoArmy); }
      const entries = distinct([...s.group!.entries, ...(s.more ?? [])]);
      const only = entries[0]!;
      // Lore slang (Omnissiah, Gue'la) is often a joke in passing, so it never says which army a question is about.
      if (entries.length === 1 && only.factions.length === 1 && only.kind !== "lore") mentioned.push(only.factions[0]!);
      return [{ span: s, entries }];
    });
    const direct = new Set(mentioned);
    const context = withParents(mentioned);
    // A meaning fits an army the question names, that army's main army (a Space Marines unit in a Space Wolves
    // question), or a chapter of an army named outright (Black Templars in a Space Marines question). Never a
    // sibling chapter: a Space Wolves question doesn't make BT Black Templars.
    const fitsContext = (e: GlossaryEntry) => e.factions.some((f) => context.has(f) || direct.has(FACTION_BY_KEY.get(f)?.parent ?? ""));

    const readings = resolved
      .map(({ span, entries }) => {
        let kept = entries;
        if (entries.length > 1 && context.size) {
          const fits = entries.filter(fitsContext);
          const general = entries.filter((e) => !e.factions.length);
          // The army's meaning and any general one; with no army match, a general meaning beats another army's.
          if (fits.length) kept = [...fits, ...general.filter((e) => !fits.includes(e))];
          else if (general.length) kept = general;
        }
        return { text: question.slice(span.start, span.end), start: span.start, end: span.end, meanings: kept.slice(0, MAX_MEANINGS).map(toMeaning) };
      })
      // Already spelled out: "Wardens" in "Custodian Wardens", "Tyrant" in "Hive Tyrant".
      .filter((h) => !h.meanings.some((m) => spelledOut(q, m.meaning, h.start, h.end)));

    const seen = new Set<string>();
    const once = readings
      // "PB vs PBs" is read once.
      .filter((h) => {
        const k = h.meanings.map((m) => sameMeaning(m.meaning)).join("|");
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    // Lore slang has its own small allowance, so chatty nicknames can't push rules shorthand out.
    const isLore = (h: TermHit) => h.meanings.every((m) => m.kind === "lore");
    const keep = new Set([...once.filter((h) => !isLore(h)).slice(0, MAX_HITS), ...once.filter(isLore).slice(0, MAX_LORE_HITS)]);
    const hits = once.filter((h) => keep.has(h));
    return { hits, named };
  }

  /**
   * The question with each piece of shorthand spelled out after it, for the embedding search:
   * "Can PBs (Plaguebearers) ..." finds the Plaguebearers datasheet where "PBs" alone finds nothing.
   * Lore slang is still among the hits (Claude is told what it means), just not spelled out in the search text.
   */
  expand(question: string): { text: string; hits: TermHit[] } {
    const hits = this.find(question);
    let text = "";
    let last = 0;
    for (const h of hits) {
      // Keep the search text well inside what the embedding model reads.
      if (text.length > MAX_EXPANDED_CHARS) break;
      // Setting slang (Mon-keigh, Blood God) isn't rules text: spelled out, it would only pull the search off the rules.
      const rules = h.meanings.filter((m) => m.kind !== "lore");
      if (!rules.length) continue;
      text += `${question.slice(last, h.end)} (${rules.map((m) => m.meaning).join(" or ")})`;
      last = h.end;
    }
    return { text: text + question.slice(last), hits };
  }

  /** The armies a piece of text names, by full name or shorthand ("Smurfs, Orks" → Ultramarines, Orks). */
  factionsIn(text: string): Faction[] {
    const { hits, named } = this.scan(text);
    const keys = new Set(named);
    for (const h of hits) {
      for (const m of h.meanings) {
        if (m.kind !== "army") continue;
        const f = FACTIONS.find((x) => x.name === m.faction);
        if (f) keys.add(f.key);
      }
    }
    return FACTIONS.filter((f) => keys.has(f.key));
  }
}

/** The army whose name (or one of its other names) this is, exactly: "Night Lords", "Imperial Guard". */
export function resolveFactionByName(input: string): Faction | null {
  const k = termKey(input);
  return FACTIONS.find((f) => termKey(f.name) === k || f.key === k || f.names.some((n) => termKey(n) === k)) ?? null;
}

/** An army's built-in shorthand, in any case ("sisters", "csm"). */
function resolveFactionByTerm(input: string): Faction | null {
  const k = termKey(input);
  const keys = new Set(BUILTIN_ENTRIES.filter((e) => e.kind === "army" && termKey(e.term) === k).flatMap((e) => e.factions));
  return keys.size === 1 ? FACTION_BY_KEY.get([...keys][0]!) ?? null : null;
}

/** "Chaos Daemons", "daemons", "CD": the army a member typed, or null if it isn't one the bot knows. */
export function resolveFaction(input: string): Faction | null {
  const byName = resolveFactionByName(input) ?? resolveFactionByTerm(input);
  if (byName) return byName;
  const found = Glossary.builtin.factionsIn(input);
  return found.length === 1 ? found[0]! : null;
}

/** Allowed in a member's term: letters, digits, spaces and a little punctuation (C'tan, TH/SS, Tech-Priest). */
const TERM_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} '’&./-]*$/u;

/** A meaning is a plain name or phrase: no links, mentions, markup or tags. */
const LOOKS_LIKE_LINK = /[\p{L}\p{N}]\.\p{L}{2,}/u;
const MEANING_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} '\u2019,.()&/!-]*$/u;

/** Why a member's term can't be added, or null if it can. */
export function checkMemberTerm(term: string, meaning: string): string | null {
  const t = term.trim().replace(/\s+/g, " ");
  const m = meaning.trim().replace(/\s+/g, " ");
  if (t.length < 2 || t.length > TERM_LIMITS.term) return `The shorthand must be 2 to ${TERM_LIMITS.term} characters.`;
  if (!TERM_CHARS.test(t)) return "The shorthand can only use letters, numbers, spaces and ' & . / -";
  if (/^\p{N}+$/u.test(t)) return "The shorthand can't be just a number.";
  // Only a short acronym can be made of everyday letters ("DW"); "CHARGE" is still the word charge.
  if (isCommonPhrase(t) && (t !== t.toUpperCase() || t.includes(" ") || t.length > 4)) {
    return `"${t}" is made of everyday or rules words, so it would change ordinary questions. Write a one-word acronym in capitals.`;
  }
  if (termForms(t).some((f) => resolveFactionByName(f))) return `"${t}" is already the name of an army.`;
  if (m.length < 2 || m.length > TERM_LIMITS.meaning) return `The meaning must be 2 to ${TERM_LIMITS.meaning} characters.`;
  if (!MEANING_CHARS.test(m)) return "The meaning can only use letters, numbers, spaces and ' , . ( ) & / - !";
  if (LOOKS_LIKE_LINK.test(m)) return "The meaning can't be a link or web address.";
  if (termKey(t) === termKey(m)) return "The meaning is the same as the shorthand.";
  return null;
}

/** For the announcer: the well-known jokes about the armies a member plays. */
export function armyLore(armies: string): { army: string; jokes: string[] }[] {
  return Glossary.builtin.factionsIn(armies).flatMap((f) => (f.lore?.length ? [{ army: f.name, jokes: f.lore }] : []));
}
