// Which kind of rules text a chunk is, so answers can apply FAQs, errata and rules updates on top of the rules they change.

import type { ChunkRow } from "./store";

/**
 * - core-rules: the Core Rules themselves.
 * - faction-rules: detachments, datasheets and army rules (faction packs, codex-style text).
 * - rules-update: errata, rules updates and balance dataslates. They change the text of other rules.
 * - faq: questions and answers that rule on how other rules work.
 * - event-rules: event companions. They only apply at that kind of event (e.g. Doubles).
 * - legends: Warhammer Legends datasheets, not for matched play.
 * - unofficial-summary: community summaries (Rapid Ingress), never Games Workshop text.
 * - community-reference: community transcriptions of the rules (Wahapedia). Official text wins over them.
 * - change-log: what a new version of an official document changed (changes.ts); never a chunk.
 * - update-log: an entry of GW's official rules update log (changes.ts); never a chunk.
 * - update-article: a Warhammer Community article about an update (changes.ts); never a chunk.
 */
export type SourceKind =
  | "core-rules"
  | "faction-rules"
  | "rules-update"
  | "faq"
  | "event-rules"
  | "legends"
  | "unofficial-summary"
  | "community-reference"
  | "change-log"
  | "update-log"
  | "update-article"
  | "other";

/** Kinds that amend other rules: they win over the text they change. */
export const AMENDMENT_KINDS: ReadonlySet<SourceKind> = new Set(["rules-update", "faq"]);

/** Document categories that are community summaries rather than official Games Workshop downloads. */
export const UNOFFICIAL_CATEGORIES = new Set(["rapid-ingress"]);
/** Community transcriptions of the rules: never official, and never treated as an update to official text. */
export const COMMUNITY_REFERENCE_CATEGORIES = new Set(["wahapedia"]);

// Every pattern here has a LIKE twin in store.ts (AMENDMENT_PREFILTER_SQL), which must stay a superset of them.
const AMENDMENT_TITLE = /rules? updates?|dataslate|errata|\bfaqs?\b|commentary|product updates/i;
const AMENDMENT_HEADING = /updates?|\bfaqs?\b|errata|dataslate|commentary/i;
const CHANGE_TEXT = /\bChange to(?: read)?:|\bChange the following\b|\b(?:Add|Delete) ['‘]/;
const FAQ_TEXT = /(?:^|\s)Q:\s/;
const LEGENDS_HEADING = /^W\s*A\s*R\s*H\s*A\s*M\s*M\s*E\s*R\s+L\s*E\s*G\s*E\s*N\s*D\s*S\b/i;

type Classifiable = Pick<ChunkRow, "category" | "title" | "heading" | "text"> & { on_update_page?: number | null };

export function classifyChunk(c: Classifiable): SourceKind {
  if (UNOFFICIAL_CATEGORIES.has(c.category)) return "unofficial-summary";
  if (COMMUNITY_REFERENCE_CATEGORIES.has(c.category)) return "community-reference";
  if (c.category === "event-companions") return "event-rules";
  const heading = c.heading ?? "";
  if (c.category === "legends" || LEGENDS_HEADING.test(heading)) return "legends";
  const amends =
    AMENDMENT_TITLE.test(c.title) || AMENDMENT_HEADING.test(heading) || CHANGE_TEXT.test(c.text) || !!c.on_update_page;
  if (amends || FAQ_TEXT.test(c.text)) return FAQ_TEXT.test(c.text) || /\bfaqs?\b/i.test(heading) ? "faq" : "rules-update";
  if (/^core rules\b/i.test(c.title)) return "core-rules";
  // Other key downloads (mission packs, points, Crusade) are official but not faction rules.
  if (c.category === "faction-packs") return "faction-rules";
  return "other";
}

/** Generic headings that name a part of a page, not a rule: searching updates for them finds noise. */
const GENERIC_HEADINGS = new Set(
  [
    "abilities", "contents", "datasheets", "detachment rules", "enhancements", "faqs", "faq", "introduction", "keywords",
    "melee weapons", "ranged weapons", "stratagems", "unit composition", "wargear options", "what's new?", "what’s new?",
    "what's new", "what’s new", "army rules", "rules updates", "updates", "core abilities", "faction keywords",
  ].map((s) => s.toLowerCase()),
);

/** Words that join several section titles into one detected heading, e.g. "CONTAGION ENGINES DETACHMENT RULES WARPED…". */
const HEADING_SEPARATORS = /\b(?:DETACHMENT RULES|ENHANCEMENTS|STRATAGEMS?|RANGED WEAPONS|MELEE WEAPONS|ABILITIES|KEYWORDS)\b/i;

const MAX_TERMS = 10;

/**
 * Rule names and section numbers to look for in rules updates and FAQs: the headings of the rules text that was found
 * ("FRESH VECTORS 1CP" gives "FRESH VECTORS", "NORMAL FIGHT 12.05" gives "NORMAL FIGHT" and "12.05").
 */
export function ruleTerms(headings: (string | null)[]): string[] {
  const terms: string[] = [];
  const add = (t: string) => {
    // "[Ignores Cover]" is also written without its brackets. A one-word ability keeps them: "assault" is an everyday word.
    const clean = t.replace(/\s+/g, " ").trim().replace(/^\[([^[\]]+\s[^[\]]+)\]$/, "$1");
    const key = clean.toLowerCase();
    if (clean.length < 4 || clean.length > 60 || GENERIC_HEADINGS.has(key)) return;
    if (!terms.some((x) => x.toLowerCase() === key)) terms.push(clean);
  };
  for (const raw of headings) {
    if (!raw) continue;
    // PDF extraction leaves control characters and replacement marks where spaces and bullets were.
    let h = raw.replace(/[\u0000-\u001f\u007f\ufffd]+/g, " ").replace(LEGENDS_HEADING, " ");
    // The online Core Rules put a section's FAQs and errata under its own name.
    h = h.replace(/: (?:FAQs|Errata)\s*$/i, "");
    for (const m of h.matchAll(/\b\d{2}\.\d{2}\b/g)) add(m[0]);
    h = h.replace(/\b\d{2}\.\d{2}\b/g, " ").replace(/\b\d+\s*CP\b/gi, " ").replace(/\bUPGRADE\b/gi, " ");
    for (const part of h.split(HEADING_SEPARATORS)) add(part.replace(/^[\d\s.:–-]+|[\s.:–-]+$/g, ""));
    if (terms.length >= MAX_TERMS) break;
  }
  return terms.slice(0, MAX_TERMS);
}

const DASHES = /['‘’ʼ\-‐‑–—]/g;
const fold = (s: string) => s.toLowerCase().replace(DASHES, "'");

/**
 * How many of the terms the chunk mentions as whole words, ignoring case and which apostrophe or hyphen the PDF used
 * ("12.05" doesn't match "112.05", "CHARGE" doesn't match "CHARGED").
 */
export function termMatches(c: Pick<ChunkRow, "heading" | "text">, terms: string[]): number {
  const hay = fold(`${c.heading ?? ""}\n${c.text}`);
  return terms.filter((t) => {
    const needle = fold(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return new RegExp(`(?<![\\p{L}\\p{N}])${needle}(?![\\p{L}\\p{N}])`, "u").test(hay);
  }).length;
}
