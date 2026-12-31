// A second look at the rules when an answer says one is missing.
//
// The search doesn't always find the rule a question hangs on. The sources often point at it ("the benefit of cover
// (13.08)"), so Claude can tell which rule it is, and used to send the member off to check it although it was indexed
// all along. Now it lists such rules (Answer.missing), they are looked up here by section number, by name or by
// meaning, and the question is asked once more with them.

import { cleanHeading } from "../../shared/heading";
import type { Answer } from "./answer";
import { termMatches } from "./authority";
import { closestCoreIds } from "./coreSearch";
import { chunksInOrder, namedRuleIds, rulesWithAmendments, toSource, type Context, type HeadingRef, type Search, type Source } from "./retrieve";
import type { Store } from "./store";
import { TooMuchTextError, withoutWholeCore } from "./wholeCore";

/** Missing rules looked up per answer, and the most of one's name that is searched for. */
const MAX_MISSING = 3;
const MAX_NAME_CHARS = 200;
/** Chunks added per missing rule: a section's own, or the closest ones in all the rules and in the Core Rules alone. */
const MAX_SECTION_CHUNKS = 6;
const CLOSEST_RULES = 3;
const CLOSEST_CORE = 2;
/** Hits asked for to get CLOSEST_RULES that are in use and new. */
const QUERY_K = 30;

/**
 * No second look starts later than this after the question came in, and none takes longer than SECOND_LOOK_MS (the first
 * answer is waiting): together they fit in the 15 minutes a Discord reply and a queue consumer have.
 */
export const SECOND_LOOK_BEFORE_MS = 8 * 60 * 1000;
const SECOND_LOOK_MS = 3 * 60 * 1000;
/**
 * Longest wait for a first answer from excerpts, after a request with the whole Core Rules failed. That one isn't
 * retried and times out after 4 minutes (index.ts), so the two take no longer than one request and its retry.
 */
const EXCERPTS_MS = 4 * 60 * 1000;

interface Lookup {
  search: Search;
  store: Store;
}

const SECTION = /(?<![\d.])\d{2}\.\d{2}(?:\.\d{2})?(?!\.?\d)/g;
/** What is left of "Core Rules (13.08)" or "see section 13.08" without the number names no rule. */
const FILLER = /\b(?:core rules|sections?|see|the|rules?)\b|[()[\]]/gi;

/** The chunks of the sections whose numbers a missing rule gives ("13.08", "01.03.02"), in reading order. */
function sectionChunks(rule: string, headings: HeadingRef[]): HeadingRef[] {
  return [...new Set(rule.match(SECTION) ?? [])].flatMap((n) =>
    headings.filter((h) => cleanHeading(h.heading)?.startsWith(`${n} `)).sort((a, b) => byPosition(a.id, b.id)));
}

/** Whether a section found by number is the rule named with it: "15.08 Benefit of Cover" isn't 15.08 Fire Overwatch. */
function sameRule(name: string, h: HeadingRef): boolean {
  const title = (cleanHeading(h.heading) ?? "").replace(/^[\d.]+ /, "").replace(/ \d+ ?CP$/i, "");
  return termMatches({ heading: null, text: title }, [name]) > 0 || termMatches({ heading: null, text: name }, [title]) > 0;
}

/** The Rules Appendix entries it names in full ("Rules Sequencing", 01.03.02), which namedRuleIds leaves to the search. */
function appendixIds(rule: string, headings: HeadingRef[]): string[] {
  return headings.filter((h) => {
    const name = /^\d{2}\.\d{2}\.\d{2} (.{5,})$/.exec(cleanHeading(h.heading) ?? "")?.[1];
    return !!name && termMatches({ heading: null, text: rule }, [name]) > 0;
  }).map((h) => h.id).slice(0, MAX_SECTION_CHUNKS);
}

const position = (id: string) => id.split(":").slice(-2).map(Number);
function byPosition(a: string, b: string): number {
  const [pa = 0, na = 0] = position(a), [pb = 0, nb = 0] = position(b);
  return pa - pb || na - nb;
}

/**
 * Ids of the chunks not in `have` that hold one missing rule: its section's, and unless that is plainly the rule it
 * names (a number can be wrong), its name's and the closest ones too.
 */
async function lookUp(rule: string, headings: HeadingRef[], have: ReadonlySet<string>, { search, store }: Lookup): Promise<string[]> {
  const sections = sectionChunks(rule, headings);
  const numbered = sections.map((h) => h.id).filter((id) => !have.has(id)).slice(0, MAX_SECTION_CHUNKS);
  const name = rule.replace(SECTION, " ").replace(/\s+/g, " ").replace(/^[\s:,–-]+|[\s:,–-]+$/g, "");
  const nameless = !/\p{L}/u.test(name.replace(FILLER, " "));
  if (nameless || sections.some((h) => sameRule(name, h))) return numbered;
  // Its name may be one of the Core Rules', or only hold one ("Callidus Assassin: Fights First"), so search as well.
  const known = [...numbered, ...[...namedRuleIds(name, headings), ...appendixIds(name, headings)].filter((id) => !have.has(id))];
  try {
    // The closest chunks always count as found: their scores can't tell related from not (CORE_SCORE_MARGIN), and
    // asking again with unrelated text costs little.
    const vector = await search.embed(name);
    const hits = (await search.queryRules(vector, QUERY_K)).map((h) => h.id).filter((id) => !have.has(id));
    known.push(...(await chunksInOrder(hits, store)).slice(0, CLOSEST_RULES).map((c) => c.id));
    known.push(...await closestCoreIds(vector, headings.map((h) => h.id), new Set([...have, ...known]), search, CLOSEST_CORE));
  } catch (err) {
    console.error("missing rule search failed", err); // what was found so far still counts
  }
  return known;
}

/** The missing rules' text that `ctx` doesn't have yet, as sources numbered on from its own. */
export async function findMissing(missing: string[], ctx: Context, d: Lookup): Promise<Source[]> {
  const rules = [...new Set(missing.map((m) => m.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_CHARS)).filter(Boolean))].slice(0, MAX_MISSING);
  const headings = await d.store.coreRuleHeadings();
  const have = new Set(ctx.sources.filter((s) => !s.excerpt).map((s) => s.chunkId));
  const found = await Promise.all(rules.map((rule) => lookUp(rule, headings, have, d)));
  const rows = await chunksInOrder([...new Set(found.flat())], d.store);
  if (!rows.length) return [];
  // With the updates and FAQs that change them, like the rules the search finds.
  const all = await rulesWithAmendments([], d.store, rows, headings, [], have);
  return all.filter((c) => !have.has(c.id)).map((c, i) => toSource(c, ctx.sources.length + i));
}

/** The work's result, or an error once it has taken `ms`. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("took too long")), ms);
  });
  try {
    return await Promise.race([work, tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

interface Asked { answer: Answer; ctx: Context }

/**
 * Asks, and when the whole Core Rules are too much for Claude's API, asks with the excerpts the search found instead,
 * and the Core Rules in `keep` (what an earlier answer was ruled from).
 */
async function askWhatFits(ask: (ctx: Context) => Promise<Answer>, ctx: Context, limitMs: number, keep: string[] = []): Promise<Asked> {
  try {
    return { answer: await ask(ctx), ctx };
  } catch (err) {
    const less = err instanceof TooMuchTextError ? withoutWholeCore(ctx, keep) : null;
    if (!less) throw err;
    console.error(JSON.stringify({ event: "core_rules_not_sent", error: String(err) }));
    return { answer: await within(limitMs, ask(less)), ctx: less };
  }
}

/**
 * Asks, and when the answer lists missing rules that can be found, asks once more with them added. The first answer
 * stands when there is no time, nothing new is found, or the second look fails or takes too long.
 */
export async function askWithSecondLook(
  ask: (ctx: Context) => Promise<Answer>, full: Context, d: Lookup & { hasTime: () => boolean; limitMs?: number },
): Promise<Asked> {
  const limitMs = d.limitMs ?? SECOND_LOOK_MS;
  const first = await askWhatFits(ask, full, EXCERPTS_MS);
  const missing = first.answer.missing ?? [];
  if (!missing.length || !d.hasTime()) return first;
  const look = async (): Promise<Asked> => {
    const added = await findMissing(missing, first.ctx, d);
    console.log(JSON.stringify({ event: "second_look", missing: missing.length, added: added.length }));
    if (!added.length) return first;
    return askWhatFits(ask, { ...first.ctx, sources: [...first.ctx.sources, ...added] }, limitMs, first.answer.sourceKeys);
  };
  try {
    return await within(limitMs, look());
  } catch (err) {
    console.error(JSON.stringify({ event: "second_look_failed", error: String(err) }));
    return first;
  }
}
