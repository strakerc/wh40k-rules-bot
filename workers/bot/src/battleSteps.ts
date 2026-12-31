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
  /** Games Workshop's Event Companion, rather than Wahapedia's transcription of the mission deck. */
  official: boolean;
  /** The steps by name, in order, each with its first chunk. */
  steps: { name: string; row: ChunkRow }[];
}

const FIRST_TURN = /^determine first turn$/i;
/** The steps between choosing sides and the first battle round: a question that finds one is about this order. */
const SETUP_STEP = /^(?:declare battle formations|deploy armies|redeploy units|determine first turn|resolve pre-battle rules)$/i;

/** "Warhammer Doubles - Event Companion" and its like are for their own kind of game. */
const isMainCompanion = (c: ChunkRow) => c.category === "event-companions" && !/\s[-–]\s*event companion/i.test(c.title);

/** A step's name, and its number where the heading has one. null for any other chunk. */
function stepOf(c: Pick<ChunkRow, "category" | "doc_id" | "heading">): { n: number | null; name: string } | null {
  const heading = cleanHeading(c.heading) ?? "";
  if (c.category === "event-companions") {
    const m = /^(\d{1,2})\s+(\p{L}.*)$/u.exec(heading);
    return m && { n: Number(m[1]), name: m[2]! };
  }
  const m = c.doc_id.startsWith("wp::mission::") ? /^Chapter Approved Battles:\s*(.+)$/i.exec(heading) : null;
  return m && { n: null, name: m[1]! };
}

/** Chunk ids end in ":<page>:<n>", so this is reading order within a document. */
function readingOrder(a: ChunkRow, b: ChunkRow): number {
  const n = (c: ChunkRow) => Number(c.id.slice(c.id.lastIndexOf(":") + 1));
  return a.page - b.page || n(a) - n(b);
}

/**
 * One document's steps, or null when they can't be trusted to be the whole order: a step's number is missing or out of
 * place, or there is no Determine First Turn step.
 */
function readSequence(rows: ChunkRow[], official: boolean): BattleSequence | null {
  const steps: BattleSequence["steps"] = [];
  for (const row of [...rows].sort(readingOrder)) {
    const step = stepOf(row);
    if (!step || steps.some((s) => s.name === step.name)) continue; // a long step carries on in its next chunk
    if (step.n !== null && step.n !== steps.length + 1) return null;
    steps.push({ name: step.name, row });
  }
  return steps.some((s) => FIRST_TURN.test(s.name)) ? { official, steps } : null;
}

/** The order of a battle's steps as each source gives it (from Store.battleStepRows), official first; the newest document of each. */
export function readBattleSequences(rows: ChunkRow[]): BattleSequence[] {
  const newest = (from: ChunkRow[], official: boolean): BattleSequence[] => {
    const docs = new Map<string, ChunkRow[]>();
    for (const c of from) docs.set(c.doc_id, [...(docs.get(c.doc_id) ?? []), c]);
    const read = [...docs.values()]
      .sort((a, b) => (b[0]!.last_updated ?? "").localeCompare(a[0]!.last_updated ?? ""))
      .flatMap((d) => readSequence(d, official) ?? []);
    return read.slice(0, 1);
  };
  return [...newest(rows.filter(isMainCompanion), true), ...newest(rows.filter((c) => c.doc_id.startsWith("wp::mission::")), false)];
}

/** The chunk of a sequence that says how the first turn is decided. */
export const firstTurnStep = (s: BattleSequence): ChunkRow => s.steps.find((x) => FIRST_TURN.test(x.name))!.row;

/** One line per source: its steps in order, with what `cite` gives after the source's name. */
export function battleSequenceLines(sequences: BattleSequence[], cite: (s: BattleSequence) => string = () => ""): string[] {
  return sequences.map((s) => {
    const from = s.official ? "Games Workshop's Event Companion" : "Chapter Approved mission deck, via Wahapedia";
    return `${from}${cite(s)}: ${s.steps.map((x, i) => `${i + 1}. ${x.name}`).join("; ")}`;
  });
}

const ORDER_QUESTION = new RegExp([
  String.raw`\b(?:first|1st|second|2nd)\s+turn\b`,
  String.raw`\bturn\s+order\b`,
  String.raw`\b(?:go(?:es|ing)?|went|play(?:s|ing)?|start(?:s|ing)?)\s+(?:first|1st|second|2nd)\b`,
  String.raw`\bwho(?:['’]s|\s+is)?\s+(?:first|start(?:s|ing)?|begins?)\b`,
  String.raw`\broll(?:s|ed|ing)?[\s-]?offs?\b`,
  String.raw`\b(?:re-?)?deploy(?:s|ed|ing|ments?)?\b(?!\s+(?:zones?|maps?|cards?))`,
  String.raw`\bpre-?\s?(?:battle|game)\b`,
  String.raw`\bbefore\s+the\s+(?:battle|game)\b`,
  String.raw`\bscout(?:s|ing)?\s+(?:moves?|phase|step)\b`,
].join("|"), "i");

/** Whether a question is about the steps before the first turn: it says so, or it found one of them. */
export function asksBattleOrder(question: string, found: Pick<ChunkRow, "category" | "doc_id" | "heading">[]): boolean {
  return ORDER_QUESTION.test(question) || found.some((c) => SETUP_STEP.test(stepOf(c)?.name ?? ""));
}

/** What is wrong with the live steps, for the eval after each indexing run: a source that can't be read, or two that disagree. */
export function checkBattleSteps(rows: ChunkRow[]): string[] {
  const read = readBattleSequences(rows);
  const fails: string[] = [];
  if (!read.some((s) => s.official)) fails.push("The Event Companion's battle steps can't be read");
  if (!read.some((s) => !s.official)) fails.push("The mission deck's battle steps can't be read");
  const orders = read.map((s) => s.steps.map((x) => x.name.toLowerCase()).filter((n) => SETUP_STEP.test(n)).join(" > "));
  if (new Set(orders).size > 1) fails.push("The sources give the steps before the first turn in different orders");
  return fails;
}
