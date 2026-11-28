// Reads 40k shorthand in a question ("can my PBs...", "Smurfs vs Custards") so retrieval and Claude see what the
// member meant. Built-in terms live in glossaryData.ts; members add their own with /glossary add, and moderators
// verify or reject those like corrections.

import { COMMON_WORDS, FACTIONS, GROUPS, type Faction, type TermKind } from "./glossaryData";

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
const MAX_MEANINGS = 4;

export const TERM_LIMITS = { term: 40, meaning: 100 } as const;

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

/** Lower-case, single spaces, straight apostrophes. Two terms with the same key are the same term. */
export function termKey(term: string): string {
  return normalizeQuotes(term).trim().replace(/\s+/g, " ").toLowerCase();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** The word, and (for longer words, so "los" isn't "lo") the word without an -s, -es, -ed or -ing ending. */
function wordForms(w: string): string[] {
  return w.length < 5 ? [w] : [w, w.replace(/(?:es|s|ed|ing)$/, ""), w.replace(/(?:s|d|ing)$/, "")];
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

/** The term as a whole word (or words), allowing a plural or possessive after it. */
function termPattern(term: string): RegExp {
  const body = escapeRegExp(normalizeQuotes(term).trim()).replace(/\s+/g, "\\s+");
  // Only a plain "s": "PBs", "Smurfs". "es" would turn AP into "apes" and AC into "aces".
  const plural = /s$/i.test(term) ? "" : "s?";
  return new RegExp(`(?<![\\p{L}\\p{N}_'])${body}${plural}(?![\\p{L}\\p{N}_])`, exactCase(term) ? "gu" : "giu");
}

interface Compiled {
  re: RegExp;
  entries: GlossaryEntry[];
}

function compile(entries: GlossaryEntry[]): Compiled[] {
  const groups = new Map<string, Compiled>();
  for (const e of entries) {
    const key = exactCase(e.term) ? `=${normalizeQuotes(e.term).trim().replace(/\s+/g, " ")}` : termKey(e.term);
    const g = groups.get(key);
    if (g) g.entries.push(e);
    else groups.set(key, { re: termPattern(e.term), entries: [e] });
  }
  return [...groups.values()];
}

export const BUILTIN_ENTRIES: GlossaryEntry[] = GROUPS.flatMap((g) =>
  g.rows.map(([term, meaning]) => ({ term, meaning, kind: g.kind, factions: g.factions, source: "builtin" as const })),
);

const BUILTIN = compile(BUILTIN_ENTRIES);
/** Full army names: they say which army a question is about, but need no expanding. */
const NAMES: { re: RegExp; faction: string }[] = FACTIONS.flatMap((f) => f.names.map((n) => ({ re: termPattern(n), faction: f.key })));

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
    const k = meaningKey(e.meaning);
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

/** The meaning itself is written in the question, around the words at start..end. */
function spelledOut(q: string, meaning: string, start: number, end: number): boolean {
  const lower = q.toLowerCase();
  const m = normalizeQuotes(meaning).toLowerCase();
  if (!m) return false;
  for (let i = lower.indexOf(m, Math.max(0, end - m.length)); i >= 0 && i <= start; i = lower.indexOf(m, i + 1)) {
    if (i + m.length >= end) return true;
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
  /**
   * `sure`: built-in and verified terms. `unsure`: members' terms no moderator has looked at yet. Those never
   * change how a sure term is read: they only add a meaning to the exact same words, or fill words nothing else reads.
   */
  private constructor(private sure: Compiled[], private unsure: Compiled[] = []) {}

  static builtin = new Glossary(BUILTIN);

  /** The built-in terms plus members' terms (rejected ones must already be left out). */
  static withMemberTerms(member: GlossaryEntry[]): Glossary {
    if (!member.length) return Glossary.builtin;
    const verified = member.filter((e) => e.verified);
    return new Glossary(verified.length ? compile([...BUILTIN_ENTRIES, ...verified]) : BUILTIN, compile(member.filter((e) => !e.verified)));
  }

  private all(): GlossaryEntry[] {
    return [...this.sure, ...this.unsure].flatMap((c) => c.entries);
  }

  /** Every entry for a term, whatever army it belongs to. */
  lookup(term: string): GlossaryEntry[] {
    const k = termKey(term);
    return this.all().filter((e) => termKey(e.term) === k);
  }

  /** Entries whose meaning contains the text (for "what's the shorthand for Plaguebearers?"). */
  reverseLookup(text: string, limit = 15): GlossaryEntry[] {
    const k = termKey(text);
    if (k.length < 3) return [];
    return this.all().filter((e) => termKey(e.meaning).includes(k)).slice(0, limit);
  }

  /**
   * The shorthand in a question, with what it most likely means given the armies the question mentions. Each
   * reading is listed once (its first place in the question). Members' unverified meanings are included, marked.
   */
  find(question: string): TermHit[] {
    return this.scan(question).hits;
  }

  private scan(question: string): { hits: TermHit[]; named: string[] } {
    const q = normalizeQuotes(question);
    type Span = { start: number; end: number; group?: Compiled; faction?: string };
    const spans: Span[] = [];
    for (const group of this.sure) {
      for (const m of q.matchAll(group.re)) spans.push({ start: m.index, end: m.index + m[0].length, group });
    }
    for (const n of NAMES) {
      for (const m of q.matchAll(n.re)) spans.push({ start: m.index, end: m.index + m[0].length, faction: n.faction });
    }
    // Longest first, so "Sisters of Silence" wins over "Sisters" and "Chaos Space Marines" over "Space Marines".
    // On a tie a term beats a plain army name.
    spans.sort((a, b) => b.end - b.start - (a.end - a.start) || Number(!!a.faction) - Number(!!b.faction) || a.start - b.start);
    const taken: Span[] = [];
    for (const s of spans) if (!taken.some((t) => s.start < t.end && t.start < s.end)) taken.push(s);
    taken.sort((a, b) => a.start - b.start);

    // Armies the question names, or that a term which can only mean one thing belongs to. A member's
    // unverified term never steers how the rest of the question is read.
    const named: string[] = [];
    const mentioned: string[] = [];
    const resolved = taken.flatMap((s) => {
      if (s.faction) { named.push(s.faction); mentioned.push(s.faction); return []; }
      const entries = distinct(s.group!.entries);
      const only = entries[0]!;
      if (entries.length === 1 && only.factions.length === 1 && (only.source === "builtin" || only.verified)) mentioned.push(only.factions[0]!);
      return [{ span: s, entries }];
    });
    const context = withParents(mentioned);

    const sureHits = resolved
      .map(({ span, entries }) => {
        let kept = entries;
        if (entries.length > 1 && context.size) {
          const fits = entries.filter((e) => [...withParents(e.factions)].some((f) => context.has(f)));
          if (fits.length) kept = [...fits, ...entries.filter((e) => !e.factions.length && !fits.includes(e))];
        }
        return { text: question.slice(span.start, span.end), start: span.start, end: span.end, meanings: kept.slice(0, MAX_MEANINGS).map(toMeaning) };
      })
      // Already spelled out: "Wardens" in "Custodian Wardens", "Tyrant" in "Hive Tyrant".
      .filter((h) => !h.meanings.some((m) => spelledOut(q, m.meaning, h.start, h.end)));

    // Members' unreviewed terms, after everything else is read.
    const unsureSpans: { start: number; end: number; group: Compiled }[] = [];
    for (const group of this.unsure) {
      for (const m of q.matchAll(group.re)) unsureSpans.push({ start: m.index, end: m.index + m[0].length, group });
    }
    unsureSpans.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
    const extraHits: TermHit[] = [];
    const filled: { start: number; end: number }[] = [];
    for (const u of unsureSpans) {
      const extra = distinct(u.group.entries).map(toMeaning);
      const same = sureHits.find((h) => h.start === u.start && h.end === u.end);
      if (same) {
        const have = new Set(same.meanings.map((m) => meaningKey(m.meaning)));
        same.meanings = [...same.meanings, ...extra.filter((m) => !have.has(meaningKey(m.meaning)))].slice(0, MAX_MEANINGS);
        continue;
      }
      // Never over (or inside) words a sure term, an army name or a longer member term already reads.
      if ([...taken, ...filled].some((t) => u.start < t.end && t.start < u.end)) continue;
      filled.push(u);
      const hit = { text: question.slice(u.start, u.end), start: u.start, end: u.end, meanings: extra.slice(0, MAX_MEANINGS) };
      if (!hit.meanings.some((m) => spelledOut(q, m.meaning, hit.start, hit.end))) extraHits.push(hit);
    }

    const seen = new Set<string>();
    const hits = [...sureHits, ...extraHits]
      .sort((a, b) => a.start - b.start)
      // "PB vs PBs" is read once.
      .filter((h) => {
        const k = h.meanings.map((m) => meaningKey(m.meaning)).join("|");
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, MAX_HITS);
    return { hits, named };
  }

  /**
   * The question with each piece of shorthand spelled out after it, for the embedding search:
   * "Can PBs (Plaguebearers) ..." finds the Plaguebearers datasheet where "PBs" alone finds nothing.
   * Only built-in and verified meanings are spelled out; `hits` has every reading, for Claude.
   */
  expand(question: string): { text: string; hits: TermHit[] } {
    const hits = this.find(question);
    let text = "";
    let last = 0;
    for (const h of hits) {
      const sure = h.meanings.filter((m) => m.verified);
      if (!sure.length) continue;
      text += `${question.slice(last, h.end)} (${sure.map((m) => m.meaning).join(" or ")})`;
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
        if (m.kind !== "army" || !m.verified) continue;
        const f = FACTIONS.find((x) => x.name === m.faction);
        if (f) keys.add(f.key);
      }
    }
    return FACTIONS.filter((f) => keys.has(f.key));
  }
}

function resolveFactionByName(input: string): Faction | null {
  const k = termKey(input);
  return FACTIONS.find((f) => termKey(f.name) === k || f.key === k || f.names.some((n) => termKey(n) === k)) ?? null;
}

/** "Chaos Daemons", "daemons", "CD": the army a member typed, or null if it isn't one the bot knows. */
export function resolveFaction(input: string): Faction | null {
  const byName = resolveFactionByName(input);
  if (byName) return byName;
  const found = Glossary.builtin.factionsIn(input);
  return found.length === 1 ? found[0]! : null;
}

/** Allowed in a member's term: letters, digits, spaces and a little punctuation (C'tan, TH/SS, Tech-Priest). */
const TERM_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} '’&./-]*$/u;

/** A meaning is a plain name or phrase: no links, mentions, markup or tags. */
const MEANING_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} '\u2019,.()&/!-]*$/u;

/** Why a member's term can't be added, or null if it can. */
export function checkMemberTerm(term: string, meaning: string): string | null {
  const t = term.trim().replace(/\s+/g, " ");
  const m = meaning.trim().replace(/\s+/g, " ");
  if (t.length < 2 || t.length > TERM_LIMITS.term) return `The shorthand must be 2 to ${TERM_LIMITS.term} characters.`;
  if (!TERM_CHARS.test(t)) return "The shorthand can only use letters, numbers, spaces and ' & . / -";
  if (/^\p{N}+$/u.test(t)) return "The shorthand can't be just a number.";
  if (isCommonPhrase(t) && (t !== t.toUpperCase() || t.includes(" "))) {
    return `"${t}" is made of everyday or rules words, so it would change ordinary questions. Write a one-word acronym in capitals.`;
  }
  if (resolveFactionByName(t)) return `"${t}" is already the name of an army.`;
  if (m.length < 2 || m.length > TERM_LIMITS.meaning) return `The meaning must be 2 to ${TERM_LIMITS.meaning} characters.`;
  if (!MEANING_CHARS.test(m)) return "The meaning can only use letters, numbers, spaces and ' , . ( ) & / - !";
  if (termKey(t) === termKey(m)) return "The meaning is the same as the shorthand.";
  return null;
}

/** For the announcer: the well-known jokes about the armies a member plays. */
export function armyLore(armies: string): { army: string; jokes: string[] }[] {
  return Glossary.builtin.factionsIn(armies).flatMap((f) => (f.lore?.length ? [{ army: f.name, jokes: f.lore }] : []));
}
