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
// Wahapedia's card for that disposition is from another mission deck, and is left out. So is a layout page naming such a
// mission, once a summary for that matchup as new as the page has one that is on the card.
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

/** Names compare as plain words: "Destroyer’s Wrath" is "destroyers wrath", "Take & Hold" is "take and hold". */
const norm = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/['’‘]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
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
  /** The mission's Rapid Ingress summary, which says how it scores (the same chunk when it isn't official). None when it names another opponent. */
  summary?: ChunkRow;
}

const slot = (side: Disposition, vs: Disposition) => `${side}|${vs}`;

/** "DESTROYER'S WRATH" → "Destroyer's Wrath". */
const titleCase = (s: string) =>
  s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, gap: string, c: string) => gap + c.toUpperCase()).replace(/\b(And|The|Of)\b/g, (w) => w.toLowerCase());

/** A Rapid Ingress primary mission's first chunk: whose mission it is, and against whom. */
function fromSummary(c: ChunkRow): { side: Disposition; vs: Disposition; mission: string } | null {
  if (c.category !== "rapid-ingress") return null;
  const m = /^Primary mission\s*·\s*(.+)\n\s*vs\s+(.+)$/im.exec(c.text);
  const side = m && byName.get(norm(m[1]!)), vs = m && byName.get(norm(m[2]!));
  // "Rapid Ingress summary: Locate and Deny (vs Priority Assets)"
  const mission = c.title.replace(/^Rapid Ingress summary:\s*/i, "").replace(/\s*\(.*$/, "").trim();
  return side && vs && mission ? { side, vs, mission } : null;
}

/** Wahapedia's transcription of a Force Disposition card: whose it is, and the missions on it. */
function fromCard(c: ChunkRow): { side: Disposition; missions: string[] } | null {
  const m = c.category === "wahapedia" ? /^Force Disposition Cards:\s*(.+)$/i.exec(c.heading ?? "") : null;
  const side = m && byName.get(norm(m[1]!));
  if (!side) return null;
  const missions = c.text.split("\n").map((l) => l.trim()).filter((l) => l && !/^(?:force disposition cards|player|opponent|mission)$/i.test(l));
  return { side, missions };
}

/** The main companion's only: "Warhammer Doubles - Event Companion" and its like are for their own kind of game. */
const isLayoutPage = (c: ChunkRow) =>
  c.category === "event-companions" && !/\s[-–]\s*event companion/i.test(c.title) && /\blayout [a-c]\b/i.test(c.heading ?? "");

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

/** Whether a layout page's heading has words that are no known mission, disposition or label: a mission from a newer deck, say. */
function namesUnknownMission(heading: string, known: Iterable<string>): boolean {
  // A long heading is cut off mid-word: "Priority Assets Reconn…".
  let rest = ` ${norm(heading.replace(/\S*…\s*$/, ""))} `;
  const words = [...known, ...byName.keys(), "force disposition mission", "layout a", "layout b", "layout c", "vs"];
  for (const w of words.sort((a, b) => b.length - a.length)) rest = rest.replaceAll(` ${w} `, "  ").replaceAll(` ${w} `, "  ");
  // What the cut left of a disposition's name isn't one either.
  return rest.split(" ").some((w) => w && ![...byName.keys()].some((d) => d.split(" ").includes(w)));
}

const newestFirst = (a: { row: ChunkRow }, b: { row: ChunkRow }) => (b.row.last_updated ?? "").localeCompare(a.row.last_updated ?? "");

/** The mission summaries among the rows, newest first. */
const readSummaries = (rows: ChunkRow[]) =>
  rows.flatMap((row) => { const s = fromSummary(row); return s ? [{ ...s, row }] : []; }).sort(newestFirst);

/** Every pairing the rows (Store.missionRows) support, by side and opponent. One that no source gives is left out. */
export function readPairings(rows: ChunkRow[]): Map<string, Pairing> {
  const summaries = readSummaries(rows);
  const cards = new Map(rows.flatMap((row) => { const c = fromCard(row); return c?.missions.length ? [[c.side, c.missions] as const] : []; }));
  /** Whether Wahapedia has the mission in its deck; true when it has no card to tell by. */
  const onCard = (side: Disposition, mission: string) => cards.get(side)?.some((m) => norm(m) === norm(mission)) ?? true;

  // Whose mission each is, and its name as written. Wahapedia's cards go last, so they win.
  const owner = new Map<string, Disposition>();
  const label = new Map<string, string>();
  for (const s of summaries) {
    if (label.has(norm(s.mission))) continue;
    owner.set(norm(s.mission), s.side);
    label.set(norm(s.mission), s.mission);
  }
  for (const [side, missions] of cards) {
    for (const m of missions) { owner.set(norm(m), side); if (!label.has(norm(m))) label.set(norm(m), titleCase(m)); }
  }

  const out = new Map<string, Pairing>();
  const placed = new Set<string>(); // each mission is for one opponent only
  // A page's mission that isn't on the card is from an older deck when a summary for the matchup that is as new as the
  // page has one that is. When the page is newer than any such summary, it is Wahapedia that is behind.
  const oldDeck = (side: Disposition, vs: Disposition, m: string, row: ChunkRow) =>
    !onCard(side, m) && summaries.some((s) => s.side === side && s.vs === vs && onCard(side, s.mission) && (s.row.last_updated ?? "") >= (row.last_updated ?? ""));
  // Official: a layout page names two missions, and each one's owner is the other's opponent. That needs no reading of
  // which name sits on which side of the page.
  for (const { row } of rows.filter(isLayoutPage).map((row) => ({ row })).sort(newestFirst)) {
    const found = missionsIn(row.heading!, owner.keys());
    if (found.length !== 2) continue; // a heading cut short, say
    const [a, b] = found as [string, string];
    const [sideA, sideB] = [owner.get(a)!, owner.get(b)!];
    if (sideA === sideB && a !== b) continue; // both can't be one disposition's: a mirror match shares its mission
    if (oldDeck(sideA, sideB, a, row) || oldDeck(sideB, sideA, b, row)) continue;
    // A newer page settled this matchup, or gave one of these missions to another.
    if (out.has(slot(sideA, sideB)) || placed.has(a) || placed.has(b)) continue;
    for (const [side, vs, m] of [[sideA, sideB, a], [sideB, sideA, b]] as const) {
      out.set(slot(side, vs), { side, vs, mission: label.get(m)!, row, official: true, summary: summaries.find((s) => norm(s.mission) === m && s.side === side && s.vs === vs)?.row });
      placed.add(m);
    }
  }
  for (const { side, vs, mission, row } of summaries) {
    if (!onCard(side, mission)) continue; // not in the deck Wahapedia has
    if (placed.has(norm(mission)) || out.has(slot(side, vs))) continue; // Games Workshop says who it is for
    out.set(slot(side, vs), { side, vs, mission, row, official: false, summary: row });
    placed.add(norm(mission));
  }
  return out;
}

/**
 * What is wrong with the pairings read from the live index: any missing, any mission given to two of them, any where the
 * newest summary disagrees with Games Workshop's page, any mission Wahapedia's card doesn't have, and any layout page
 * naming a mission neither site has. The page wins, but it may be from an older deck.
 */
export function checkPairings(rows: ChunkRow[]): string[] {
  const pairings = readPairings(rows);
  const name = (p: { side: Disposition; vs: Disposition }) => `${DISPOSITION_NAMES[p.side]} vs ${DISPOSITION_NAMES[p.vs]}`;
  const fails = ALL.flatMap((side) => ALL.filter((vs) => !pairings.has(slot(side, vs))).map((vs) => `No mission found for ${name({ side, vs })}`));
  const seen = new Map<string, Pairing>();
  for (const p of pairings.values()) {
    const other = seen.get(norm(p.mission));
    if (other) fails.push(`${name(p)} has the same mission as ${name(other)}`);
    seen.set(norm(p.mission), p);
    const card = rows.map(fromCard).find((c) => c?.side === p.side && c.missions.length);
    if (card && !card.missions.some((m) => norm(m) === norm(p.mission))) fails.push(`The mission for ${name(p)} isn't on Wahapedia's card`);
  }
  const summaries = readSummaries(rows);
  const known = new Set([...summaries.map((s) => norm(s.mission)), ...rows.flatMap((r) => fromCard(r)?.missions.map(norm) ?? [])]);
  for (const row of rows.filter(isLayoutPage)) {
    if (namesUnknownMission(row.heading!, known)) fails.push(`Event Companion page ${row.page} names a mission no other source has`);
  }
  for (const p of pairings.values()) {
    const own = summaries.filter((s) => s.side === p.side && s.vs === p.vs);
    const newest = own.filter((s) => s.row.last_updated === own[0]!.row.last_updated);
    if (newest.some((s) => norm(s.mission) !== norm(p.mission))) fails.push(`The newest summary for ${name(p)} names another mission than the source used`);
  }
  return fails;
}

/** A disposition's full name or an abbreviation that means nothing else, then the short forms that are everyday words too. */
const NAMED: [Disposition, RegExp, RegExp][] = [
  ["take-and-hold", /\b(?:take[\s-]*(?:and|&|n)[\s-]*hold|t&h|tnh)\b/i, /(?!)/],
  ["disruption", /\bdisruption\b/i, /\bdisrupt\b/i],
  ["purge-the-foe", /\b(?:purge[\s-]+the[\s-]+foe|ptf)\b/i, /\bpurge\b/i],
  ["priority-assets", /\bpriority[\s-]+assets?\b/i, /\bPA\b/],
  ["reconnaissance", /\breconnaissance\b/i, /\brecon\b/i],
];
const MISSION_WORD = /\b(?:missions?|primary(?!\s+(?:weapon|target|detachment|faction)s?\b)|primaries|match-?\s?ups?|pairings?|mirror)\b/i;
const FACING = /\b(?:play(?:s|ing)?|gets?|fac(?:e|es|ing)|against|into|vs|versus)\b/i;
/** After a name: a word for another rule, or a capitalised word that makes it a longer name ("Disruption Bombardment"). */
const RULE_WORD = /^\s+(?:stratagem|strat|ability|abilities|enhancement|detachment|rule|keyword)s?\b/i;
const LONGER_NAME = /^\s+(?!(?:And|Or|Into|Vs|Versus|Against|Play|Plays|Player|Players|Get|Gets|Face|Faces|Force|Disposition|Dispositions|Mission|Missions|Primary|Match|Matchup|Matchups|Pairing|Pairings|Mirror|Take|Disruption|Disrupt|Purge|Priority|Reconnaissance|Recon)\b)[A-Z][a-z]+/;

/** The question without the names in it that belong to another rule, going by what follows them. */
function withoutOtherRules(question: string, names: string[], after: RegExp[]): string {
  let out = question;
  for (const name of names) {
    // Names are plain words (see norm), so any punctuation may stand between or inside them.
    const re = new RegExp(`\\b${name.split(" ").map((w) => [...w].join("['’‘]?")).join("(?:[^\\p{L}\\p{N}]+)")}(?![\\p{L}\\p{N}])`, "giu");
    out = out.replace(re, (m, at: number, whole: string) => (after.some((re) => re.test(whole.slice(at + m.length))) ? "…" : m));
  }
  return out;
}

/**
 * The dispositions a question about their missions names, or null when it isn't one. It is when it names two, or one
 * with a word like mission, play or against; or none, but dispositions' missions or mission pairings, or a mission
 * itself ("When do I play Smoke and Mirrors?"), whose disposition then counts as named. "recon", "disrupt", "purge" and
 * "PA" are everyday words too, so they only count beside a full name or a word like mission, or two of them set against
 * each other ("Recon into Purge"). A name that is part of another rule's ("the Unstoppable Force stratagem") doesn't
 * count unless the question is plainly about missions, and a question about detachments needs a word like mission or against.
 */
export function pairingQuestion(asked: string, pairings: Map<string, Pairing>): Disposition[] | null {
  const sideOf = new Map([...pairings.values()].map((p) => [norm(p.mission), p.side]));
  const mission = MISSION_WORD.test(asked), facing = FACING.test(asked);
  const topic = mission || /\bdispositions?\b/i.test(asked);
  const play = /\bplay(?:s|ing)?\b/i.test(asked);
  // "Disruption Orks vs Priority Assets Necrons" names armies, not other rules.
  const armies = play || NAMED.filter(([, re]) => re.test(asked)).length > 1;
  const question = mission ? asked : withoutOtherRules(asked, [...sideOf.keys(), ...byName.keys()], armies ? [RULE_WORD] : [RULE_WORD, LONGER_NAME]);
  // "Purge and Secure" is Take and Hold's mission, and doesn't name Purge the Foe.
  const sides = withoutOtherRules(question, [...sideOf.keys()], [/^/]);
  const full = NAMED.filter(([, re]) => re.test(sides)).map(([d]) => d);
  const short = NAMED.filter(([d, , re]) => !full.includes(d) && re.test(sides)).map(([d]) => d);
  const mirror = NAMED.some(([, , re]) => new RegExp(`(?:${re.source})\\s+(?:vs\\.?|versus|into|against)\\s+(?:${re.source})`, re.flags).test(question));
  const shortCounts = full.length > 0 || topic || mirror || (short.length > 1 && facing);
  // "Sabotage" and "Punishment" are words like any other, unless the question is about missions.
  const owners = missionsIn(question, sideOf.keys()).filter((m) => topic || play || m.includes(" ")).map((m) => sideOf.get(m)!);
  const named = [...new Set([...full, ...(shortCounts ? short : []), ...owners])];
  if (/\bdetachments?\b/i.test(asked) && !mission && !facing) return null;
  if (named.length) return named.length > 1 || owners.length || topic || facing ? named : null;
  return /\bdispositions?\b/i.test(question) && mission || /\b(?:missions?|primary|primaries)\b/i.test(question) && /\b(?:pairings?|match-?\s?ups?)\b/i.test(question) ? [] : null;
}

/** Whether the question names a disposition as the one faced: "What do I play against Priority Assets?" */
export function facesNamed(question: string): boolean {
  return NAMED.some(([, full, short]) =>
    [full, short].some((re) => new RegExp(`\\b(?:against|into|vs\\.?|versus|fac(?:e|es|ing)|opponent(?:['’]s| is| has| plays| playing| is playing)?)\\s+(?:(?:an?|the)\\s+)?(?:${re.source})`, re.flags).test(question)));
}

/**
 * Whether a pairing is what the question asks about: the missions of the one disposition it names, or those played
 * against it when it is the one faced, or of two it names against each other.
 */
export function askedAbout(p: Pairing, named: Disposition[], faced = false): boolean {
  if (named.length === 1) return (faced ? p.vs : p.side) === named[0];
  return p.side !== p.vs && named.includes(p.side) && named.includes(p.vs);
}

/** One line for each of the 15 matchups, with what `cite` gives after each mission. A pairing no source gives says so. */
export function pairingLines(pairings: Map<string, Pairing>, cite: (p: Pairing) => string = () => ""): string[] {
  const mission = (side: Disposition, vs: Disposition) => {
    const p = pairings.get(slot(side, vs));
    return p ? `${p.mission}${cite(p)}` : "not known";
  };
  return ALL.flatMap((a, i) => ALL.slice(i).map((b) => {
    const [x, y] = [DISPOSITION_NAMES[a], DISPOSITION_NAMES[b]];
    return a === b
      ? `${x} vs ${x}, both players: ${mission(a, a)}`
      : `${x} vs ${y}: the ${x} player plays ${mission(a, b)}; the ${y} player plays ${mission(b, a)}`;
  }));
}

/** A pairing's chunk cut down to what it says about the pairing: a layout page's text is only its measurements. */
export function pairingExcerpt(p: Pairing): { heading: string | null; text: string } {
  if (p.official) {
    return { heading: `${DISPOSITION_NAMES[p.side]} vs ${DISPOSITION_NAMES[p.vs]} layouts`, text: `Layout page headed: ${cleanHeading(p.row.heading)}` };
  }
  return { heading: p.row.heading, text: `Primary mission · ${DISPOSITION_NAMES[p.side]}\nvs ${DISPOSITION_NAMES[p.vs]}` };
}
