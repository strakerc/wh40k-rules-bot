// The whole Core Rules with every question.
//
// The search picks a few excerpts per question, and the Core Rules section a ruling hangs on wasn't always among them:
// the bot would read "the benefit of cover (13.08)" in Stealth and not have 13.08. The online Core Rules are small
// enough to send in full (about 185,000 characters), so no question can miss a section of them. Army rules are far too
// many for that, so those are still searched. When the full text can't be sent, the excerpts the search found are.

import { cleanHeading } from "../../shared/heading";
import { toSource, type Context, type Source } from "./retrieve";
import type { ChunkRow, Store } from "./store";

/** The Core Rules are numbered from S1001 in reading order, the same for every question, so the text can be cached. */
const FIRST_KEY = 1001;
/** Past these it isn't the text this was built for: the bot goes back to excerpts rather than send (and pay for) it. */
const MAX_CHUNKS = 900;
const MAX_CHARS = 300_000;

/** Claude's API didn't answer the request with the whole Core Rules in it: too long, over the rate limit, or a passing failure. */
export class TooMuchTextError extends Error {}

const numbered = new WeakMap<ChunkRow[], Source[]>();

/** Every chunk of the online Core Rules as a source, in reading order. Empty when they can't be read or aren't indexed. */
export async function wholeCoreRules(store: Store): Promise<Source[]> {
  try {
    const rows = await store.onlineCoreRules();
    const hit = numbered.get(rows);
    if (hit) return hit;
    const chars = rows.reduce((n, c) => n + c.text.length, 0);
    if (rows.length > MAX_CHUNKS || chars > MAX_CHARS) {
      console.error(JSON.stringify({ event: "core_rules_too_long", chunks: rows.length, chars }));
      return [];
    }
    const sources = rows.map((c, i): Source => ({ ...toSource(c, 0), key: `S${FIRST_KEY + i}`, core: "rest" }));
    numbered.set(rows, sources);
    return sources;
  } catch (err) {
    console.error(JSON.stringify({ event: "core_rules_failed", error: String(err) }));
    return [];
  }
}

/**
 * The question's sources numbered S1, S2…, with the whole Core Rules after them. A chunk the search found that is in the
 * Core Rules keeps only its number there, marked as found.
 */
export function numberSources(found: Source[], core: Source[]): Source[] {
  const byChunk = new Map(core.map((s) => [s.chunkId, s]));
  const used = new Set<string>();
  let n = 0;
  const own = found.map((s): Source => {
    const whole = byChunk.get(s.chunkId);
    if (!whole) return { ...s, key: `S${++n}` };
    used.add(s.chunkId);
    return { ...whole, core: "found" };
  });
  return [...own, ...core.filter((s) => !used.has(s.chunkId))];
}

/**
 * The context with only the Core Rules the search found, and those in `keep` (by key), as excerpts. null when it doesn't
 * hold them all anyway.
 */
export function withoutWholeCore(ctx: Context, keep: string[] = []): Context | null {
  if (!ctx.sources.some((s) => s.core)) return null;
  return { ...ctx, sources: ctx.sources.filter((s) => s.core !== "rest" || keep.includes(s.key)).map(({ core: _, ...s }) => s) };
}

/** The Core Rules as one text, byte for byte the same whatever the question. null when the context doesn't hold them. */
export function coreRulesText(ctx: Context, clean: (s: string) => string): string | null {
  const core = ctx.sources.filter((s) => s.core).sort((a, b) => Number(a.key.slice(1)) - Number(b.key.slice(1)));
  if (!core.length) return null;
  const updated = core[0]!.updated ? ` updated="${core[0]!.updated.replace(/[^\d-]/g, "")}"` : "";
  const entries = core.map((s) => `[${s.key}]${s.kind === "core-rules" ? "" : ` (${s.kind})`} ${clean(cleanHeading(s.heading) ?? "")}\n${clean(s.text)}`);
  return `<core_rules${updated}>\n${entries.join("\n\n")}\n</core_rules>`;
}
