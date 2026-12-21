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
 * Stored vectors by chunk id. A chunk id names its document's version, so its vector never changes; ids of a re-issued
 * document drop out of the cache the next time the Core Rules' headings are read.
 */
const vectors = new Map<string, Float32Array>();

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
 * ones in `found` (the search has them already): at most `max`, best first. The vectors are read from the index once
 * and kept. Extra context only: an empty list when they can't be read.
 */
export async function closestCoreIds(
  vector: number[], ids: string[], found: ReadonlySet<string>, search: Search, max = MAX_CORE_HITS,
): Promise<string[]> {
  if (!search.rulesVectors || !ids.length || !vector.length) return [];
  const want = new Set(ids);
  for (const id of vectors.keys()) if (!want.has(id)) vectors.delete(id);
  const missing = ids.filter((id) => !vectors.has(id));
  if (missing.length) {
    for (const v of await search.rulesVectors(missing)) if (want.has(v.id)) vectors.set(v.id, Float32Array.from(v.values));
  }
  const qNorm = norm(vector);
  return ids
    .filter((id) => !found.has(id) && vectors.has(id))
    .map((id) => ({ id, score: cosine(vector, qNorm, vectors.get(id)!) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.id);
}

/** The closest Core Rules chunks the search didn't find (see closestCoreIds), as rows, best first. */
export async function closestCoreRules(
  vector: number[], headings: Promise<{ id: string }[]>, found: string[], search: Search, store: Store,
): Promise<ChunkRow[]> {
  try {
    const ids = await closestCoreIds(vector, (await headings).map((h) => h.id), new Set(found), search);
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
}
