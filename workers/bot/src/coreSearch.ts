// The Core Rules searched on their own.
//
// The rules index holds about ten thousand chunks, nearly all of them faction text (datasheets, detachments,
// stratagems). A question about a general rule ("can knights fall back and shoot?", "which Toughness does a unit with
// mixed Toughness use?") names a faction, so its closest chunks are that faction's stratagems and datasheets, and the
// Core Rules that decide it can rank outside the first hundred hits. So the Core Rules (with section 25 and the Rules
// Appendix from the app) are also ranked against the question among themselves, using the vectors already stored for
// them, and the best few the search didn't find get a place, like the rules a question names.

import type { Search } from "./retrieve";
import type { ChunkRow, Store } from "./store";

/** Core Rules chunks added per question, best first, besides the ones the search already found. */
export const MAX_CORE_HITS = 3;

/**
 * How far below the search's best hit a Core Rules chunk may score and still be added. Measured on members' questions
 * (bge-base, December 2026): the deciding Core Rules scored 0.04 to 0.08 below the best faction hit, and a question
 * about one faction's rule scored its closest Core Rules about as close, so this only drops what is plainly unrelated.
 */
export const CORE_SCORE_MARGIN = 0.1;

/**
 * Ids read from the index per question at most; the rest are read by the next questions. A new isolate's first question
 * reads the Core Rules' few hundred vectors: about 20 calls of 20 (25 at most), four at a time (cloudflareSearch), well inside the
 * free plan's 1,000 calls to Cloudflare services, and small beside the answer's own wait on Claude.
 */
const MAX_LOOKUP_IDS = 500;

/** How long an id the index didn't have (its document not embedded yet) is left alone before it is read again. */
const ABSENT_RETRY_MS = 10 * 60_000;

/**
 * Stored vectors by chunk id. A chunk id names its document's version, so its vector never changes; ids of a re-issued
 * document drop out of the cache the next time the Core Rules' headings are read.
 */
const vectors = new Map<string, Float32Array>();
/** Ids the index didn't have, and when it was asked. */
const absent = new Map<string, number>();

function norm(v: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i]! * v[i]!;
  return Math.sqrt(s);
}

function cosine(a: ArrayLike<number>, aNorm: number, b: Float32Array): number {
  if (a.length !== b.length) return -1;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  const n = aNorm * norm(b);
  return n ? dot / n : -1;
}

/**
 * The ids of the Core Rules chunks closest to the question's vector, among the Core Rules alone, leaving out the
 * ones in `found` (the search has them already) and any scoring below `min`: at most `max`, best first. The vectors
 * are read from the index once and kept. Extra context only: an empty list when they can't be read.
 */
export async function closestCoreIds(
  vector: number[], ids: string[], found: ReadonlySet<string>, search: Search, max = MAX_CORE_HITS, min = 0,
): Promise<string[]> {
  if (!search.rulesVectors || !ids.length || !vector.length) return [];
  const want = new Set(ids);
  for (const id of vectors.keys()) if (!want.has(id)) vectors.delete(id);
  const now = Date.now();
  for (const [id, at] of absent) if (!want.has(id) || now - at >= ABSENT_RETRY_MS) absent.delete(id);
  const missing = ids.filter((id) => !vectors.has(id) && !absent.has(id)).slice(0, MAX_LOOKUP_IDS);
  if (missing.length) {
    for (const v of await search.rulesVectors(missing)) if (want.has(v.id)) vectors.set(v.id, Float32Array.from(v.values));
    for (const id of missing) if (!vectors.has(id)) absent.set(id, now);
  }
  const qNorm = norm(vector);
  return ids
    .filter((id) => !found.has(id) && vectors.has(id))
    .map((id) => ({ id, score: cosine(vector, qNorm, vectors.get(id)!) }))
    .filter((x) => x.score > Math.max(0, min))
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.id);
}

/**
 * The closest Core Rules chunks the search didn't find among its `hits` (see closestCoreIds), as rows, best first;
 * none scoring more than CORE_SCORE_MARGIN below the best hit.
 */
export async function closestCoreRules(
  vector: number[], headings: Promise<{ id: string }[]>, hits: { id: string; score: number }[], search: Search,
  store: Store,
): Promise<ChunkRow[]> {
  try {
    const min = hits.length ? hits[0]!.score - CORE_SCORE_MARGIN : 0;
    const ids = await closestCoreIds(vector, (await headings).map((h) => h.id), new Set(hits.map((h) => h.id)), search, MAX_CORE_HITS, min);
    const order = new Map(ids.map((id, i) => [id, i]));
    return (await store.getChunks(ids)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  } catch (err) {
    console.error("core rules search failed", err);
    return [];
  }
}

/** For tests: forget the vectors read so far. */
export function clearCoreVectors() {
  vectors.clear();
  absent.clear();
}
