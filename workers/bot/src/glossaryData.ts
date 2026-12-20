// The bot's built-in dictionary of Warhammer 40,000 shorthand: army acronyms and nicknames, unit abbreviations
// within each army, and general game terms. Also a few good-natured community jokes about each army, which the
// announcer may use to tease members who play it.
//
// Fixes go through a normal PR. Members add their own terms with /glossary add (see glossary.ts).

export interface Faction {
  key: string;
  name: string;
  /** A chapter or sub-faction's main army, e.g. Blood Angels → Space Marines. */
  parent?: string;
  /** Full names (and their usual spellings) that show a question is about this army. Matched, never expanded. */
  names: string[];
  /** Well-worn, good-natured community jokes about the army. Only for the announcer, never for rulings. */
  lore?: string[];
}

export const FACTIONS: Faction[] = [
  {
    key: "space-marines", name: "Space Marines", names: ["Space Marines", "Space Marine", "Adeptus Astartes", "Astartes"],
    lore: [
      "always first in line for the newest models",
      "And They Shall Know No Fear, mostly because they never read the points changes",
      "a brand new kind of Intercessor every few months",
    ],
  },
  {
    key: "ultramarines", name: "Ultramarines", parent: "space-marines", names: ["Ultramarines", "Ultramarine"],
    lore: [
      "do everything by the Codex Astartes, including, probably, breakfast",
      "the Smurfs: blue, numerous and very pleased with themselves",
      "their Primarch came back from the dead and immediately started on paperwork",
    ],
  },
  {
    key: "blood-angels", name: "Blood Angels", parent: "space-marines", names: ["Blood Angels", "Blood Angel"],
    lore: ["beautiful, tragic and a little bit thirsty", "jump packs first, questions never"],
  },
  {
    key: "dark-angels", name: "Dark Angels", parent: "space-marines", names: ["Dark Angels", "Dark Angel"],
    lore: ["have absolutely no secrets, so please stop asking about the Fallen", "robes over power armour, for reasons they won't explain"],
  },
  {
    key: "space-wolves", name: "Space Wolves", parent: "space-marines", names: ["Space Wolves", "Space Wolf"],
    lore: ["Vikings in space who ride giant wolves", "more beard than codex"],
  },
  {
    key: "black-templars", name: "Black Templars", parent: "space-marines", names: ["Black Templars", "Black Templar"],
    lore: ["will charge at anything while shouting about the Emperor", "a crusade is just a long walk to a fight"],
  },
  {
    key: "deathwatch", name: "Deathwatch", parent: "space-marines", names: ["Deathwatch"],
    lore: ["every squad is a different chapter's shoulder pad collection"],
  },
  { key: "imperial-fists", name: "Imperial Fists", parent: "space-marines", names: ["Imperial Fists", "Imperial Fist"], lore: ["will build a wall around anything, including the problem"] },
  { key: "iron-hands", name: "Iron Hands", parent: "space-marines", names: ["Iron Hands"], lore: ["the flesh is weak, so they keep swapping it for spare parts"] },
  { key: "raven-guard", name: "Raven Guard", parent: "space-marines", names: ["Raven Guard"], lore: ["space ninjas who are very proud nobody saw them"] },
  { key: "salamanders", name: "Salamanders", parent: "space-marines", names: ["Salamanders", "Salamander"], lore: ["the nice Space Marines: they actually care about civilians", "solve most problems with a flamer and a forge"] },
  { key: "white-scars", name: "White Scars", parent: "space-marines", names: ["White Scars"], lore: ["go fast first, ask where they are later"] },
  {
    key: "grey-knights", name: "Grey Knights", names: ["Grey Knights", "Grey Knight"],
    lore: ["psychic daemon hunters who teleport everywhere", "every one of them is pure of heart, and very sure about it"],
  },
  {
    key: "adepta-sororitas", name: "Adepta Sororitas", names: ["Adepta Sororitas", "Sororitas", "Sisters of Battle", "Battle Sisters"],
    lore: ["faith, fury and setting absolutely everything on fire", "pray for a miracle, then roll it"],
  },
  {
    key: "adeptus-custodes", name: "Adeptus Custodes", names: ["Adeptus Custodes", "Custodes", "Custodian", "Custodians"],
    lore: [
      "the golden boys: every model costs a car payment",
      "spent ten thousand years guarding one very important chair",
      "always accused of being overpowered, always say they're fine",
    ],
  },
  {
    key: "adeptus-mechanicus", name: "Adeptus Mechanicus", names: ["Adeptus Mechanicus", "Mechanicus", "Skitarii"],
    lore: ["love machines more than people and say so in binary", "keep replacing themselves with toasters for the Omnissiah"],
  },
  {
    key: "astra-militarum", name: "Astra Militarum", names: ["Astra Militarum", "Imperial Guard", "Militarum"],
    lore: ["guardsmen die by the thousand and the tanks don't care", "armed with what everyone calls a flashlight", "a Commissar keeps morale high, one way or another"],
  },
  {
    key: "imperial-knights", name: "Imperial Knights", names: ["Imperial Knights", "Imperial Knight", "Questor Imperialis"],
    lore: ["noble houses of giant stompy robots", "a whole army in five models, and still running out of table"],
  },
  { key: "agents-of-the-imperium", name: "Agents of the Imperium", names: ["Agents of the Imperium", "Imperial Agents", "Inquisition"], lore: ["when the Inquisitor shows up, everyone is suddenly very busy"] },
  {
    key: "chaos-space-marines", name: "Chaos Space Marines", names: ["Chaos Space Marines", "Chaos Space Marine", "Heretic Astartes", "Chaos Marines"],
    lore: ["the spiky marines: they turned on the Emperor and kept the armour", "Abaddon is still working on that Black Crusade"],
  },
  // Traitor Legions played as Chaos Space Marines: named so their questions and rivalries are recognised.
  { key: "black-legion", name: "Black Legion", parent: "chaos-space-marines", names: ["Black Legion"], lore: ["Abaddon's lot: thirteen Black Crusades and counting"] },
  { key: "night-lords", name: "Night Lords", parent: "chaos-space-marines", names: ["Night Lords", "Night Lord"], lore: ["terror tactics, bat wings and a lot of screaming over the vox"] },
  { key: "word-bearers", name: "Word Bearers", parent: "chaos-space-marines", names: ["Word Bearers", "Word Bearer"], lore: ["the original zealots: they found religion and never shut up about it"] },
  { key: "iron-warriors", name: "Iron Warriors", parent: "chaos-space-marines", names: ["Iron Warriors", "Iron Warrior"], lore: ["siege engineers who still haven't got over the Imperial Fists' walls"] },
  { key: "alpha-legion", name: "Alpha Legion", parent: "chaos-space-marines", names: ["Alpha Legion"], lore: ["every single one of them claims to be Alpharius"] },
  {
    key: "death-guard", name: "Death Guard", names: ["Death Guard"],
    lore: ["Grandfather Nurgle loves them, flies and all", "slow, smelly and impossible to kill"],
  },
  {
    key: "thousand-sons", name: "Thousand Sons", names: ["Thousand Sons"],
    lore: ["Magnus made one tiny mistake, and then several more", "the Rubric Marines are mostly dust and good intentions"],
  },
  {
    key: "world-eaters", name: "World Eaters", names: ["World Eaters", "World Eater"],
    lore: ["blood for the Blood God, and they will not stop saying it", "shooting is for people who can't reach"],
  },
  { key: "emperors-children", name: "Emperor's Children", names: ["Emperor's Children"], lore: ["perfection, excess and the loudest music in the galaxy"] },
  {
    key: "chaos-daemons", name: "Chaos Daemons", names: ["Chaos Daemons", "Daemons"],
    lore: ["four gods, four colour schemes, zero chill", "Tzeentch says it was all just as planned"],
  },
  { key: "chaos-knights", name: "Chaos Knights", names: ["Chaos Knights", "Chaos Knight"], lore: ["evil stompy robots with very bad dogs"] },
  {
    key: "aeldari", name: "Aeldari", names: ["Aeldari", "Asuryani", "Craftworld Aeldari", "Harlequins", "Ynnari"],
    lore: ["space elves who saw this coming ten thousand years ago", "fragile, fast and very smug about both"],
  },
  { key: "drukhari", name: "Drukhari", names: ["Drukhari"], lore: ["edgy space pirates on very spiky boats"] },
  {
    key: "necrons", name: "Necrons", names: ["Necrons", "Necron"],
    lore: ["space skeletons who just stand back up", "napped for sixty million years and woke up grumpy", "Trazyn wants your army for his museum"],
  },
  {
    key: "orks", name: "Orks", names: ["Orks", "Ork"],
    lore: ["red ones go fasta", "more dakka solves everything", "it works because they believe it works"],
  },
  {
    key: "tau-empire", name: "T'au Empire", names: ["T'au Empire", "Tau Empire", "T'au"],
    lore: ["for the Greater Good, which is mostly shooting", "terrified of anything with a sword", "anime mecha battlesuits"],
  },
  {
    key: "tyranids", name: "Tyranids", names: ["Tyranids", "Tyranid"],
    lore: ["the Great Devourer eats the galaxy one planet at a time", "they will never finish painting all those gaunts"],
  },
  {
    key: "genestealer-cults", name: "Genestealer Cults", names: ["Genestealer Cults", "Genestealer Cult"],
    lore: ["a lovely mining family with an uncle who has an extra arm", "they've been hiding under your table the whole game"],
  },
  {
    key: "leagues-of-votann", name: "Leagues of Votann", names: ["Leagues of Votann", "Votann"],
    lore: ["space dwarves who keep a grudge ledger", "the Squats came back, and they remember who said they wouldn't"],
  },
];

/**
 * What /glossary lookup says for an army name that means more than the one army. Names are only ever matched in
 * questions, never spelled out, so this is for lookups alone. Keyed by the lower-case name.
 */
export const NAME_MEANINGS: Record<string, string> = {
  "heretic astartes": "traitor Space Marines: Chaos Space Marines, and the Faction keyword Death Guard, Thousand Sons, World Eaters and Emperor's Children units share",
};

/** What a term is, so Claude and members can tell an army from a unit or a rules term. */
export type TermKind = "army" | "unit" | "character" | "rule" | "gear" | "lore";

/** [term, meaning]. Terms that are also everyday English words (we, as, if) only match as written, in capitals. */
export type Row = [term: string, meaning: string];

export interface Group {
  kind: TermKind;
  /** The army or armies the terms belong to; empty for general game terms. */
  factions: string[];
  rows: Row[];
}

const MARINE_LIKE = ["space-marines", "chaos-space-marines", "grey-knights", "death-guard", "thousand-sons", "world-eaters", "emperors-children"];
const DAEMON_PRINCES = ["chaos-daemons", "chaos-space-marines", "death-guard", "thousand-sons", "world-eaters", "emperors-children"];

const army = (key: string, rows: Row[]): Group => ({ kind: "army", factions: [key], rows });
const units = (factions: string | string[], rows: Row[]): Group => ({ kind: "unit", factions: [factions].flat(), rows });
const characters = (factions: string | string[], rows: Row[]): Group => ({ kind: "character", factions: [factions].flat(), rows });

export const GROUPS: Group[] = [
  // ---- Armies: acronyms and nicknames ----
  army("space-marines", [
    ["SM", "Space Marines"], ["Loyalists", "Space Marines (loyalist)"], ["Vanilla Marines", "Space Marines (no chapter supplement)"],
    ["Emperor's Finest", "Space Marines"], ["Angels of Death", "Space Marines"],
  ]),
  army("ultramarines", [["UM", "Ultramarines"], ["Smurf", "Ultramarines"], ["Smurfs", "Ultramarines"]]),
  army("blood-angels", [["BA", "Blood Angels"]]),
  army("dark-angels", [["DA", "Dark Angels"]]),
  army("space-wolves", [["SW", "Space Wolves"], ["SWolves", "Space Wolves"], ["Space Puppies", "Space Wolves"], ["Space Pups", "Space Wolves"]]),
  army("black-templars", [["BT", "Black Templars"], ["Templars", "Black Templars"]]),
  army("deathwatch", [["DW", "Deathwatch"]]),
  army("imperial-fists", [["IF", "Imperial Fists"]]),
  army("iron-hands", [["IH", "Iron Hands"]]),
  army("raven-guard", [["RG", "Raven Guard"]]),
  army("salamanders", [["Sallies", "Salamanders"]]),
  army("white-scars", [["WS", "White Scars"]]),
  army("grey-knights", [["GK", "Grey Knights"]]),
  army("adepta-sororitas", [["SoB", "Adepta Sororitas (Sisters of Battle)"], ["AS", "Adepta Sororitas"], ["Sisters", "Adepta Sororitas (Sisters of Battle)"]]),
  army("adeptus-custodes", [["AC", "Adeptus Custodes"], ["Custard", "Adeptus Custodes"], ["Custards", "Adeptus Custodes"], ["Golden Boys", "Adeptus Custodes"]]),
  army("adeptus-mechanicus", [["Ad Mech", "Adeptus Mechanicus"], ["AdMech", "Adeptus Mechanicus"]]),
  army("astra-militarum", [["AM", "Astra Militarum"], ["IG", "Astra Militarum (Imperial Guard)"], ["Guardsmen", "Astra Militarum infantry"]]),
  army("imperial-knights", [["IK", "Imperial Knights"]]),
  army("agents-of-the-imperium", [["AoI", "Agents of the Imperium"]]),
  // "Heretic Astartes" is one of Chaos Space Marines' names, not shorthand: it is also the Faction keyword Death Guard,
  // Thousand Sons, World Eaters and Emperor's Children units share, so spelling it out as one army would mislead.
  army("chaos-space-marines", [["CSM", "Chaos Space Marines"], ["Spiky Marines", "Chaos Space Marines"], ["Spikey Marines", "Chaos Space Marines"]]),
  army("death-guard", [["DG", "Death Guard"]]),
  army("thousand-sons", [["TS", "Thousand Sons"], ["TSons", "Thousand Sons"], ["1KSons", "Thousand Sons"], ["1K Sons", "Thousand Sons"]]),
  army("world-eaters", [["WE", "World Eaters"]]),
  army("emperors-children", [["EC", "Emperor's Children"]]),
  army("chaos-daemons", [["CD", "Chaos Daemons"]]),
  army("chaos-knights", [["CK", "Chaos Knights"]]),
  army("aeldari", [["Eldar", "Aeldari"], ["Craftworlds", "Aeldari"], ["Space Elves", "Aeldari"], ["Space Elf", "Aeldari"], ["Harlies", "Harlequins (Aeldari)"], ["Harlie", "Harlequins (Aeldari)"]]),
  army("drukhari", [["DE", "Drukhari (Dark Eldar)"], ["Dark Eldar", "Drukhari"], ["Dark Elves", "Drukhari"]]),
  army("necrons", [["Crons", "Necrons"], ["Space Skeletons", "Necrons"]]),
  army("orks", [["Greenskins", "Orks"], ["Orcs", "Orks"]]),
  army("tau-empire", [["Tau", "T'au Empire"]]),
  army("tyranids", [["Nids", "Tyranids"], ["Bugs", "Tyranids"], ["Great Devourer", "Tyranids"]]),
  army("genestealer-cults", [["GSC", "Genestealer Cults"]]),
  army("leagues-of-votann", [["LoV", "Leagues of Votann"], ["Squats", "Leagues of Votann"], ["Space Dwarves", "Leagues of Votann"], ["Space Dwarfs", "Leagues of Votann"]]),

  // ---- Units and characters shared by several armies ----
  units(MARINE_LIKE, [["Termies", "Terminators"], ["Termis", "Terminators"], ["Terminator Squad", "Terminators"]]),
  units(DAEMON_PRINCES, [["DP", "Daemon Prince"], ["DPs", "Daemon Princes"]]),
  units(["space-marines", "chaos-space-marines"], [["LR", "Land Raider"], ["Dread", "Dreadnought"], ["Dreads", "Dreadnoughts"]]),

  // ---- Units and characters within each army ----
  units("space-marines", [
    ["LRC", "Land Raider Crusader"], ["LRR", "Land Raider Redeemer"], ["BGV", "Bladeguard Veterans"], ["Bladeguard", "Bladeguard Veterans"],
    ["Vanvets", "Vanguard Veterans"], ["Van Vets", "Vanguard Veterans"], ["Sternies", "Sternguard Veterans"], ["Eradis", "Eradicators"], ["Redemptor", "Redemptor Dreadnought"],
    ["Ballistus", "Ballistus Dreadnought"], ["Brutalis", "Brutalis Dreadnought"],
  ]),
  characters("space-marines", [
    ["Lt", "Lieutenant"], ["Lieut", "Lieutenant"], ["Cpt", "Captain"], ["Capt", "Captain"], ["Libby", "Librarian"], ["Libbies", "Librarians"],
    ["Chappy", "Chaplain"], ["Smash Captain", "Captain with a jump pack and a thunder hammer"], ["Chappie", "Chaplain"], ["Apoth", "Apothecary"], ["Bobby G", "Roboute Guilliman"], ["Guilliman", "Roboute Guilliman"],
  ]),
  units("space-wolves", [["TWC", "Thunderwolf Cavalry"], ["WGT", "Wolf Guard Terminators"]]),
  units("blood-angels", [["DC", "Death Company"], ["Sang Guard", "Sanguinary Guard"]]),
  units("dark-angels", [["DWK", "Deathwing Knights"], ["DWT", "Deathwing Terminators"], ["RWBK", "Ravenwing Black Knights"], ["ICC", "Inner Circle Companions"]]),
  units("black-templars", [["Crusaders", "Crusader Squad"], ["Sword Bros", "Sword Brethren"]]),
  units("grey-knights", [["PAGK", "power-armoured Grey Knights (Strike Squads, Interceptors, Purifiers, Purgators)"], ["NDK", "Nemesis Dreadknight"], ["Dreadknight", "Nemesis Dreadknight"], ["GMNDK", "Grand Master in Nemesis Dreadknight"]]),
  units("adepta-sororitas", [
    ["BSS", "Battle Sister Squad"], ["Doms", "Dominion Squad"],
    ["Arcos", "Arco-flagellants"], ["PE", "Penitent Engines"], ["Vahl", "Morvenn Vahl"],
  ]),
  units("adeptus-custodes", [
    ["Wardens", "Custodian Wardens"], ["Allarus", "Allarus Custodians"], ["SC", "Shield-Captain"], ["Praetors", "Vertus Praetors"], ["SoS", "Sisters of Silence (Anathema Psykana)"], ["Sisters of Silence", "Sisters of Silence"],
    ["Achillus", "Contemptor-Achillus Dreadnought"],
  ]),
  units("adeptus-mechanicus", [
    ["TPD", "Tech-Priest Dominus"], ["TPM", "Tech-Priest Manipulus"], ["Kastelans", "Kastelan Robots"], ["Dunecrawler", "Onager Dunecrawler"],
    ["Breachers", "Kataphron Breachers"], ["Rangers", "Skitarii Rangers"], ["Sicarians", "Sicarian Ruststalkers or Infiltrators"],
    ["Cawl", "Belisarius Cawl"],
  ]),
  units("astra-militarum", [
    ["LRBT", "Leman Russ Battle Tank"], ["Lemons", "Leman Russ tanks"], ["Russ", "Leman Russ"], ["Russes", "Leman Russ tanks"], ["TC", "Tank Commander"],
    ["Dorn", "Rogal Dorn Battle Tank"], ["Scions", "Tempestus Scions"], ["DKoK", "Death Korps of Krieg"], ["Cadians", "Cadian Shock Troops"],
    ["Catachans", "Catachan Jungle Fighters"], ["HWT", "Heavy Weapons Team"], ["Valk", "Valkyrie"], ["Lord Solar", "Lord Solar Leontus"],
    ["FRFSRF", "First Rank, Fire! Second Rank, Fire! (order)"],
  ]),
  units("imperial-knights", [
    ["Armigers", "Armiger Helverins or Warglaives"], ["Castellan", "Knight Castellan"], ["Valiant", "Knight Valiant"],
    ["Gallant", "Knight Gallant"], ["Errant", "Knight Errant"], ["Preceptor", "Knight Preceptor"],
  ]),
  units("chaos-knights", [["Tyrant", "Knight Tyrant"]]),
  units("chaos-space-marines", [
    ["Oblits", "Obliterators"], ["Mauler", "Maulerfiend"], ["MoP", "Master of Possession"],
    ["Zerkers", "Khorne Berzerkers"],
    // From a member (2026-12-20): usually taken at max size as a "brick".
    ["AC/DC", "Accursed Cultists led by a Dark Commune"], ["ACDC", "Accursed Cultists led by a Dark Commune"],
  ]),
  units("death-guard", [["DST", "Deathshroud Terminators"], 
    ["PM", "Plague Marines"], ["PBC", "Plagueburst Crawler"], ["MBH", "Myphitic Blight-hauler"], ["FBD", "Foetid Bloat-drone"],
    ["Blightlords", "Blightlord Terminators"], ["Pox", "Poxwalkers"], ["Poxies", "Poxwalkers"], ["Morty", "Mortarion"], ["LoC", "Lord of Contagion"],
  ]),
  units("thousand-sons", [["Rubrics", "Rubric Marines"], ["Scarabs", "Scarab Occult Terminators"]]),
  units("world-eaters", [["Zerkers", "Khorne Berzerkers"], ["8bound", "Eightbound"], ["Exalted 8bound", "Exalted Eightbound"]]),
  units("emperors-children", [["Blades", "Flawless Blades"]]),
  units("chaos-daemons", [
    ["PB", "Plaguebearers"], ["PBs", "Plaguebearers"], ["PH", "Pink Horrors"], ["BH", "Blue Horrors"], ["BL", "Bloodletters"],
    ["BT", "Bloodthirster"], ["LoC", "Lord of Change"], ["GUO", "Great Unclean One"], ["KoS", "Keeper of Secrets"],
    ["BC", "Bloodcrushers"], ["FH", "Flesh Hounds"], ["SG", "Soul Grinder"], ["Belakor", "Be'lakor"], ["Nettes", "Daemonettes"],
  ]),
  units("chaos-knights", [["Wardogs", "War Dogs"], ["Karnivore", "War Dog Karnivore"], ["Despoiler", "Knight Despoiler"]]),
  units("aeldari", [
    ["WK", "Wraithknight"], ["WS", "Wave Serpent"], ["Serpent", "Wave Serpent"], ["Serpents", "Wave Serpents"], ["FD", "Fire Dragons"],
    ["DR", "Dark Reapers"], ["Reapers", "Dark Reapers"], ["Banshees", "Howling Banshees"], ["Spiders", "Warp Spiders"], ["Spears", "Shining Spears"],
    ["Scorpions", "Striking Scorpions"], ["Hawks", "Swooping Hawks"], ["Avatar", "Avatar of Khaine"], ["Prism", "Fire Prism"],
  ]),
  units("drukhari", [["Kabs", "Kabalite Warriors"], ["Haem", "Haemonculus"], ["Lelith", "Lelith Hesperax"]]),
  units("necrons", [
    ["CCB", "Catacomb Command Barge"], ["DDA", "Doomsday Ark"], ["Skorps", "Skorpekh Destroyers"],
    ["Wraiths", "Canoptek Wraiths"], ["Scarabs", "Canoptek Scarab Swarms"], ["Spyders", "Canoptek Spyders"], ["Ctan", "C'tan Shard"],
    ["C'tan", "C'tan Shard"], ["Lokhusts", "Lokhust Destroyers"], ["Ophydians", "Ophydian Destroyers"], ["RP", "Reanimation Protocols"],
  ]),
  units("orks", [
    ["MANz", "Meganobz"], ["Ghaz", "Ghazghkull Thraka"], ["BW", "Battlewagon"], ["DD", "Deff Dread"], ["Kans", "Killa Kans"],
    ["Burnas", "Burna Boyz"], ["Bustas", "Tankbustas"], ["Grots", "Gretchin"], ["Gorka", "Gorkanaut"], ["Morka", "Morkanaut"],
    ["KFF", "Kustom Force Field"], ["Koptas", "Deffkoptas"], ["Squighogs", "Squighog Boyz"], ["Dread", "Deff Dread"],
  ]),
  units("tau-empire", [
    ["Crisis", "Crisis Battlesuits"], ["Crisis Suits", "Crisis Battlesuits"], ["Broadsides", "Broadside Battlesuits"], ["FW", "Fire Warriors"],
    ["Coldstar", "Commander in Coldstar Battlesuit"], ["Enforcer", "Commander in Enforcer Battlesuit"], ["Breachers", "Breacher Team"],
    ["Hammerheads", "Hammerhead Gunships"], ["Farsight", "Commander Farsight"], ["Shadowsun", "Commander Shadowsun"],
  ]),
  units("tyranids", [
    ["Gaunts", "Termagants or Hormagaunts"], ["Gants", "Termagants"], ["Termas", "Termagants"], ["Hormas", "Hormagaunts"],
    ["Stealers", "Genestealers"], ["Tfex", "Tyrannofex"], ["Tervi", "Tervigon"], ["Exo", "Exocrine"], ["Zoans", "Zoanthropes"], ["Neuro", "Neurothrope"], ["Fex", "Carnifex"], ["Fexes", "Carnifexes"], ["Swarmy", "The Swarmlord"],
    ["Tyrant", "Hive Tyrant"], ["Flyrant", "Winged Hive Tyrant"], ["Devilgants", "Termagants with devourers"], ["OOE", "Old One Eye"], ["Norn", "Norn Emissary or Norn Assimilator"], ["Von Ryans", "Von Ryan's Leapers"],
  ]),
  units("genestealer-cults", [
    ["Neos", "Neophyte Hybrids"], ["Purestrains", "Purestrain Genestealers"], ["Stealers", "Purestrain Genestealers"],
    ["Jackals", "Atalan Jackals"], ["Ridgerunner", "Achilles Ridgerunner"], ["Rockgrinder", "Goliath Rockgrinder"],
  ]),
  units("leagues-of-votann", [
    ["HKW", "Hearthkyn Warriors"], ["HLF", "Hekaton Land Fortress"], ["Hearthguard", "Einhyr Hearthguard"],
    ["Thunderkyn", "Brôkhyr Thunderkyn"], ["Pioneers", "Hernkyn Pioneers"], ["Yaegirs", "Hernkyn Yaegirs"], ["Kahl", "Kâhl"],
  ]),

  // ---- Setting slang ----
  // Lore words members use in chat, summarised in our own words from the Warhammer 40k Fandom wiki
  // (warhammer40k.fandom.com). Background only: Claude is told they are not rules terms, and they are never added
  // to the rules search. The fuller lore (the Chaos Gods, rivalries) is in lore.ts.
  {
    kind: "lore",
    factions: [],
    rows: [
      ["Big E", "the Emperor of Mankind"], ["God-Emperor", "the Emperor of Mankind"],
      ["Corpse Emperor", "the Emperor of Mankind (what Chaos worshippers call him)"], ["Corpse God", "the Emperor of Mankind (what Chaos worshippers call him)"],
      ["False Emperor", "the Emperor of Mankind (what Chaos worshippers call him)"],
      ["Ruinous Powers", "the Chaos Gods (Khorne, Tzeentch, Nurgle and Slaanesh)"], ["Dark Gods", "the Chaos Gods (Khorne, Tzeentch, Nurgle and Slaanesh)"],
      ["Chaos Gods", "Khorne, Tzeentch, Nurgle and Slaanesh"],
      ["Traitor Legions", "the Space Marine Legions that turned to Chaos in the Horus Heresy"],
      ["Grimdark", "the bleak, grim tone of the Warhammer 40,000 setting"],
    ],
  },
  {
    kind: "lore",
    factions: ["aeldari", "drukhari"],
    rows: [
      ["Mon-keigh", "humans (the Aeldari slur for humans and other races they think lesser)"],
      ["Mon'keigh", "humans (the Aeldari slur for humans and other races they think lesser)"],
      ["Monkeigh", "humans (the Aeldari slur for humans and other races they think lesser)"],
    ],
  },
  { kind: "lore", factions: ["chaos-daemons", "world-eaters"], rows: [["Blood God", "Khorne"]] },
  {
    kind: "lore",
    factions: ["chaos-daemons", "death-guard"],
    rows: [["Plague God", "Nurgle"], ["Grandfather Nurgle", "Nurgle"], ["Papa Nurgle", "Nurgle"], ["Grandpa Nurgle", "Nurgle"]],
  },
  { kind: "lore", factions: ["chaos-daemons", "thousand-sons"], rows: [["Changer of Ways", "Tzeentch"], ["Architect of Fate", "Tzeentch"]] },
  {
    kind: "lore",
    factions: ["chaos-daemons", "emperors-children"],
    rows: [["Dark Prince", "Slaanesh"], ["Prince of Pleasure", "Slaanesh"], ["She Who Thirsts", "Slaanesh (the Aeldari name)"]],
  },
  // Devoted to a god: the god's keyword in rules questions ("Khornate units"), so spelled out in the search.
  {
    kind: "rule",
    factions: [],
    rows: [["Khornate", "Khorne (the KHORNE keyword)"], ["Nurglite", "Nurgle (the NURGLE keyword)"], ["Tzeentchian", "Tzeentch (the TZEENTCH keyword)"], ["Slaaneshi", "Slaanesh (the SLAANESH keyword)"]],
  },
  units("space-marines", [["Firstborn", "non-Primaris Space Marines (community term)"]]),
  { kind: "lore", factions: ["adeptus-mechanicus"], rows: [["Omnissiah", "the Machine God of the Adeptus Mechanicus"]] },
  { kind: "lore", factions: ["tau-empire"], rows: [["Gue'la", "humans (the T'au word for them)"]] },
  { kind: "lore", factions: ["orks"], rows: [["Gork and Mork", "the two Ork gods"], ["Mork and Gork", "the two Ork gods"]] },
  {
    // The army rule as well as the battle cry, so it is a rules term and helps the search.
    kind: "rule",
    factions: ["orks"],
    rows: [["Waaagh", "Waaagh! (the Ork army rule)"], ["Waagh", "Waaagh! (the Ork army rule)"], ["Waaaagh", "Waaagh! (the Ork army rule)"]],
  },

  // ---- General game terms ----
  {
    kind: "rule",
    factions: [],
    rows: [
      ["LoS", "line of sight"], ["TLOS", "true line of sight"], ["OC", "Objective Control"], ["FNP", "Feel No Pain"], ["DS", "Deep Strike"],
      ["AP", "Armour Penetration"], ["BS", "Ballistic Skill"], ["WS", "Weapon Skill"], ["Ld", "Leadership"], ["Sv", "Save"],
      ["Invuln", "invulnerable save"], ["Invul", "invulnerable save"], ["CP", "Command points"], ["VP", "victory points"],
      ["DW", "Devastating Wounds"], ["Dev Wounds", "Devastating Wounds"], ["LH", "Lethal Hits"], ["SH", "Sustained Hits"],
      ["MW", "mortal wounds"], ["Mortals", "mortal wounds"], ["Strat", "Stratagem"], ["Det", "Detachment"], ["DT", "Dedicated Transport"],
      ["BGNT", "Big Guns Never Tire"], ["LO", "Lone Operative"], ["OW", "Fire Overwatch"], ["ER", "Engagement Range"], ["RI", "Rapid Ingress"],
      ["FtGG", "For the Greater Good"], ["RR", "re-roll"], ["Reroll", "re-roll"], ["DZ", "deployment zone"],
      ["NML", "No Man's Land"], ["Obj", "objective marker"], ["Objs", "objective markers"], ["MSU", "minimum-size units"],
      // Battle sizes by their points totals (Core Rules 25.03), and a common slip for Enhancements.
      ["2k", "2,000 points (the Strike Force battle size)"], ["1k", "1,000 points (the Incursion battle size)"],
      ["enchantment", "Enhancement (a common mix-up)"],
      ["CR", "Core Rules"], ["MFM", "Munitorum Field Manual"], ["BDS", "Balance Dataslate"], ["Dataslate", "Balance Dataslate"], ["GW", "Games Workshop"], ["FW", "Forge World"], ["WTC", "World Team Championship (terrain layouts)"],
    ],
  },
  {
    // Tactics slang and nicknames for well-known stratagems and abilities.
    kind: "rule",
    factions: [],
    rows: [
      ["uppy downy", "removing a unit from the battlefield into Strategic Reserves and setting it up again later"],
      ["uppy-downy", "removing a unit from the battlefield into Strategic Reserves and setting it up again later"],
      // How this group uses it: the common ability, named differently in each army, not only the old Stratagem.
      ["Transhuman", "an ability where, if the attack's Strength is greater than the target's Toughness, subtract 1 from the Wound roll (named differently by each army; after the old Transhuman Physiology)"],
      ["alpha strike", "a big first-turn attack"], ["screening", "placing cheap units to keep enemy reserves from arriving nearby"],
      ["screen", "cheap units placed to keep enemy reserves from arriving nearby"],
      ["DS denial", "screening to keep enemy Deep Strike units from arriving nearby"], ["deep strike denial", "screening to keep enemy reserves from arriving nearby"],
      ["tri-point", "surrounding a unit in Engagement Range on all sides so it can't Fall Back"],
      ["tri-pointing", "surrounding a unit in Engagement Range on all sides so it can't Fall Back"],
      ["tripoint", "surrounding a unit in Engagement Range on all sides so it can't Fall Back"],
      ["bubble wrap", "surrounding a unit with other units so it can't be charged"],
      ["tagging", "charging a unit just to lock it in Engagement Range"], ["sticky", "objective that stays under your control after you leave it"],
      ["sticky objectives", "objectives that stay under your control after you leave them"], ["ObSec", "Objective Secured (older-edition objective rule)"],
      ["action monkey", "cheap unit used to do mission actions"], ["action monkeys", "cheap units used to do mission actions"],
      ["mathhammer", "working out expected damage with probabilities"], ["gunline", "shooting army that stays back"],
      ["deathball", "army kept in one big clump"], ["skew", "list built around one extreme strength"],
      ["FF", "Fights First"], ["proxy", "a stand-in model used for another unit"],
      ["counts-as", "a model used to represent a different unit"], ["WYSIWYG", "what you see is what you get (models show their wargear)"],
      ["T1", "battle round 1"], ["T2", "battle round 2"], ["BR1", "battle round 1"], ["BR2", "battle round 2"],
      ["dakka", "shooting (lots of it)"], ["More Dakka", "More Dakka (shooting)"],
      // From a research pass on 11th-edition coverage and community glossaries (2026-11-28).
      ["beta strike", "holding back, then hitting hard on the second turn"], ["chaff", "cheap, expendable units"],
      ["mulch", "cheap, expendable units"], ["bad touch", "charging a unit just to lock it in Engagement Range"],
      ["wrapping", "surrounding a unit in Engagement Range so it can't Fall Back"], ["tarpit", "durable unit that ties enemies up in melee"],
      ["daisy chain", "stretching a unit's models out in coherency to reach an aura or objective"],
      ["daisy chaining", "stretching a unit's models out in coherency to reach an aura or objective"],
      ["conga line", "stretching a unit's models out in coherency to reach an aura or objective"],
      ["deathstar", "one very tough, heavily buffed unit or stack of units"], ["deathbrick", "one very tough, heavily buffed unit"],
      ["brick", "a unit taken at its maximum size"],
      ["slingshot", "using pile-in and consolidation moves to travel further"], ["slingshotting", "using pile-in and consolidation moves to travel further"],
      ["zone control", "denying the enemy space on the board"], ["parking lot", "a deployment zone jammed with vehicles"],
      ["walk-on", "arriving from Strategic Reserves at a battlefield edge"], ["toe-in", "a model touching terrain so it can draw line of sight through it"],
      ["herohammer", "army built around characters"], ["fight on death", "an ability that lets models fight as they are destroyed"],
      ["fight-on-death", "an ability that lets models fight as they are destroyed"], ["tabling", "destroying every enemy unit"],
      ["tabled", "lost every unit"], ["bullet hell", "a very shooting-heavy game"], ["Lone Op", "Lone Operative"],
      ["Dex", "codex"], ["RAW", "rules as written"], ["RAI", "rules as intended"], ["FLGS", "friendly local game store"],
      ["RTT", "one-day tournament"], ["GT", "Grand Tournament"], ["TO", "tournament organiser"],
      ["Tank Shock", "Crushing Impact (called Tank Shock in 10th edition)"], ["Grenade strat", "Explosives Stratagem (called Grenade in 10th edition)"],
      ["Oath", "Oath of Moment (the 10th edition Space Marine army rule)"],
    ],
  },
  {
    kind: "gear",
    factions: [],
    rows: [
      ["TH/SS", "thunder hammer and storm shield"], ["THSS", "thunder hammer and storm shield"], ["TH", "thunder hammer"], ["SS", "storm shield"],
      ["PF", "power fist"], ["PW", "power weapon"], ["CCW", "close combat weapon"], ["HB", "heavy bolter"], ["HF", "heavy flamer"],
      ["SB", "storm bolter"], ["MM", "multi-melta"], ["LC", "lascannon"], ["ML", "missile launcher"], ["AC", "autocannon"], ["TL", "twin-linked"],
    ],
  },
];

/**
 * Lower-case words that are everyday English (or common elsewhere in chat). A term spelled like one of these only
 * matches in the exact case it is listed in, so "we" in a question never turns into World Eaters. A member can't
 * add one of these unless they write it in capitals.
 */
export const COMMON_WORDS = new Set([
  "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "as", "at", "be", "been", "before", "big", "but", "by", "can",
  "could", "da", "de", "did", "do", "does", "dr", "e", "er", "each", "for", "from", "get", "go", "got", "had", "has", "have", "he", "her",
  "hi", "him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "just", "like", "lo", "me", "mm", "more", "my", "no", "not",
  "now", "of", "off", "ok", "on", "one", "only", "or", "other", "our", "out", "ow", "pm", "re", "say", "see", "she", "so", "some",
  "than", "that", "the", "their", "them", "then", "there", "these", "they", "this", "to", "too", "two", "up", "us", "use", "vs",
  "was", "way", "we", "well", "were", "what", "when", "where", "which", "who", "why", "will", "with", "would", "yes", "you", "your",
  // Chat shorthand that looks like a term: "um", "ik" (I know), "ig" (I guess), "bs", "sm" (so much), "tc" (take care).
  "raw", "um", "ik", "ig", "bs", "sm", "tc", "dw", "rp", "sh", "ss", "lol", "ty", "np", "gg", "ya", "ye", "oh", "ah", "eh",
  // Everyday rules words: a member's term must never change how these read.
  "ability", "abilities", "advance", "army", "attack", "attacks", "battle", "charge", "command", "damage", "fight", "fights",
  "hit", "hits", "infantry", "leader", "model", "models", "monster", "move", "objective", "phase", "roll", "rule", "rules",
  "save", "shoot", "shooting", "turn", "unit", "units", "vehicle", "weapon", "weapons", "wound", "wounds",
  "melee", "ranged", "range", "stratagem", "point", "points", "dice", "die", "cover", "terrain", "visible", "deep",
  "strike", "fly", "aura", "psychic", "transport", "embark", "disembark", "deploy", "deployment", "mission", "secondary",
  "primary", "score", "scoring", "character", "engagement", "overwatch", "heroic", "intervention", "fall", "back", "pile", "consolidate",
  "keyword", "keywords", "datasheet", "detachment", "enhancement", "leadership", "toughness", "strength", "invulnerable",
  "lethal", "sustained", "devastating", "critical", "precision", "hazardous", "blast", "torrent", "melta", "pistol", "assault", "heavy",
  // Unit nicknames that are also plain words: "I dread this rule", "bugs in the app".
  "dread", "dreads", "bugs", "crisis", "hawks", "spiders", "prism", "pox", "serpent", "reapers", "wraiths", "stealers",
  "rangers", "blades", "avatar", "spears", "tyrant", "crusaders", "sisters", "errant", "gallant", "valiant", "enforcer",
]);
