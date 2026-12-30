// Core Rules diagrams, worked examples and boxes have headings of their own but no section number, so a citation of one
// ("Core Rules, p. 63, Engaged Monsters/Vehicles – Shooting") wouldn't say which rule it shows. This finds the numbered
// section such a chunk illustrates, by matching its heading against the section headings beside it, so it can be cited
// as "17.03 Shooting at Engaged Monsters and Vehicles: Engaged Monsters/Vehicles – Shooting" and the rule itself added.

import { classifyChunk } from "./authority";
import { cleanHeading, sectionNumber } from "../../shared/heading";
import { ONLINE_CORE_RULES_DOC } from "../../shared/coreRules";
import type { ChunkRow, Store } from "./store";

/** Longest heading cleanHeading keeps whole (shared/heading.ts MAX_LENGTH). */
const MAX_LABEL = 120;

/**
 * A diagram or box is labelled with its section ("17.03 Shooting at Engaged Monsters and Vehicles: Engaged
 * Monsters/Vehicles – Shooting", "18.03 Disembarking, continued"). When that is longer than max, the section's title is
 * cut, at a word, rather than the end, which is what tells the diagram apart from the section's rule cited beside it:
 * "17.03 Shooting at…: Engaged Monsters/Vehicles – Shooting". Other headings are returned as they are.
 */
export function shortenLabel(heading: string, max: number): string {
  // Core Rules section titles have no colons, so the first ": " is the one sectionFor put there.
  const m = /^(\d{2}\.\d{2} )(.+?)(: .+|, continued)$/.exec(heading);
  if (heading.length <= max || !m) return heading;
  const [, number, title, rest] = m as unknown as [string, string, string, string];
  const room = max - number.length - rest.length;
  // No room for any of the section's title: the number and the diagram's own name, which is what sets it apart.
  if (room < 8) return rest.startsWith(": ") ? `${number}${rest.slice(2)}` : heading;
  const cut = title.slice(0, room - 1);
  const word = cut.lastIndexOf(" ");
  return `${number}${(word >= room / 2 ? cut.slice(0, word) : cut).trimEnd()}…${rest}`;
}

/** Most numbered rules added beside the diagrams, examples and boxes that belong to them. */
export const MAX_SECTION_RULES = 3;

/**
 * Headings that start a part of the Core Rules of their own: the Rules Appendix and its "Continued in the App" note,
 * and updates and FAQs. Nothing after one belongs to the numbered section before it.
 */
const OWN_PART =
  /^(?:rules appendix|continued in the app|(?:rules )?updates?\b|faqs?\b|frequently asked|errata|(?:designer'?s )?commentary|glossary)/i;
/** Lists of other rules ("See also") and phase overview strips ("1. Start of Charge Phase 2. Charge …") are no section's. */
const NOT_A_SECTION = /^(?:see also\b|\d{1,2}\. )/i;
/**
 * A page's chapter tab before a chapter's opening text or a box that spans the chapter: "18 TRANSPORT models can carry…",
 * "06 This section contains…", "12 ++ ONLY IN DEATH…". Not "10 models in a unit…".
 */
const CHAPTER_TAB = /^(\d{2})\s+(?:[A-Z]{2,}\b|\+\+|This section)/;
/** Text that opens with its own section number ("15.11 1CP CORE STRATAGEM"): the PDF set its heading apart from it. */
const OWN_NUMBER = /^(\d{2}\.\d{2})\s/;

/** Words that say what kind of box it is, or that every rule uses, rather than what it is about. */
const GENERIC = new Set([
  "advanced", "example", "examples", "making", "fully", "wholly", "unit", "units", "model", "models", "rule", "rules",
  "other", "your", "with", "from", "that", "this", "when", "each", "into", "their", "they", "them", "then", "than",
]);

/** Word stems, so "Placing" matches "Placed" and "Visibility" matches "Visible": "visib", "plac", "monst", "shoot". */
export function stems(s: string): Set<string> {
  const out = new Set<string>();
  for (const word of s.toLowerCase().split(/[^a-z]+/)) {
    if (word.length < 4 || GENERIC.has(word)) continue;
    const stem = word.replace(/s$/, "").replace(/(?:ility|ing|ed|e)$/, "").slice(0, 5);
    if (stem.length >= 3) out.add(stem);
  }
  return out;
}

const share = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;

/** "doc:ver:62:3" → ["doc:ver:", 62, 3]. */
function slot(id: string): [string, number, number] | null {
  const m = /^(.+:)(\d+):(\d+)$/.exec(id);
  return m ? [m[1]!, Number(m[2]), Number(m[3])] : null;
}

export interface SectionMatch {
  /** How the chunk is cited: "17.03 Shooting at Engaged Monsters and Vehicles: Engaged Monsters/Vehicles – Shooting". */
  heading: string;
  /** The section's own rule, when it is another chunk. */
  rule: ChunkRow | null;
}

/**
 * The numbered section an unnumbered Core Rules chunk belongs to, from the numbered headings before it on its own page
 * and on the page before (a diagram faces the rule it shows), back to the start of the Rules Appendix or an FAQ.
 *
 * A guess has to be safe, since it goes into a citation: the section's heading must share at least two thirds of the
 * chunk's heading words ("Terrain Placed on a Mat" → 13.01 Placing Terrain), and no other section may match as well
 * ("Overrun Fight Normal Fight" fits 12.05 and 12.06 alike, so it gets neither). A box whose heading says only what
 * kind of box it is ("Advanced") must name every word of the section's heading in its opening text. Null when nothing
 * fits that well, and for chunks that are no section's: "See also" lists, phase strips, chapter openings, the appendix.
 */
export function sectionFor(c: ChunkRow, nearby: ChunkRow[]): SectionMatch | null {
  const own = cleanHeading(c.heading);
  if (sectionNumber(own) || OWN_PART.test(own ?? "") || NOT_A_SECTION.test(own ?? "") || CHAPTER_TAB.test(c.text)) return null;
  const at = slot(c.id);
  if (!at) return null;

  const ownNumber = OWN_NUMBER.exec(c.text)?.[1];
  // With no heading of its own there is no title to give it, and a bare number is no citation.
  if (ownNumber) return own ? { heading: `${ownNumber} ${own}`, rule: null } : null;

  const before = nearby
    .map((p) => ({ p, s: slot(p.id) }))
    .filter((x): x is { p: ChunkRow; s: [string, number, number] } =>
      !!x.s && x.s[0] === at[0] && (x.s[1] === at[1] - 1 || (x.s[1] === at[1] && x.s[2] < at[2])))
    .sort((a, b) => b.s[1] - a.s[1] || b.s[2] - a.s[2]);
  // The chapters already open on the chunk's own page before it, from numbered headings and chapter tabs: a box after
  // chapter 18's tab is not about chapter 17 on the facing page.
  const chapters = new Set(
    nearby
      .filter((p) => {
        const s = slot(p.id);
        return !!s && s[0] === at[0] && s[1] === at[1] && s[2] < at[2];
      })
      .flatMap((p) => [sectionNumber(cleanHeading(p.heading))?.slice(0, 2), CHAPTER_TAB.exec(p.text)?.[1]])
      .filter((x): x is string => !!x),
  );
  const candidates: { chunk: ChunkRow; heading: string; number: string; words: Set<string> }[] = [];
  for (const { p } of before) {
    const h = cleanHeading(p.heading);
    if (OWN_PART.test(h ?? "")) break;
    const number = sectionNumber(h);
    if (number && classifyChunk(p) === "core-rules" && (!chapters.size || chapters.has(number.slice(0, 2)))) {
      candidates.push({ chunk: p, heading: h!, number, words: stems(h!.slice(number.length)) });
    }
  }
  if (!candidates.length) return null;

  const ownWords = stems(own ?? "");
  const opening = stems(c.text.slice(0, 200));
  // How well each section fits: share of the chunk's heading it covers, then share of its own heading that is covered.
  const fits = candidates
    .map((x) => {
      if (!x.words.size) return { x, fit: 0, tie: 0 };
      if (ownWords.size) {
        const n = share(ownWords, x.words);
        // One word in common is enough only when it is the whole of both headings ("Disembarking", "18.03 Disembarking").
        if (n < 2 && !(ownWords.size === 1 && x.words.size === 1)) return { x, fit: 0, tie: 0 };
        return { x, fit: n / ownWords.size, tie: n / x.words.size };
      }
      return { x, fit: x.words.size >= 2 && share(x.words, opening) === x.words.size ? 1 : 0, tie: 1 };
    })
    .filter((f) => f.fit >= 2 / 3)
    .sort((a, b) => b.fit - a.fit || b.tie - a.tie);
  const best = fits[0];
  if (!best) return null;
  const rival = fits.find((f) => f.x.number !== best.x.number);
  if (rival && rival.fit === best.fit && rival.tie === best.tie) return null;

  // A box can carry the section's own name, or none: "18.03 Disembarking, continued", not "…: Disembarking", and never
  // the very label of the rule added beside it.
  const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  const sameName = own === null || letters(own) === letters(best.x.heading.slice(best.x.number.length));
  const heading = sameName ? `${best.x.heading}, continued` : `${best.x.heading}: ${own}`;
  return { heading: shortenLabel(heading, MAX_LABEL), rule: best.x.chunk };
}

/**
 * Labels each unnumbered Core Rules chunk with the section it belongs to (see sectionFor), and adds that section's rule
 * just before it (up to MAX_SECTION_RULES in all), so the answer can cite the rule itself. The rule often sits at the
 * foot of the page before, where the short-neighbour search doesn't look. `hits` are the search's own results among
 * `found` (the rest are short neighbours): an added rule never moves ahead of one. Extra context only: a failed lookup
 * leaves the chunks as they were.
 */
export async function withSectionRules(
  found: ChunkRow[],
  store: Store,
  hits: Set<string> = new Set(found.map((c) => c.id)),
  /** Receives the rules added, so the caller can look for updates and FAQs about them too. */
  addedRules: ChunkRow[] = [],
): Promise<ChunkRow[]> {
  // The online Core Rules' headings all say which section they are in, and their "pages" are chapters.
  const unnumbered = new Set(found.filter((c) => c.doc_id !== ONLINE_CORE_RULES_DOC && classifyChunk(c) === "core-rules" && !sectionNumber(cleanHeading(c.heading))));
  const prefixes = [...unnumbered].flatMap((c) => {
    const s = slot(c.id);
    return s ? [`${s[0]}${s[1]}:`, `${s[0]}${s[1] - 1}:`] : [];
  });
  if (!prefixes.length) return found;
  let nearby: ChunkRow[];
  try {
    nearby = await store.chunksOnPages([...new Set(prefixes)]);
  } catch (err) {
    console.error("section lookup failed", err);
    return found;
  }
  const have = new Set(found.map((c) => c.id));
  let added = 0;
  const out: ChunkRow[] = [];
  for (const c of found) {
    const match = unnumbered.has(c) ? sectionFor(c, nearby) : null;
    if (!match) {
      out.push(c);
      continue;
    }
    if (match.rule && !have.has(match.rule.id) && added < MAX_SECTION_RULES) {
      have.add(match.rule.id);
      added++;
      // Before any short lead-in placed right before this chunk (withShortNeighbours), so the lead-in stays beside it.
      let at = out.length;
      while (at > 0 && !hits.has(out[at - 1]!.id) && isJustBefore(out[at - 1]!.id, at === out.length ? c.id : out[at]!.id)) at--;
      out.splice(at, 0, match.rule);
      addedRules.push(match.rule);
    }
    out.push({ ...c, heading: match.heading });
  }
  return out;
}

/** Whether chunk a comes right before chunk b on the same page. */
function isJustBefore(a: string, b: string): boolean {
  const x = slot(a);
  const y = slot(b);
  return !!x && !!y && x[0] === y[0] && x[1] === y[1] && x[2] === y[2] - 1;
}
