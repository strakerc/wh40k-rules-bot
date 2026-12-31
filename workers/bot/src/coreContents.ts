// The Core Rules' table of contents, and the sections Claude opens from it.
//
// The search picks a few excerpts per question, and the Core Rules section a ruling hangs on wasn't always among them:
// the bot would read "the benefit of cover (13.08)" in Stealth and not have 13.08. So Claude also sees the number and
// title of every section of the online Core Rules, and can open any of them, a few at a time, before it answers.
// Army rules are far too many to list; those are still searched, with a second look for missing ones (secondLook.ts).

import { cleanHeading } from "../../shared/heading";
import { toSource, type Source } from "./retrieve";
import type { ChunkRow, Store } from "./store";

/** Opened sections are numbered from S1001 by their place in the Core Rules, clear of the question's own S1, S2…. */
const FIRST_KEY = 1001;
/** The most a single lookup opens: about 6,000 tokens. The longest section is about 4,600 characters. */
const MAX_SECTIONS = 12;
const MAX_CHARS = 24_000;

export interface CoreRules {
  /** One line per section, in reading order: "13.08 Benefit Of Cover". */
  contents: string;
  /** Each section's text, with its FAQs and errata, by its number; a chapter's introduction by the chapter's ("13"). */
  sections: Map<string, Source[]>;
}

/** "13.08 Benefit Of Cover: FAQs" → its number, title and part. A heading without a number belongs to its chapter. */
function parts(row: Pick<ChunkRow, "heading" | "page">): { id: string; title: string; part: string } {
  const heading = cleanHeading(row.heading) ?? "";
  const numbered = /^(\d{2}\.\d{2}(?:\.\d{2})?)\s+(.*)$/.exec(heading);
  const [title = "", ...rest] = (numbered?.[2] ?? heading).split(": ");
  return { id: numbered?.[1] ?? String(row.page).padStart(2, "0"), title, part: rest.join(": ") };
}

function build(rows: ChunkRow[]): CoreRules {
  const sections = new Map<string, Source[]>();
  const lines = new Map<string, { title: string; parts: Set<string> }>();
  rows.forEach((row, i) => {
    const { id, title, part } = parts(row);
    sections.set(id, [...(sections.get(id) ?? []), { ...toSource(row, 0), key: `S${FIRST_KEY + i}` }]);
    const line = lines.get(id) ?? { title, parts: new Set<string>() };
    if (part && !/^(?:FAQs|Errata)$/i.test(part)) line.parts.add(part);
    lines.set(id, line);
  });
  const contents = [...lines].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, l]) => `${id} ${l.title}${l.parts.size ? ` (${[...l.parts].join("; ")})` : ""}`).join("\n");
  return { contents, sections };
}

const built = new WeakMap<ChunkRow[], CoreRules>();

/** The online Core Rules to look things up in. null when they can't be read or aren't fully indexed: excerpts must do. */
export async function coreRulesContents(store: Store): Promise<CoreRules | null> {
  try {
    const rows = await store.onlineCoreRules();
    if (!rows.length) return null;
    const rules = built.get(rows) ?? build(rows);
    built.set(rows, rules);
    return rules;
  } catch (err) {
    console.error(JSON.stringify({ event: "core_rules_failed", error: String(err) }));
    return null;
  }
}

/** What one lookup found: the sources to show, and a line for each section that has nothing new to show. */
export interface Opened {
  sources: Source[];
  notes: string[];
}

/** The sections with these numbers ("13.08", "13.08 Benefit Of Cover", "13"), without the chunks in `have`. */
export function openSections(rules: CoreRules, wanted: string[], have: Source[]): Opened {
  const keyOf = new Map(have.filter((s) => !s.excerpt).map((s) => [s.chunkId, s.key]));
  const out: Opened = { sources: [], notes: [] };
  const ids = [...new Set(wanted.map((w) => /(?<![\w.])\d{1,2}(?:\.\d{2}){0,2}(?!\d)/.exec(w)?.[0].replace(/^\d(?=\.|$)/, "0$&") ?? w.trim().slice(0, 60)))];
  let chars = 0;
  for (const [i, id] of ids.entries()) {
    const section = rules.sections.get(id);
    if (!section) { out.notes.push(`${id}: no such section in the table of contents.`); continue; }
    const fresh = section.filter((s) => !keyOf.has(s.chunkId));
    const shown = section.flatMap((s) => keyOf.get(s.chunkId) ?? []);
    if (shown.length) out.notes.push(`${id}: ${fresh.length ? "part of it" : "it"} is already among your sources, as ${shown.join(", ")}.`);
    const size = fresh.reduce((n, s) => n + s.text.length, 0);
    if (i >= MAX_SECTIONS || chars + size > MAX_CHARS) {
      if (fresh.length) out.notes.push(`${id}: not opened, too much at once. Ask for it again if the ruling needs it.`);
      continue;
    }
    chars += size;
    out.sources.push(...fresh);
  }
  return out;
}
