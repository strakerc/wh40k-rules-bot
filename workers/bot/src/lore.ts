// Background lore: the four Chaos Gods and the setting's best-known feuds, summarised in our own words from the
// Warhammer 40k Fandom wiki (warhammer40k.fandom.com). Flavour only, never rules: answers get the entries that fit
// a question in a <lore> block that Claude is told can never decide or change a ruling, and the announcer gets the
// jabs to tease members about the armies they play. Lore slang (Mon-keigh, Blood God) is in glossaryData.ts.
//
// Fixes go through a normal PR.

import { Glossary } from "./glossary";

export const WIKI = "https://warhammer40k.fandom.com/wiki/";

export interface LoreEntry {
  id: string;
  title: string;
  /** For answers: two or three plain sentences in our own words. */
  text: string;
  /** For the announcer: one short, friendly jab. */
  jab: string;
  /** The wiki page it was summarised from. */
  page: string;
  /**
   * Who it is about, as faction keys from glossaryData.ts or "god:<name>". A feud has two sides; a god or an
   * overview has one. Chaos Daemons serve all four gods, so they are on the overview's side only: not one god's,
   * and not either side of the gods' feuds.
   */
  sides: string[][];
  /** Names that bring it into an answer on their own (a battle, an epithet), matched as whole words. */
  triggers?: string[];
}

const KHORNE = "god:khorne";
const TZEENTCH = "god:tzeentch";
const NURGLE = "god:nurgle";
const SLAANESH = "god:slaanesh";

/** Each god's names. Naming one only says which god a question is about: on their own they don't bring in lore. */
const GOD_NAMES: [string, string[]][] = [
  [KHORNE, ["Khorne", "Khornate", "Blood God"]],
  [TZEENTCH, ["Tzeentch", "Tzeentchian", "Changer of Ways", "Architect of Fate"]],
  [NURGLE, ["Nurgle", "Nurglite", "Plague God"]],
  [SLAANESH, ["Slaanesh", "Slaaneshi", "Dark Prince", "Prince of Pleasure", "She Who Thirsts"]],
];

export const LORE: LoreEntry[] = [
  {
    id: "chaos-gods",
    title: "The Chaos Gods",
    text: "Four great Chaos Gods live in the Warp, made and fed by mortal emotion: Khorne (rage and slaughter), Tzeentch (change, ambition and sorcery), Nurgle (disease, decay and grim endurance) and Slaanesh (excess and perfection). They compete in an endless Great Game and only rarely act together. The two deepest feuds are Khorne against Slaanesh and Nurgle against Tzeentch.",
    jab: "four gods who agree on nothing except that everyone else should suffer",
    page: "Chaos_Gods",
    sides: [[KHORNE, TZEENTCH, NURGLE, SLAANESH, "chaos-daemons"]],
    triggers: ["Chaos Gods", "Ruinous Powers", "Dark Gods", "Great Game"],
  },
  {
    id: "khorne",
    title: "Khorne",
    text: "Khorne, the Blood God, is the oldest and strongest Chaos God: war, rage and killing, but also a brutal sense of martial honour. Khorne wants blood and skulls, not suffering, and has no time for sorcery or scheming. The World Eaters, Khorne Berzerkers, Bloodletters and Bloodthirsters are his.",
    jab: "Khorne cares where the blood comes from, not whose it is",
    page: "Khorne",
    sides: [[KHORNE, "world-eaters"]],
    triggers: ["Blood God"],
  },
  {
    id: "tzeentch",
    title: "Tzeentch",
    text: "Tzeentch, the Changer of Ways, is the Chaos God of change, ambition, sorcery and endless plots, and feeds on hope. Every scheme is said to be part of a bigger one, and Tzeentch is usually the one who brokers the rare times the gods work together. The Thousand Sons, Pink and Blue Horrors and Lords of Change are his.",
    jab: "everything went just as Tzeentch planned, including this",
    page: "Tzeentch",
    sides: [[TZEENTCH, "thousand-sons"]],
    triggers: ["Changer of Ways", "Architect of Fate"],
  },
  {
    id: "nurgle",
    title: "Nurgle",
    text: "Nurgle, Grandfather Nurgle or the Plague God, is the Chaos God of disease, decay and rebirth, and feeds on despair. He dotes on his followers like a rotting grandparent, and his gifts let them shrug off pain. The Death Guard, Plaguebearers and Great Unclean Ones are his.",
    jab: "Grandfather Nurgle loves everyone, which is the problem",
    page: "Nurgle",
    sides: [[NURGLE, "death-guard"]],
    triggers: ["Plague God", "Grandfather Nurgle", "Papa Nurgle", "Grandpa Nurgle"],
  },
  {
    id: "slaanesh",
    title: "Slaanesh",
    text: "Slaanesh, the Dark Prince (She Who Thirsts to the Aeldari), is the youngest Chaos God: pleasure, pain, excess and the pursuit of perfection. Slaanesh was born from the decadence of the ancient Aeldari empire. The Emperor's Children, Daemonettes and Keepers of Secrets are its own.",
    jab: "Slaanesh wants it perfect, and then a bit more than perfect",
    page: "Slaanesh",
    sides: [[SLAANESH, "emperors-children"]],
    triggers: ["Dark Prince", "Prince of Pleasure", "She Who Thirsts"],
  },
  {
    id: "khorne-slaanesh",
    title: "Khorne vs Slaanesh",
    text: "Khorne hates Slaanesh above every other being: honest slaughter against self-indulgent excess. Their daemons attack each other on sight and their mortal followers are just as keen, while Slaanesh enjoys tempting Khorne's own warriors astray through their bloodlust.",
    jab: "World Eaters think Emperor's Children are too busy admiring themselves to fight; Emperor's Children think World Eaters have no taste",
    page: "Khorne",
    sides: [[KHORNE, "world-eaters"], [SLAANESH, "emperors-children"]],
  },
  {
    id: "nurgle-tzeentch",
    title: "Nurgle vs Tzeentch",
    text: "Nurgle and Tzeentch are opposites: decay, stagnation and despair against change, progress and hope. Tzeentch's elaborate schemes keep rotting under Nurgle's influence, and their followers fight each other as often as they fight the Imperium.",
    jab: "Tzeentch had a brilliant plan for the Death Guard; it went mouldy",
    page: "Tzeentch",
    sides: [[NURGLE, "death-guard"], [TZEENTCH, "thousand-sons"]],
  },
  {
    id: "prospero",
    title: "Thousand Sons vs Space Wolves",
    text: "Early in the Horus Heresy the Space Wolves were sent to bring Magnus and the Thousand Sons to Terra for breaking the Emperor's ban on sorcery. Misled by Horus, Leman Russ burned their homeworld Prospero instead and broke Magnus in a duel. The Thousand Sons have never forgiven the Space Puppies, and the Wolves still think the sorcerers had it coming.",
    jab: "Prospero is still a sore subject, so don't bring marshmallows",
    page: "Battle_of_Prospero",
    sides: [["thousand-sons", TZEENTCH], ["space-wolves"]],
    triggers: ["Prospero"],
  },
  {
    id: "calth",
    title: "Ultramarines vs Word Bearers",
    text: "Lorgar's hatred of Guilliman goes back to the Emperor having the Ultramarines raze Monarchia, the city the Word Bearers built to worship him, and making the Word Bearers kneel in its ashes. Early in the Horus Heresy the Word Bearers ambushed the Ultramarines at Calth and wrecked the planet; the Ultramarines held on anyway, and missed the Siege of Terra because of it.",
    jab: "the Word Bearers are still upset about Monarchia, and the Ultramarines filed a report about it",
    page: "Battle_of_Calth",
    sides: [["ultramarines"], ["word-bearers"]],
    triggers: ["Calth", "Monarchia"],
  },
  {
    id: "isstvan",
    title: "Night Lords vs Raven Guard",
    text: "Two Legions that fight from the shadows for opposite reasons: Corax of the Raven Guard was a liberator, Konrad Curze of the Night Lords rules by terror. At the Drop Site Massacre on Isstvan V the Night Lords helped butcher the Raven Guard, and Curze beat Corax in a duel; Corax only escaped by flying away on his jump pack.",
    jab: "both of them think the other one copied the black paint scheme",
    page: "Night_Lords",
    sides: [["night-lords"], ["raven-guard"]],
    triggers: ["Isstvan", "Istvaan", "Drop Site Massacre"],
  },
  {
    id: "fall-of-the-aeldari",
    title: "Aeldari vs Slaanesh",
    text: "The ancient Aeldari's own decadence gave birth to Slaanesh, whose first breath swallowed most of their race and their gods. She Who Thirsts still waits to claim every Aeldari soul at death, so the Asuryani carry spirit stones and the Drukhari feed on others' suffering to keep it away.",
    jab: "Slaanesh is literally waiting for the Aeldari to die, which explains why they move so fast",
    page: "Fall_of_the_Aeldari",
    sides: [["aeldari", "drukhari"], [SLAANESH, "emperors-children"]],
    triggers: ["Fall of the Aeldari", "Fall of the Eldar"],
  },
  {
    id: "iron-warriors-fists",
    title: "Iron Warriors vs Imperial Fists",
    text: "Perturabo's Iron Warriors break sieges and Rogal Dorn's Imperial Fists build the defences nobody can break, so the two Legions were bitter rivals long before the Heresy. Perturabo resented Dorn's praise, and the Iron Warriors turned traitor still wanting to prove their walls-down way of war was better.",
    jab: "the Iron Warriors have been trying to knock down an Imperial Fists wall for ten thousand years",
    page: "Iron_Warriors",
    sides: [["iron-warriors"], ["imperial-fists"]],
  },
  {
    id: "ferrus-fulgrim",
    title: "Iron Hands vs Emperor's Children",
    text: "Ferrus Manus and Fulgrim were once close friends. At the Drop Site Massacre on Isstvan V Fulgrim beheaded him with a daemon sword, a step on his road to becoming a Daemon Prince of Slaanesh, and the leaderless Iron Hands have hated the Emperor's Children ever since.",
    jab: "the Iron Hands swapped their feelings for bionics, except the grudge against the Emperor's Children",
    page: "Ferrus_Manus",
    sides: [["iron-hands"], ["emperors-children", SLAANESH]],
    triggers: ["Isstvan", "Istvaan", "Drop Site Massacre"],
  },
  {
    id: "dulan",
    title: "Space Wolves vs Dark Angels",
    text: "On the world of Dulan, Lion El'Jonson took the head of a ruler who had insulted Leman Russ before Russ could. Russ punched him, they fought for a day, Russ laughed at how silly it was, and the Lion knocked him out for laughing. Their Legions have been friends and rivals ever since.",
    jab: "the Wolves and the Dark Angels still settle things with a punch and a grudge",
    page: "Space_Wolves",
    sides: [["space-wolves"], ["dark-angels"]],
    triggers: ["Dulan"],
  },
];

/**
 * Phrasings that only ask about the story. Not "enemy" (nearly every rules question has an enemy unit in it), not
 * "background", and "hate" or "fear" only in a why-question: "I hate how this rule works" is a rules question.
 * "Lore" only as the story ("the lore of", "in the lore", "Night Lords lore?"), not "which lore can my sorcerer pick".
 */
// "Nemesis" only as an enemy ("the Iron Warriors' nemesis"): it is also Grey Knights wargear (Nemesis Dreadknight).
const STORY_CUE = /\b(?:fluff|rival(?:s|ry|ries)?|arch-?enem(?:y|ies)|arch-?nemes[ie]s|feuds?|beef)\b|['’]s?\s+nemes[ie]s\b|\bnemes[ie]s\s+of\b|\b(?:the|in|their|its)\s+lore\b|\blore\s+(?:of|behind|between|for|about)\b|\blore\s*[?.!]*\s*$|\bwhy\b[^?]{0,200}?\b(?:hate[sd]?|fears?|feared)\b/i;
/**
 * Words that ask about the story as often as about the rules ("the history of this FAQ", "what's the story with
 * this rule", Leagues of Votann grudges): enough to hear a god the question names, never enough for an army alone.
 */
const MAYBE_STORY_CUE = /\b(?:lore|story|stories|history|hatred|grudges?|tell me about)\b/i;

/** Most lore given to one answer, so it can never crowd the rules out. */
export const MAX_LORE = 3;

function phrase(words: string[]): RegExp {
  const body = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, "iu");
}

const GODS = GOD_NAMES.map(([key, names]) => ({ key, re: new RegExp(phrase(names).source, "giu") }));
const TRIGGERS = new Map(LORE.filter((e) => e.triggers?.length).map((e) => [e.id, new RegExp(phrase(e.triggers!).source, "giu")]));

/**
 * The god's name is part of a unit, rule or keyword: "Mark of Khorne", "Bloodletters of the Blood God",
 * "Khorne Berzerkers", "a KHORNE unit". Those are about the rules, not the god.
 */
function inName(text: string, start: number, end: number): boolean {
  const rest = text.slice(end);
  return RULE_BEFORE.test(text.slice(0, start)) || RULE_AFTER.test(rest) || NAMED_POSSESSIVE.test(rest);
}
// Known rule and unit names only, in any case, so "the lore of Khorne" and "followers of Nurgle" still name the god.
const RULE_BEFORE = /(?<![\p{L}\p{N}])(?:mark|icon|blessings?|gifts?|favou?red|heralds?|daemon\s+princes?|exalted\s+champions?|bloodletters|bloodcrushers|flesh\s+hounds|horrors|flamers|screamers|plaguebearers|nurglings|plague\s+drones|daemonettes|seekers|fiends|beasts|bloodthirsters?|lords?\s+of\s+change|great\s+unclean\s+ones?|keepers?\s+of\s+secrets|lords?\s+of\s+skulls|(?:burning\s+|seeker\s+|exalted\s+)?chariots?)\s+of\s+(?:the\s+)?$/iu;
// Not "Khorne Daemons": "why do Khorne Daemons hate Slaanesh Daemons?" asks about the gods.
const RULE_AFTER = /^(?:['’]s)?\s+(?:berzerkers?|lords?\s+of\s+skulls|daemon\s+princes?|juggernauts?|chosen|legionaries|terminators?|possessed|sorcerers?|helbrutes?|defilers?|units?|models?|keywords?|characters?|detachments?|gifts?|blessings?|boons?|legions?|champions?|favou?r|icons?|marks?)(?![\p{L}\p{N}])/iu;
// A capitalised name after a possessive: "Nurgle's Gift", "Khorne's Bloodthirsters" (not "Khorne's followers").
const NAMED_POSSESSIVE = /^['’]s\s+\p{Lu}/u;

function named(re: RegExp, text: string): boolean {
  return [...text.matchAll(re)].some((m) => !inName(text, m.index, m.index + m[0].length));
}

/** The armies a piece of text names, as the keys lore entries use. */
function armiesIn(text: string, glossary: Glossary): Set<string> {
  return new Set(glossary.factionsIn(text).map((f) => f.key));
}

/**
 * The lore that fits a question, most fitting first: entries the question names outright (Prospero, the Blood God),
 * feuds whose both armies it names, and, when it asks about the story, anything about a god (or, asked plainly, an
 * army) it names. Gods count only in a question about the story: in rules questions their names are mostly units
 * and keywords. A plain rules question about one army gets none.
 */
export function loreFor(question: string, glossary: Glossary = Glossary.builtin, opts: { story?: boolean } = {}): LoreEntry[] {
  // /lore is only ever asked about the story, so it needn't say so.
  const story = opts.story || STORY_CUE.test(question);
  const maybe = story || MAYBE_STORY_CUE.test(question);
  const armies = armiesIn(question, glossary);
  const gods = new Set(maybe ? GODS.filter((g) => named(g.re, question)).map((g) => g.key) : []);
  const keys = new Set([...armies, ...gods]);
  // What the question asks the story of: any army or god it names, or only the gods when it might be about rules.
  const asked = story ? keys : gods;
  return LORE.flatMap((e, order) => {
    const sidesHit = e.sides.filter((s) => s.some((k) => keys.has(k))).length;
    const outright = TRIGGERS.has(e.id) && named(TRIGGERS.get(e.id)!, question);
    const feud = e.sides.length > 1 && sidesHit === e.sides.length;
    const about = e.sides.some((s) => s.some((k) => asked.has(k)));
    if (!outright && !feud && !about) return [];
    // On a tie the narrower entry first: "the lore of Khorne" wants Khorne before the overview of all four gods.
    return [{ e, score: (outright ? 4 : 0) + (feud ? 2 : 0) + sidesHit, width: e.sides.flat().length, order }];
  })
    .sort((a, b) => b.score - a.score || a.width - b.width || a.order - b.order)
    .slice(0, MAX_LORE)
    .map((x) => x.e);
}

export function loreUrl(e: LoreEntry): string {
  return `${WIKI}${e.page}`;
}

/** A member of the announcement's cast and the armies they play (comma-separated, as on the roster). */
export interface LoreCast {
  name: string;
  armies?: string | null;
}

/** Most lore lines in one announcement prompt. */
const MAX_JABS = 5;

/**
 * For the announcer: the feuds and gods tied to the armies the cast plays, feuds with both sides in the cast
 * first. Only the bot's own lines, never member-written text.
 */
export function loreJabs(cast: LoreCast[]): string[] {
  // Each side lists its god's legion too, so a World Eaters player is on Khorne's side.
  const playing = cast.map((c) => armiesIn(c.armies ?? "", Glossary.builtin));
  const lines = LORE.flatMap((e, order) => {
    const players = e.sides.map((s) => new Set(playing.flatMap((keys, i) => (s.some((k) => keys.has(k)) ? [i] : []))));
    if (!players.some((p) => p.size)) return [];
    // Both sides are in the cast only when different people play them.
    const both = e.sides.length > 1 && players.every((p) => p.size) && new Set(players.flatMap((p) => [...p])).size > 1;
    return [{ line: `- ${e.title}: ${e.jab}${both ? " (both sides are in the cast)" : ""}`, both, feud: e.sides.length > 1, order }];
  });
  return lines
    .sort((a, b) => Number(b.both) - Number(a.both) || Number(b.feud) - Number(a.feud) || a.order - b.order)
    .slice(0, MAX_JABS)
    .map((l) => l.line);
}
