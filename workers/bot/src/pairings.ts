// Which Primary Mission each player gets when two Force Dispositions meet ("Disruption vs Priority Assets: Locate and
// Deny"), looked up from the indexed sources for every question about it, so an answer never works a pairing out.
//
// No source the search finds says it in one place. A Force Disposition card shows its opponents as symbols, so
// Wahapedia's transcription lists a card's five missions without saying which opponent each is for, and a guess from
// their order put two of Disruption's the wrong way round (December 2026). So the pairings are read from:
// 1. Games Workshop's Event Companion, whose layout pages are headed with both players' missions. Official, so it wins.
//    Some of its layout pages are pictures with no text, so it may not have every pairing.
// 2. Rapid Ingress' mission summaries, one per pairing ("Primary mission · Disruption / vs Priority Assets").
// Wahapedia's cards don't give pairings, but they say which missions are in the deck: a summary whose mission isn't on
// Wahapedia's card for that disposition is from another mission deck, and is left out, and so is a layout page older
// than the card.
// Nothing is written down here: a new mission deck, or a corrected summary, changes the answers once it is indexed.

import { cleanHeading } from "../../shared/heading";
import type { Disposition } from "./matchupNotes";
import type { ChunkRow } from "./store";

/** The five dispositions, the phrases articles write them as, and what members call them. */
export const DISPOSITIONS: [Disposition, string[], RegExp][] = [
  // The tokenizer drops "&", so an article's "Take & Hold" is the phrase "take hold".
  ["take-and-hold", ["take and hold", "take hold"], /\b(?:take[\s-]*(?:and|&|n)[\s-]*hold|t&h|tnh)\b/i],
  ["disruption", ["disruption"], /\bdisrupt(?:ion)?\b/i],
  ["purge-the-foe", ["purge the foe"], /\b(?:purge[\s-]+the[\s-]+foe|ptf)\b/i],
  ["priority-assets", ["priority assets"], /\bpriority[\s-]+assets?\b/i],
  ["reconnaissance", ["reconnaissance"], /\b(?:reconnaissance|recon)\b/i],
];

export const DISPOSITION_NAMES: Record<Disposition, string> = {
  "take-and-hold": "Take and Hold",
  disruption: "Disruption",
  "purge-the-foe": "Purge the Foe",
  "priority-assets": "Priority Assets",
  reconnaissance: "Reconnaissance",
};
const ALL = DISPOSITIONS.map(([d]) => d);

/** Mission and disposition names compare in lower case, with plain apostrophes and "and" for "&". */
const norm = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/&/g, " and ").replace(/\s+/g, " ").trim();
const byName = new Map(ALL.map((d) => [norm(DISPOSITION_NAMES[d]), d]));

export interface Pairing {
  /** The player whose mission it is, and who they face. */
  side: Disposition;
  vs: Disposition;
  mission: string;
  /** The chunk that says so. */
  row: ChunkRow;
  /** Games Workshop's own document says so. */
  official: boolean;
}

const slot = (side: Disposition, vs: Disposition) => `${side}|${vs}`;

/** "DESTROYER'S WRATH" → "Destroyer's Wrath". */
const titleCase = (s: string) =>
  norm(s).replace(/(^|[\s-])([a-z])/g, (_, gap: string, c: string) => gap + c.toUpperCase()).replace(/\b(And|The|Of)\b/g, (w) => w.toLowerCase());

/** A Rapid Ingress primary mission's first chunk: whose mission it is, and against whom. */
function fromSummary(c: ChunkRow): { side: Disposition; vs: Disposition; mission: string } | null {
  if (c.category !== "rapid-ingress") return null;
  const m = /^Primary mission\s*·\s*(.+)\n\s*vs\s+(.+)$/im.exec(c.text);
  const side = m && byName.get(norm(m[1]!)), vs = m && byName.get(norm(m[2]!));
  // "Rapid Ingress summary: Locate and Deny (vs Priority Assets)"
  const mission = c.title.replace(/^Rapid Ingress summary:\s*/i, "").replace(/\s*\(.*$/, "").trim();
  return side && vs && mission ? { side, vs, mission } : null;
}

/** Wahapedia's transcription of a Force Disposition card: whose it is, the missions on it, and its date. */
function fromCard(c: ChunkRow): { side: Disposition; missions: string[]; updated: string } | null {
  const m = c.category === "wahapedia" ? /^Force Disposition Cards:\s*(.+)$/i.exec(c.heading ?? "") : null;
  const side = m && byName.get(norm(m[1]!));
  if (!side) return null;
  const missions = c.text.split("\n").map((l) => l.trim()).filter((l) => l && !/^(?:force disposition cards|player|opponent|mission)$/i.test(l));
  return { side, missions, updated: c.last_updated ?? "" };
}

const isLayoutPage = (c: ChunkRow) => c.category === "event-companions" && /\blayout [a-c]\b/i.test(c.heading ?? "");

/** The known missions in a layout page's heading, in order; one that is part of a longer name isn't counted. */
function missionsIn(heading: string, known: Iterable<string>): string[] {
  let rest = ` ${norm(heading)} `;
  const found: { at: number; mission: string }[] = [];
  for (const mission of [...known].sort((a, b) => b.length - a.length)) {
    for (let at = rest.indexOf(` ${mission} `); at >= 0; at = rest.indexOf(` ${mission} `)) {
      found.push({ at, mission });
      rest = `${rest.slice(0, at + 1)}${"#".repeat(mission.length)}${rest.slice(at + 1 + mission.length)}`;
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.mission);
}

/** Every pairing the rows (Store.missionRows) support, by side and opponent. One that no source gives is left out. */
export function readPairings(rows: ChunkRow[]): Map<string, Pairing> {
  const summaries = rows.flatMap((row) => { const s = fromSummary(row); return s ? [{ ...s, row }] : []; });
  const cards = new Map(rows.flatMap((row) => { const c = fromCard(row); return c?.missions.length ? [[c.side, c] as const] : []; }));
  const onCard = (side: Disposition, mission: string) => cards.get(side)?.missions.some((m) => norm(m) === norm(mission)) ?? true;

  // Whose mission each is, and its name as written. Wahapedia's cards go last, so they win.
  const owner = new Map<string, Disposition>();
  const label = new Map<string, string>();
  for (const s of summaries) { owner.set(norm(s.mission), s.side); label.set(norm(s.mission), s.mission); }
  for (const [side, { missions }] of cards) {
    for (const m of missions) { owner.set(norm(m), side); if (!label.has(norm(m))) label.set(norm(m), titleCase(m)); }
  }

  const out = new Map<string, Pairing>();
  const placed = new Set<string>(); // each mission is for one opponent only
  // Official: a layout page names two missions, and each one's owner is the other's opponent. That needs no reading of
  // which name sits on which side of the page.
  const pages = rows.filter(isLayoutPage).sort((a, b) => (b.last_updated ?? "").localeCompare(a.last_updated ?? ""));
  for (const row of pages) {
    const found = missionsIn(row.heading!, owner.keys());
    if (found.length !== 2) continue; // a heading cut short, say
    const [a, b] = found as [string, string];
    const [sideA, sideB] = [owner.get(a)!, owner.get(b)!];
    if (sideA === sideB && a !== b) continue; // both can't be one disposition's: a mirror match shares its mission
    // From before the deck Wahapedia has now. A page newer than the card is the newer deck, and wins as official.
    if ([[sideA, a], [sideB, b]].some(([side, m]) => !onCard(side as Disposition, m!) && (row.last_updated ?? "") <= cards.get(side as Disposition)!.updated)) continue;
    // A newer page settled this matchup, or gave one of these missions to another.
    if (out.has(slot(sideA, sideB)) || placed.has(a) || placed.has(b)) continue;
    for (const [side, vs, m] of [[sideA, sideB, a], [sideB, sideA, b]] as const) {
      out.set(slot(side, vs), { side, vs, mission: label.get(m)!, row, official: true });
      placed.add(m);
    }
  }
  for (const { side, vs, mission, row } of summaries) {
    if (!onCard(side, mission)) continue; // not in the deck Wahapedia has
    if (placed.has(norm(mission)) || out.has(slot(side, vs))) continue; // Games Workshop says who it is for
    out.set(slot(side, vs), { side, vs, mission, row, official: false });
  }
  return out;
}

/** What is wrong with the pairings read from the live index: any missing, and any mission given to two of them. */
export function checkPairings(pairings: Map<string, Pairing>): string[] {
  const fails = ALL.flatMap((a) => ALL.filter((b) => !pairings.has(slot(a, b))).map((b) => `No mission found for ${DISPOSITION_NAMES[a]} vs ${DISPOSITION_NAMES[b]}`));
  const seen = new Map<string, Pairing>();
  for (const p of pairings.values()) {
    const other = seen.get(norm(p.mission));
    if (other) fails.push(`${DISPOSITION_NAMES[p.side]} vs ${DISPOSITION_NAMES[p.vs]} has the same mission as ${DISPOSITION_NAMES[other.side]} vs ${DISPOSITION_NAMES[other.vs]}`);
    seen.set(norm(p.mission), p);
  }
  return fails;
}

/** The dispositions a question names. */
export const namedDispositions = (question: string): Disposition[] => DISPOSITIONS.filter(([, , re]) => re.test(question)).map(([d]) => d);

/** The dispositions whose missions a question names ("When do I play Smoke and Mirrors?"). */
export function missionOwners(question: string, pairings: Map<string, Pairing>): Disposition[] {
  const words = question.replace(/[^\p{L}\p{N}'’&-]+/gu, " ");
  const byMission = new Map([...pairings.values()].map((p) => [norm(p.mission), p.side]));
  return [...new Set(missionsIn(words, byMission.keys()).map((m) => byMission.get(m)!))];
}

/**
 * Whether a question is about which mission a disposition plays: it names two dispositions, or one with a word like
 * mission or matchup, or asks about dispositions' missions or mission pairings in general. "disrupt" and "recon" are
 * everyday words too, so one name on its own isn't enough. One that names only a mission is found by missionOwners.
 */
export function isPairingQuestion(question: string): boolean {
  const named = namedDispositions(question).length;
  if (named >= 2) return true;
  const missions = /\b(?:missions?|primary|primaries|match-?\s?ups?|pair(?:ings?|ed|s)?|mirror)\b/i.test(question);
  if (named) return missions || /\b(?:dispositions?|play(?:s|ing)?\s+as)\b/i.test(question);
  return missions && (/\bdispositions?\b/i.test(question) || (/\b(?:missions?|primary)\b/i.test(question) && /\bpairings?\b/i.test(question)));
}

/** The matchups to list: those with a disposition the question names, or all of them, each once. */
function matchups(named: Disposition[]): [Disposition, Disposition][] {
  const first = named.length ? [...named, ...ALL.filter((d) => !named.includes(d))] : ALL;
  return first.flatMap((a, i) => first.slice(i).map((b) => [a, b] as [Disposition, Disposition]))
    .filter(([a]) => !named.length || named.includes(a));
}

/** One line per matchup, with what `cite` gives after each mission. A pairing no source gives says so. */
export function pairingLines(pairings: Map<string, Pairing>, named: Disposition[], cite: (p: Pairing) => string = () => ""): string[] {
  const mission = (side: Disposition, vs: Disposition) => {
    const p = pairings.get(slot(side, vs));
    return p ? `${p.mission}${cite(p)}` : "not known";
  };
  return matchups(named).map(([a, b]) => {
    const [x, y] = [DISPOSITION_NAMES[a], DISPOSITION_NAMES[b]];
    return a === b
      ? `${x} vs ${x}: both players play ${mission(a, a)}`
      : `${x} vs ${y}: the ${x} player plays ${mission(a, b)}; the ${y} player plays ${mission(b, a)}`;
  });
}

/** The pairings pairingLines lists for these dispositions, the named ones' own missions first. */
export function listedPairings(pairings: Map<string, Pairing>, named: Disposition[]): Pairing[] {
  const listed = matchups(named).flatMap(([a, b]) => [pairings.get(slot(a, b)), a === b ? undefined : pairings.get(slot(b, a))]).filter((p) => !!p);
  return [...listed.filter((p) => named.includes(p.side)), ...listed.filter((p) => !named.includes(p.side))];
}

/** A pairing's chunk cut down to what it says about the pairing: a layout page's text is only its measurements. */
export function pairingExcerpt(p: Pairing): { heading: string | null; text: string } {
  if (p.official) {
    return { heading: `${DISPOSITION_NAMES[p.side]} vs ${DISPOSITION_NAMES[p.vs]} layouts`, text: `Layout page headed: ${cleanHeading(p.row.heading)}` };
  }
  return { heading: p.row.heading, text: `Primary mission · ${DISPOSITION_NAMES[p.side]}\nvs ${DISPOSITION_NAMES[p.vs]}` };
}
