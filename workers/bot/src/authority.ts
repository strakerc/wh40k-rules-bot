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
 */
export type SourceKind =
  | "core-rules"
  | "faction-rules"
  | "rules-update"
  | "faq"
  | "event-rules"
  | "legends"
  | "unofficial-summary"
  | "other";

/** Kinds that amend other rules: they win over the text they change. */
export const AMENDMENT_KINDS: ReadonlySet<SourceKind> = new Set(["rules-update", "faq"]);

/** Document categories that are community summaries rather than official Games Workshop downloads. */
export const UNOFFICIAL_CATEGORIES = new Set(["rapid-ingress"]);

// Every pattern here has a LIKE twin in store.ts (AMENDMENT_PREFILTER_SQL), which must stay a superset of them.
const AMENDMENT_TITLE = /rules? updates?|dataslate|errata|\bfaqs?\b|commentary|product updates/i;
const AMENDMENT_HEADING = /updates?|\bfaqs?\b|errata|dataslate|commentary/i;
const CHANGE_TEXT = /\bChange to(?: read)?:|\bChange the following\b|\b(?:Add|Delete) ['‘]/;
const FAQ_TEXT = /(?:^|\s)Q:\s/;
const LEGENDS_HEADING = /^W\s*A\s*R\s*H\s*A\s*M\s*M\s*E\s*R\s+L\s*E\s*G\s*E\s*N\s*D\s*S\b/i;

type Classifiable = Pick<ChunkRow, "category" | "title" | "heading" | "text"> & { on_update_page?: number | null };

export function classifyChunk(c: Classifiable): SourceKind {
  if (UNOFFICIAL_CATEGORIES.has(c.category)) return "unofficial-summary";
  if (c.category === "event-companions") return "event-rules";
  const heading = c.heading ?? "";
  if (c.category === "legends" || LEGENDS_HEADING.test(heading)) return "legends";
  const amends =
    AMENDMENT_TITLE.test(c.title) || AMENDMENT_HEADING.test(heading) || CHANGE_TEXT.test(c.text) || !!c.on_update_page;
  if (amends || FAQ_TEXT.test(c.text)) return FAQ_TEXT.test(c.text) || /\bfaqs?\b/i.test(heading) ? "faq" : "rules-update";
  if (/^core rules\b/i.test(c.title)) return "core-rules";
  if (c.category === "faction-packs" || c.category === "core-rules-and-key-downloads") return "faction-rules";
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
    const clean = t.replace(/\s+/g, " ").trim();
    const key = clean.toLowerCase();
    if (clean.length < 4 || clean.length > 60 || GENERIC_HEADINGS.has(key)) return;
    if (!terms.some((x) => x.toLowerCase() === key)) terms.push(clean);
  };
  for (const raw of headings) {
    if (!raw) continue;
    // PDF extraction leaves control characters and replacement marks where spaces and bullets were.
    let h = raw.replace(/[\u0000-\u001f\u007f\ufffd]+/g, " ").replace(LEGENDS_HEADING, " ");
    for (const m of h.matchAll(/\b\d{2}\.\d{2}\b/g)) add(m[0]);
    h = h.replace(/\b\d{2}\.\d{2}\b/g, " ").replace(/\b\d+\s*CP\b/gi, " ").replace(/\bUPGRADE\b/gi, " ");
    for (const part of h.split(HEADING_SEPARATORS)) add(part.replace(/^[\d\s.:–-]+|[\s.:–-]+$/g, ""));
    if (terms.length >= MAX_TERMS) break;
  }
  return terms.slice(0, MAX_TERMS);
}

/**
 * A LIKE pattern that finds the term in any case, whatever apostrophe or hyphen the PDF used
 * ("Mortarion's" matches "MORTARION’S", "Bloat-drone" matches "BLOAT‑DRONE"). Use with ESCAPE '\'.
 */
export function likePattern(term: string): string {
  const escaped = term.replace(/[\\%_]/g, "\\$&").replace(/['‘’ʼ\-‐‑–—]/g, "_");
  return `%${escaped}%`;
}

/** How many of the terms the chunk mentions, matched the same loose way as likePattern. */
export function termMatches(c: Pick<ChunkRow, "heading" | "text">, terms: string[]): number {
  const norm = (s: string) => s.toLowerCase().replace(/['‘’ʼ\-‐‑–—]/g, "_");
  const hay = norm(`${c.heading ?? ""}\n${c.text}`);
  return terms.filter((t) => hay.includes(norm(t))).length;
}
