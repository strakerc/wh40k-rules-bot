// The steps of a battle in order ("9 Redeploy Units, 10 Determine First Turn"), looked up for questions about what
// happens before the first turn, so an answer can say what players know at each step.
//
// Each step is its own chunk, and most are one line ("Roll off: the winner takes the first turn."), which embeds too
// weakly to be found. A question about redeploying found the Redeploy Units step but not the one after it, so the bot
// couldn't say whether the first turn was decided yet (December 2026). The order is read from:
// 1. Games Workshop's Event Companion, whose steps are numbered headings. Official.
// 2. The Chapter Approved mission deck, as Wahapedia transcribes it, for games that aren't events.
// Nothing is written down here: a new companion or deck changes the answers once it is indexed.

import { cleanHeading } from "../../shared/heading";
import type { ChunkRow } from "./store";

export interface BattleSequence {
  /** What the list is from and which games it is for, as Claude is told. */
  from: string;
  /** Games Workshop's own document, rather than Wahapedia's transcription of the mission deck. */
  official: boolean;
  /** From the companion of a kind of event the question names. */
  event?: boolean;
  /** The steps by name, in order, up to the start of the battle, each with its first chunk. None when they couldn't be read. */
  steps: { name: string; row: ChunkRow }[];
}

const FIRST_TURN = /^determine first turn$/i;
/** The steps between choosing sides and the first battle round: a question that finds one is about this order. */
const SETUP_STEPS = ["declare battle formations", "deploy armies", "redeploy units", "determine first turn", "resolve pre-battle rules"];
/** Steps every battle has from choosing sides on: a list without one was misread. */
const WHOLE_ORDER = ["determine attacker and defender", "select secondary missions", ...SETUP_STEPS, "begin the battle"];
const isSetupStep = (name: string) => SETUP_STEPS.includes(name.toLowerCase());

/** "Warhammer Doubles - Event Companion" gives "Doubles": it is for that kind of event only. null for any other title. */
const eventOf = (title: string) => /^(?:warhammer\s+)?(.+?)\s+[-–]\s*event companion/i.exec(title)?.[1] ?? null;
const isMainCompanion = (title: string) => /\bevent companion\b/i.test(title) && !eventOf(title);
const isDeck = (c: Pick<ChunkRow, "doc_id">) => c.doc_id.startsWith("wp::mission::");

/** A step's name, and its number where the heading has one. null for any other chunk. */
function stepOf(c: Pick<ChunkRow, "category" | "doc_id" | "heading">): { n: number | null; name: string } | null {
  const heading = cleanHeading(c.heading) ?? "";
  if (c.category === "event-companions") {
    const m = /^(\d{1,2})\s+(\p{L}.*)$/u.exec(heading);
    return m && { n: Number(m[1]), name: m[2]! };
  }
  const m = isDeck(c) ? /^Chapter Approved Battles:\s*(?!\s|FAQs?\b|Designer['’]s Note)(.+)$/i.exec(heading) : null;
  return m && { n: null, name: m[1]! };
}

/** Chunk ids end in ":<page>:<n>", so this is reading order within a document. */
function readingOrder(a: ChunkRow, b: ChunkRow): number {
  const n = (c: ChunkRow) => Number(c.id.slice(c.id.lastIndexOf(":") + 1));
  return a.page - b.page || n(a) - n(b);
}

/**
 * One document's steps. Numbered ones are read as the run counting up from a 1, so another numbered heading elsewhere
 * isn't a step, and a step that is missing ends the run. Empty unless it has every step from choosing sides to the start
 * of the battle: a list without one would pass for the whole order.
 */
function readSteps(rows: ChunkRow[]): BattleSequence["steps"] {
  const all = [...rows].sort(readingOrder).flatMap((row) => { const step = stepOf(row); return step ? [{ ...step, row }] : []; });
  // Each 1 may start the run ("1 Day Events" may come before "1 Muster Armies"); without numbers there is one, from the top.
  const starts = all.flatMap((s, i) => (s.n === 1 || (s.n === null && i === 0) ? [i] : []));
  for (const start of starts) {
    const steps: BattleSequence["steps"] = [];
    for (const { n, name, row } of all.slice(start)) {
      if (steps.some((s) => s.name === name)) continue; // a long step carries on in its next chunk
      if (n === null || n === steps.length + 1) steps.push({ name, row });
      // What comes after isn't about who goes first, and could be another heading.
      if (WHOLE_ORDER.every((w) => steps.some((s) => s.name.toLowerCase() === w))) return steps;
    }
  }
  return [];
}

/**
 * The order of a battle's steps in each source (from Store.battleStepRows), official first: the main Event Companion,
 * the companion of each other kind of event the question names ("Doubles"), and the mission deck. Of two versions the
 * newest counts, even when its steps can't be read: an older order must not pass for the current one. That source then
 * has no steps, so the answer can say so. Nothing at all when no source has any.
 */
export function readBattleSequences(rows: ChunkRow[], question = ""): BattleSequence[] {
  const newest = (of: (c: ChunkRow) => boolean, from: string, official: boolean): BattleSequence[] => {
    const all = rows.filter(of).sort((a, b) => (b.last_updated ?? "").localeCompare(a.last_updated ?? ""));
    return all.length ? [{ from, official, steps: readSteps(all.filter((c) => c.doc_id === all[0]!.doc_id)) }] : [];
  };
  const companion = (is: (title: string) => boolean) => (c: ChunkRow) => c.category === "event-companions" && is(c.title);
  const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  // "At Doubles" and "a double event" name Doubles; "my team" doesn't name Teams.
  const names = (event: string) =>
    new RegExp(`\\b(?:${words(event)}|${words(event).replace(/s$/, "")} (?:events?|games?|tournaments?|battles?))\\b`).test(words(question));
  const events = [...new Set(rows.flatMap((c) => (c.category === "event-companions" ? eventOf(c.title) ?? [] : [])))]
    .filter((e) => names(e));
  const read = [
    ...newest(companion(isMainCompanion), "Warhammer Events (Games Workshop's Event Companion)", true),
    ...events.flatMap((e) => newest(companion((t) => eventOf(t) === e), `Warhammer ${e} events (Games Workshop's ${e} Event Companion)`, true).map((s) => ({ ...s, event: true }))),
    ...newest(isDeck, "Chapter Approved games (the mission deck, via Wahapedia)", false),
  ];
  return read.some((s) => s.steps.length) ? read : [];
}

/**
 * The chunks to give with the lists: how each source says the first turn is decided, and what happens in the other setup
 * steps, such as who sets up a unit first. Those come from the event's companion when the question names one, else
 * from the last source (the mission deck, when it can be read).
 */
export function stepChunks(sequences: BattleSequence[]): ChunkRow[] {
  const read = sequences.filter((s) => s.steps.length);
  const events = read.filter((s) => s.event);
  const whole = events.length ? events : read.slice(-1);
  return sequences.flatMap((s) => s.steps.filter((x) => (whole.includes(s) ? isSetupStep(x.name) : FIRST_TURN.test(x.name))).map((x) => x.row));
}

/** The chunk of a sequence that says how the first turn is decided; none when its steps couldn't be read. */
export const firstTurnStep = (s: BattleSequence): ChunkRow | undefined => s.steps.find((x) => FIRST_TURN.test(x.name))?.row;

/** One line per source: its steps in order, with what `cite` gives after the source's name. */
export function battleSequenceLines(sequences: BattleSequence[], cite: (s: BattleSequence) => string = () => ""): string[] {
  return sequences.map((s) => s.steps.length
    ? `${s.from}${cite(s)}: ${s.steps.map((x, i) => `${i + 1}. ${x.name}`).join("; ")}`
    : `${s.from}: the order couldn't be read`);
}

/** Loose on purpose: the list is short, goes after the sources the search found, and Claude is told to ignore it when it doesn't fit. */
const ORDER_QUESTION = new RegExp([
  String.raw`\b(?:first|1st|second|2nd)[\s-]+(?:turn|go)\b`,
  String.raw`\bturn[\s-]+(?:order|1|one)\b`,
  String.raw`\bT1\b`,
  String.raw`\b(?:go(?:es|ing)?|went|play(?:s|ing)?|start(?:s|ing)?|turn\s+is)\s+(?:first|1st|second|2nd)\b`,
  String.raw`\bwho(?:['’]s|\s+is)?\s+(?:first|start(?:s|ing)?|begins?)\b`,
  String.raw`\b(?:who|am\s+I|do\s+(?:I|we))\b.{0,40}\b(?:first|goes)\b`,
  String.raw`\bset(?:s|ting)?\s+up\s+(?:first|(?:my|our|the|an?)\s+army|armies)\b`,
  String.raw`\broll(?:s|ed|ing)?[\s-]?offs?\b`,
  String.raw`\b(?:re-?)?deploy(?:s|ed|ing|ments?)?\b(?!\s+(?:zones?|maps?|cards?))`,
  String.raw`\bpre-?\s?(?:battle|game)\b`,
  String.raw`\bbefore\s+the\s+(?:battle|game)\b`,
  // Also units' names, so only with a word about when.
  String.raw`\b(?:when|before|after)\b.{0,60}\b(?:scout(?:s|ing)?|infiltrat\w*)\b`,
  String.raw`\b(?:scout(?:s|ing)?|infiltrat\w*)\b.{0,60}\b(?:before|after|happens?)\b`,
  String.raw`\bbattle\s+formations?\b`,
  String.raw`\b(?:when|before|after)\b.{0,60}\b(?:attacker|secondar(?:y|ies))\b|\b(?:attacker|secondar(?:y|ies))\b.{0,60}\b(?:before|after)\b`,
  String.raw`\b(?:declar|choos|pick|select|start)\w*\b.{0,40}\breserves?\b|\breserves?\b.{0,40}\bdeclar\w*`,
].join("|"), "i");

/** Whether a question is about the steps before the first turn: it says so, or it found one of them. */
export function asksBattleOrder(question: string, found: Pick<ChunkRow, "category" | "doc_id" | "heading">[]): boolean {
  return ORDER_QUESTION.test(question) || found.some((c) => isSetupStep(stepOf(c)?.name ?? ""));
}

/** What is wrong with the live steps, for the eval after each indexing run: a source that can't be read, or two that disagree. */
export function checkBattleSteps(rows: ChunkRow[]): string[] {
  const read = readBattleSequences(rows).filter((s) => s.steps.length);
  const fails: string[] = [];
  if (!read.some((s) => s.official)) fails.push("The Event Companion's battle steps can't be read");
  if (!read.some((s) => !s.official)) fails.push("The mission deck's battle steps can't be read");
  // The deck's steps have no numbers to show one is missing or isn't a step, so all of them from here on are compared.
  const orders = read.map((s) => {
    const names = s.steps.map((x) => x.name.toLowerCase());
    return names.slice(names.indexOf("determine attacker and defender")).join(" > ");
  });
  // The ones before are named differently ("a Layout", "Deployment"), so only counted.
  if (new Set(orders).size > 1 || new Set(read.map((s) => s.steps.length)).size > 1) fails.push("The sources give different steps before the battle begins");
  return fails;
}
