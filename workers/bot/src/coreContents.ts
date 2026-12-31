// The Core Rules' table of contents, and the sections Claude opens from it.
//
// The search picks a few excerpts per question, and the Core Rules section a ruling hangs on wasn't always among them:
// the bot would read "the benefit of cover (13.08)" in Stealth and not have 13.08. So Claude also sees the number and
// title of every section of the online Core Rules, and can open any of them, a few at a time, before it answers.
// Army rules are far too many to list; those are still searched, with a second look for missing ones (secondLook.ts).

import { cleanHeading } from "../../shared/heading";
import { rulesWithAmendments, toSource, type Source } from "./retrieve";
import type { ChunkRow, Store } from "./store";

/** The most a single lookup opens: about 6,000 tokens. The longest section is about 4,600 characters. */
const MAX_SECTIONS = 12;
const MAX_CHARS = 24_000;

interface Contents {
  /** One line per section, in reading order: "13.08 Benefit Of Cover". */
  contents: string;
  /** Each section's text, with its FAQs and errata, by its number; a chapter's introduction by the chapter's ("13"). */
  sections: Map<string, ChunkRow[]>;
}

export interface CoreRules extends Contents {
  /** These rules with the updates that change them, like the rules the search finds, without those in `have`. */
  withUpdates(rows: ChunkRow[], have: ReadonlySet<string>): Promise<ChunkRow[]>;
}

/** "13.08 Benefit Of Cover: FAQs" → its number, title and part. A heading without a number belongs to its chapter. */
function parts(row: Pick<ChunkRow, "heading" | "page">): { id: string; title: string; part: string } {
  const heading = cleanHeading(row.heading) ?? "";
  const numbered = /^(\d{2}\.\d{2}(?:\.\d{2})?)\s+(.*)$/.exec(heading);
  const [title = "", ...rest] = (numbered?.[2] ?? heading).split(": ");
  return { id: numbered?.[1] ?? String(row.page).padStart(2, "0"), title, part: rest.join(": ") };
}

function build(rows: ChunkRow[]): Contents {
  const sections = new Map<string, ChunkRow[]>();
  const lines = new Map<string, { title: string; parts: Set<string> }>();
  for (const row of rows) {
    const { id, title, part } = parts(row);
    sections.set(id, [...(sections.get(id) ?? []), row]);
    const line = lines.get(id) ?? { title, parts: new Set<string>() };
    if (title !== line.title) line.parts.add(title);
    if (part && !/^(?:FAQs|Errata)$/i.test(part)) line.parts.add(part);
    lines.set(id, line);
  }
  const contents = [...lines].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, l]) => `${id} ${l.title}${l.parts.size ? ` (${[...l.parts].join("; ")})` : ""}`).join("\n");
  return { contents, sections };
}

const built = new WeakMap<ChunkRow[], Contents>();

/** The online Core Rules to look things up in. null when they can't be read or aren't fully indexed: excerpts must do. */
export async function coreRulesContents(store: Store): Promise<CoreRules | null> {
  try {
    const rows = await store.onlineCoreRules();
    if (!rows.length) return null;
    const contents = built.get(rows) ?? build(rows);
    built.set(rows, contents);
    return {
      ...contents,
      withUpdates: async (found, have) =>
        (await rulesWithAmendments([], store, found, await store.coreRuleHeadings(), [], have)).filter((c) => !have.has(c.id)),
    };
  } catch (err) {
    console.error(JSON.stringify({ event: "core_rules_failed", error: String(err) }));
    return null;
  }
}

/**
 * The section number in what Claude asked for: "13.08 Benefit Of Cover" → 13.08, "13" → 13 (the chapter's introduction).
 * One that is written wrong ("13.8") stays as it is, and is reported as not found, rather than opening something else.
 */
function sectionId(wanted: string): string {
  const id = /(?<![\w.])\d{1,2}\.\d{2}(?:\.\d{2})?(?!\.?\d)/.exec(wanted)?.[0] ?? /^\D*(\d{1,2})(?![.\d]*\d)\D*$/.exec(wanted)?.[1];
  return id ? id.replace(/^\d(?!\d)/, "0$&") : wanted.trim().slice(0, 60);
}

/** What one lookup found: the sources to show, and a line for each section that has nothing new to show. */
export interface Opened {
  sources: Source[];
  notes: string[];
}

/** The sections with these numbers and the updates to them, without what `have` holds, numbered on from it. */
export async function openSections(rules: CoreRules, wanted: string[], have: Source[]): Promise<Opened> {
  const keyOf = new Map(have.filter((s) => !s.excerpt).map((s) => [s.chunkId, s.key]));
  const notes: string[] = [];
  const rows: ChunkRow[] = [];
  let chars = 0;
  for (const [i, id] of [...new Set(wanted.map(sectionId))].entries()) {
    const section = rules.sections.get(id);
    if (!section) { notes.push(`${id}: no such section in the table of contents.`); continue; }
    const fresh = section.filter((c) => !keyOf.has(c.id));
    const shown = section.flatMap((c) => keyOf.get(c.id) ?? []);
    if (shown.length) notes.push(`${id}: ${fresh.length ? "part of it" : "it"} is already among your sources, as ${shown.join(", ")}.`);
    if (!fresh.length) continue;
    const fits = i < MAX_SECTIONS ? fresh.filter((c) => (chars += c.text.length) <= MAX_CHARS) : [];
    rows.push(...fits);
    if (fits.length < fresh.length) notes.push(`${id}: ${fits.length ? "only part of it was" : "not"} opened, too much at once. Ask for it again if the ruling needs the rest.`);
  }
  if (!rows.length) return { sources: [], notes };
  const all = await rules.withUpdates(rows, new Set(keyOf.keys())).catch((err) => {
    console.error("updates to opened sections failed", err); // the sections themselves still count
    return rows;
  });
  return { sources: all.map((c, i) => toSource(c, have.length + i)), notes };
}
