// Cleans rule headings for citations: "Core Rules, p. 58, 16.01 Starting an Action".
// Used when chunks are indexed and again when the bot shows them, so chunks indexed before this cleanup display
// the same way. Every function here is idempotent: cleaning a clean heading changes nothing.
//
// What the Core Rules PDF gives pdf.js, and what we make of it:
// - Section headings use U+0008 (backspace) where the spaces are: "STARTING\bAN\bACTION".
// - A glyph pdf.js can't map comes through as U+FFFD. In the live rules PDFs it is a full stop ("1\ufffd" is step
//   "1.", "this unit\ufffd"), a bullet at the start of a line, or a long run of leader dots in a contents page.
//   Anywhere else (inside a word) we can't tell what it was, so it is left alone.
// - The section number follows the title: "ARMIES\b01.01". Citations put it first: "01.01 Armies".
// - The chapter title above a section is joined onto it: "ACTIONS PERFORMING\bACTIONS\b16.01". The chapter title
//   has real spaces and the section title doesn't, which is how the two are told apart.

const BACKSPACE = "\u0008";
const UNMAPPED = "\ufffd";
const ANY_SECTION = /(?<![\d.])\d{2}\.\d{2}(?![\d.])/;
/** A section number where the Core Rules put it: at the end, or before a stratagem's cost ("15.02 1CP"). */
const TRAILING_SECTION = /(?<![\d.])(\d{2}\.\d{2})((?: \d+ ?CP)?)$/i;
const LEADING_SECTION = /^(\d{2}\.\d{2}) /;
const MAX_LENGTH = 120;

/** Words kept lower case inside a title, as GW sets them ("Moving a Model in a Straight Line"). */
const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "nor", "of", "on", "or", "the", "to", "vs", "with"]);
/** Abbreviations, kept as they are written. */
const ACRONYMS = new Map(["AP", "BS", "CP", "FAQ", "GT", "GW", "HQ", "MFM", "OC", "UK", "VP", "WS"].map((a) => [a, a]));
ACRONYMS.set("FAQS", "FAQs");
/** Hyphenated words GW writes with a lower-case second part; any other keeps a capital on each part (Anti-Infantry). */
const LOWER_AFTER_HYPHEN = new Set(["battle-shock", "close-quarters", "fall-back", "pile-in", "re-roll", "re-rolls", "set-up"]);

/** Fixes PDF text from the glyphs above: leader dots, bullets, full stops, control characters and spacing. */
export function cleanPdfText(s: string): string {
  return s
    .replace(/\ufffd{3,}/g, " ")
    .replace(/^(\s*)\ufffd+/, "$1▪")
    // A full stop where one is clearly meant: at the end, after a step number, or before a new sentence.
    .replace(/(?<=\S)\ufffd(?=\s*$|\u0008|\s+[A-Z\u0008])/g, ".")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function capitalise(word: string): string {
  return word.replace(/[a-z]/, (c) => c.toUpperCase());
}

function titleWord(word: string, first: boolean): string {
  const bare = word.replace(/[^A-Za-z]/g, "");
  const acronym = ACRONYMS.get(bare);
  if (acronym) return word.replace(bare, acronym);
  if (/\d/.test(word) || /^[IVX]{2,}$/.test(bare)) return word;
  const lower = word.toLowerCase();
  if (!first && SMALL_WORDS.has(lower)) return lower;
  // "MONSTERS/VEHICLES" -> "Monsters/Vehicles"; "RE-ROLL" -> "Re-roll"; "ANTI-INFANTRY" -> "Anti-Infantry".
  return lower
    .split("/")
    .map((part) => (LOWER_AFTER_HYPHEN.has(part.replace(/[^a-z-]/g, "")) ? capitalise(part) : part.split("-").map(capitalise).join("-")))
    .join("/");
}

/** "STARTING AN ACTION" -> "Starting an Action". Headings that already use lower case are left alone. */
export function titleCase(s: string): string {
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters.length < 3 || letters.replace(/[^A-Z]/g, "").length / letters.length < 0.8) return s;
  // Letter-spaced display type ("W A R H A M M E R  L E G E N D S") isn't words to case.
  if (/(?:^|\s)[A-Z](?:\s[A-Z]){2,}(?:\s|$)/.test(s)) return s;
  let first = true;
  return s
    .split(" ")
    .map((w) => {
      const out = titleWord(w, first);
      first = /[:–—-]$/.test(w);
      return out;
    })
    .join(" ");
}

/** Drops a chapter title joined onto a numbered section: "ACTIONS PERFORMING\bACTIONS\b16.01". */
function dropChapterTitle(raw: string): string {
  if (!raw.includes(BACKSPACE) || !ANY_SECTION.test(raw)) return raw;
  const words = raw.split(" ");
  const start = words.findIndex((w) => w.includes(BACKSPACE) || w.includes(UNMAPPED));
  if (start <= 0) return raw;
  const rest = words.slice(start).join(" ");
  return ANY_SECTION.test(rest) ? rest : raw;
}

/** Splits off the section number: "01.01 Armies" and "ARMIES 01.01" both give ["01.01", "ARMIES"]. */
function splitSection(s: string): [string, string] {
  const lead = LEADING_SECTION.exec(s);
  if (lead) return [lead[1]!, s.slice(lead[0].length)];
  const tail = TRAILING_SECTION.exec(s);
  if (!tail) return ["", s];
  // The step number of a sequence ("2. Charge") repeats what the section number says.
  const title = (s.slice(0, tail.index).trim() + tail[2]!).replace(/^\d{1,2}\.\s+/, "");
  return [tail[1]!, title];
}

/**
 * A heading as citations show it: "16.01 Performing Actions", "02.06 Unit Composition and Other Rules",
 * "Lone Operative". Null for a heading with no words left.
 */
export function cleanHeading(raw: string | null): string | null {
  if (!raw) return null;
  const [number, title] = splitSection(cleanPdfText(dropChapterTitle(raw)));
  let s = titleCase(title);
  const see = /^see also\b:?\s*/i.exec(s);
  if (see) s = s.length > see[0].length ? `See also: ${s.slice(see[0].length)}` : "See also";
  const out = [number, s].filter(Boolean).join(" ");
  if (!/[A-Za-z]/.test(out)) return null;
  return out.length > MAX_LENGTH ? out.slice(0, MAX_LENGTH - 1) + "…" : out;
}

/** The section number a clean heading starts with: "16.01" for "16.01 Performing Actions". */
export function sectionNumber(heading: string | null): string | null {
  return heading ? (LEADING_SECTION.exec(heading)?.[1] ?? null) : null;
}

/**
 * Whether a raw heading is set in the Core Rules' section style (backspaces for spaces). An unnumbered heading in
 * that style is a subsection ("STARTING\bAN\bACTION" under 16.01), so it takes the number of the section it is in.
 * A heading in any other style (a chapter title, an example's name) ends the section, and so do these, which are
 * set in the same style but aren't part of the section:
 * - "See also" boxes. The section titles listed under one ("MEASURING\bDISTANCES" next to 01.07 is 01.04) then get
 *   no number either, because the heading in force (the box) has none to pass on (see chunkPages);
 * - a phase's overview strip ("1. Start of Charge Phase 2. Charge 3. End of Charge Phase");
 * - updates and FAQs headings, which start their own part of a page (store.ts looks for them at the start).
 */
export function isSubsection(raw: string, clean: string): boolean {
  return raw.includes(BACKSPACE) && !/^(?:see also|updates?|faqs?|errata)\b|^\d{1,2}\. /i.test(clean);
}
