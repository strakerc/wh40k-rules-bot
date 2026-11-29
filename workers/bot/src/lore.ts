// Background lore: the four Chaos Gods, the setting's best-known feuds and its major characters (the primarchs and
// the big names of every faction), summarised in our own words from the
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
  /**
   * About people: a named character, or the primarchs as a whole. Most big names are also datasheets ("Can
   * Guilliman's aura reach…"), so a character's names bring it in only when the question might be about the story
   * or asks who they were, and on a tie it comes after gods and feuds.
   */
  character?: boolean;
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

  // The primarchs: the Emperor's twenty sons, one per Legion, in Legion order.
  {
    id: "primarchs",
    title: "The Primarchs",
    text: "The primarchs were the Emperor's twenty engineered demigod sons, made to be the generals of his Great Crusade to reunite humanity. Each one's genes were the template for a Space Marine Legion. Scattered across the galaxy as infants, they were found one by one during the Crusade; in the Horus Heresy nine of them, Horus included, turned on their father.",
    jab: "twenty sons, and the family dinners were a disaster",
    page: "Primarch",
    sides: [["space-marines", "chaos-space-marines"]],
    triggers: ["Primarch", "Primarchs", "Daemon Primarch", "Daemon Primarchs"],
    character: true,
  },
  {
    id: "lion",
    title: "Lion El'Jonson",
    text: "Lion El'Jonson, the Lion, was primarch of the First Legion, the Dark Angels. Coming home to Caliban after the Heresy, he found his old mentor Luther had turned to Chaos; their fight destroyed the planet, and the traitors who escaped became the Fallen that the Dark Angels still hunt in secret. The Lion was lost for ten thousand years before he finally woke and returned.",
    jab: "the Lion's family secret is ten thousand years old and still nobody is allowed to mention it",
    page: "Lion_El'Jonson",
    sides: [["dark-angels"]],
    triggers: ["Lion El'Jonson", "El'Jonson", "the Lion", "Luther"],
    character: true,
  },
  {
    id: "fulgrim",
    title: "Fulgrim",
    text: "Fulgrim, the Phoenician, was primarch of the Emperor's Children and obsessed with perfection in everything. A daemon in his sword led him to Slaanesh, and at the Drop Site Massacre he beheaded his closest friend Ferrus Manus. He is now a four-armed, serpentine Daemon Prince of Slaanesh.",
    jab: "Fulgrim got the perfect body: four arms and a snake tail",
    page: "Fulgrim",
    sides: [["emperors-children"]],
    triggers: ["Fulgrim", "Phoenician"],
    character: true,
  },
  {
    id: "perturabo",
    title: "Perturabo",
    text: "Perturabo, the Lord of Iron, was primarch of the Iron Warriors: a cold, brilliant siege master who saw the Great Crusade as a chore. His Legion was handed the grimmest garrison and siege work and never thanked for it, and that bitterness, with his rivalry with Rogal Dorn, took him to Horus' side. He is now a Daemon Prince of Chaos.",
    jab: "Perturabo never got a thank-you note, so he knocked the walls down instead",
    page: "Perturabo",
    sides: [["iron-warriors"]],
    triggers: ["Perturabo", "Lord of Iron"],
    character: true,
  },
  {
    id: "jaghatai",
    title: "Jaghatai Khan",
    text: "Jaghatai Khan, the Great Khan or Warhawk, was primarch of the White Scars, the Legion of lightning-fast hunters from Chogoris. He fought on for decades after the Heresy, then vanished into the Webway chasing a Drukhari raider. The White Scars believe he is still out there, and hate the Drukhari for it.",
    jab: "the Khan went out for a quick ride in the Webway and is still not back",
    page: "Jaghatai_Khan",
    sides: [["white-scars"]],
    triggers: ["Jaghatai Khan", "Jaghatai", "Great Khan", "Warhawk"],
    character: true,
  },
  {
    id: "leman-russ",
    title: "Leman Russ",
    text: "Leman Russ, the Wolf King, was primarch of the Space Wolves and called himself the Emperor's executioner. He despised sorcery, which is why he was the one sent to Prospero. Nearly two centuries after the Heresy he said he was dying and left with his bodyguard, promising to return at the Wolftime.",
    jab: "Leman Russ promised to come back, and the Wolves have been leaving the door open ever since",
    page: "Leman_Russ",
    sides: [["space-wolves"]],
    triggers: ["Leman Russ", "Wolf King", "Wolftime"],
    character: true,
  },
  {
    id: "rogal-dorn",
    title: "Rogal Dorn",
    text: "Rogal Dorn, the Praetorian of Terra, was primarch of the Imperial Fists: stern, unbending and the Imperium's greatest builder of defences. He fortified the Emperor's Palace and held it through the Siege of Terra. After the Heresy he split his Legion into Chapters such as the Black Templars, and later fell in battle with only his hand ever found.",
    jab: "Rogal Dorn's answer to every problem was a wall, and it usually worked",
    page: "Rogal_Dorn",
    sides: [["imperial-fists", "black-templars"]],
    triggers: ["Rogal Dorn", "Praetorian of Terra"],
    character: true,
  },
  {
    id: "konrad-curze",
    title: "Konrad Curze",
    text: "Konrad Curze, who called himself the Night Haunter, was primarch of the Night Lords. Tortured all his life by visions of the future, he ruled through terror and turned to Horus. He foresaw his own death and let the Imperial assassin M'Shen kill him on Tsagualsa.",
    jab: "the Night Haunter saw the ending coming and just waited for it",
    page: "Konrad_Curze",
    sides: [["night-lords"]],
    triggers: ["Konrad Curze", "Curze", "Night Haunter"],
    character: true,
  },
  {
    id: "sanguinius",
    title: "Sanguinius",
    text: "Sanguinius, the Great Angel, was primarch of the Blood Angels: winged, noble and loved even by his brothers. At the end of the Siege of Terra Horus killed him aboard the Vengeful Spirit, but legend says the wound Sanguinius gave him let the Emperor win. His sons still carry his Red Thirst and Black Rage.",
    jab: "Sanguinius was so nice his sons have been angry about it for ten thousand years",
    page: "Sanguinius",
    sides: [["blood-angels"]],
    triggers: ["Sanguinius", "Great Angel"],
    character: true,
  },
  {
    id: "ferrus-manus",
    title: "Ferrus Manus",
    text: "Ferrus Manus, the Gorgon, was primarch of the Iron Hands and a master smith whose hands were living metal. He forged weapons for his brothers, including the sword he gave his closest friend Fulgrim. At the Drop Site Massacre on Isstvan V Fulgrim cut off his head.",
    jab: "Ferrus made his best friend a lovely sword, which turned out to be a mistake",
    page: "Ferrus_Manus",
    sides: [["iron-hands"]],
    triggers: ["Ferrus Manus", "Ferrus"],
    character: true,
  },
  {
    id: "angron",
    title: "Angron",
    text: "Angron, the Red Angel, was primarch of the World Eaters. The Emperor took him from the gladiator pits of Nuceria before he could die with his fellow slaves, and he never forgave it; the Butcher's Nails in his skull left him only rage. He became a Daemon Prince of Khorne, started the First War of Armageddon, and has been loose again since the Great Rift.",
    jab: "Angron's anger management course is going about as well as you'd think",
    page: "Angron",
    sides: [["world-eaters"]],
    triggers: ["Angron", "Red Angel"],
    character: true,
  },
  {
    id: "guilliman",
    title: "Roboute Guilliman",
    text: "Roboute Guilliman, the Avenging Son, is primarch of the Ultramarines: a statesman and organiser as much as a warrior, and author of the Codex Astartes. Fulgrim nearly killed him after the Heresy and he lay in stasis for ten thousand years. Revived, he now rules the Imperium as Lord Commander and Regent.",
    jab: "Guilliman woke up after ten thousand years and the first thing he did was paperwork",
    page: "Roboute_Guilliman",
    sides: [["ultramarines"]],
    triggers: ["Roboute Guilliman", "Guilliman", "Avenging Son"],
    character: true,
  },
  {
    id: "mortarion",
    title: "Mortarion",
    text: "Mortarion, the Death Lord, was primarch of the Death Guard, raised on the poisoned world of Barbarus. Trapped in the Warp with his Legion during the Heresy and dying of plague, he gave himself to Nurgle and is now the Plague God's greatest Daemon Prince. He recently led Nurgle's invasion of Ultramar in the Plague Wars.",
    jab: "Mortarion hated poison so much he became it",
    page: "Mortarion",
    sides: [["death-guard"]],
    triggers: ["Mortarion", "Death Lord", "Pale King"],
    character: true,
  },
  {
    id: "magnus",
    title: "Magnus the Red",
    text: "Magnus the Red, the Crimson King, was primarch of the Thousand Sons and the mightiest psyker of the primarchs. His reckless sorcery, and a desperate warning spell that wrecked the Emperor's secret work beneath Terra, brought Leman Russ to burn Prospero. He is now a Daemon Prince of Tzeentch.",
    jab: "Magnus tried to help once and look what happened",
    page: "Magnus_the_Red",
    sides: [["thousand-sons"]],
    triggers: ["Magnus the Red", "Magnus", "Crimson King", "Red Cyclops"],
    character: true,
  },
  {
    id: "horus",
    title: "Horus",
    text: "Horus Lupercal was primarch of the Luna Wolves, later the Sons of Horus, the Emperor's favourite son and first Warmaster. Corrupted by Chaos, he started the Horus Heresy, the civil war that nearly destroyed the Imperium. The Emperor killed him at the Siege of Terra but was so badly hurt that he has sat on the Golden Throne ever since; Horus' Legion became the Black Legion.",
    jab: "Horus was the favourite son, which went exactly as well as it usually does",
    page: "Horus",
    sides: [["black-legion"]],
    triggers: ["Horus", "Horus Lupercal", "Lupercal", "Warmaster Horus", "Sons of Horus", "Luna Wolves"],
    character: true,
  },
  {
    id: "lorgar",
    title: "Lorgar",
    text: "Lorgar Aurelian was primarch of the Word Bearers and wanted to worship the Emperor as a god. When the Emperor shamed him for it at Monarchia, he found new gods in Chaos and became the first primarch to fall. He set up the plot that corrupted Horus, and is now a Daemon Prince of Chaos Undivided.",
    jab: "Lorgar just really needed something to believe in, and chose badly",
    page: "Lorgar",
    sides: [["word-bearers"]],
    triggers: ["Lorgar", "Urizen"],
    character: true,
  },
  {
    id: "vulkan",
    title: "Vulkan",
    text: "Vulkan was primarch of the Salamanders, a smith and the most humane of the primarchs, from the volcanic world of Nocturne. He was a Perpetual who could return from any death, as he found out after the Drop Site Massacre. His sons protect ordinary people as well as fight for the Imperium.",
    jab: "Vulkan kept dying and kept coming back, which is very Salamanders of him",
    page: "Vulkan",
    sides: [["salamanders"]],
    triggers: ["Vulkan"],
    character: true,
  },
  {
    id: "corax",
    title: "Corvus Corax",
    text: "Corvus Corax, the Raven Lord, was primarch of the Raven Guard and led a slave revolt on his prison world before the Emperor found him. His Legion was nearly wiped out at the Drop Site Massacre, and rebuilding it with flawed gene-seed made monsters. Ashamed, he disappeared into the Eye of Terror.",
    jab: "Corax left so quietly the Raven Guard are still not sure he's gone",
    page: "Corax",
    sides: [["raven-guard"]],
    triggers: ["Corvus Corax", "Corax", "Raven Lord"],
    character: true,
  },
  {
    id: "alpharius",
    title: "Alpharius Omegon",
    text: "Alpharius Omegon, primarch of the Alpha Legion, was secretly identical twins, Alpharius and Omegon. They were the last primarchs found and the most secretive, fighting through deception and hidden agents. Nobody, including the Imperium, can agree whether either is still alive.",
    jab: "I am Alpharius, said everyone, including Omegon",
    page: "Alpharius",
    sides: [["alpha-legion"]],
    triggers: ["Alpharius Omegon", "Alpharius", "Omegon"],
    character: true,
  },
  {
    id: "lost-primarchs",
    title: "The Lost Primarchs",
    text: "Two of the twenty primarchs, those of the Second and Eleventh Legions, were wiped from every Imperial record, along with their Legions, before the Horus Heresy. Why, and what happened to them, is unknown.",
    jab: "two primarchs are missing and the Imperium would rather you stopped asking",
    page: "Lost_Primarchs",
    sides: [["space-marines"]],
    triggers: ["Lost Primarchs", "Lost Primarch", "Missing Primarchs", "Second Legion", "Eleventh Legion"],
    character: true,
  },

  // Chaos.
  {
    id: "erebus",
    title: "Erebus",
    text: "Erebus was First Chaplain of the Word Bearers and served Chaos before he was even a Space Marine. More than anyone he caused the Horus Heresy: he helped turn Lorgar, arranged Horus' corruption on Davin, and tempted the Death Guard's Calas Typhon. Now a Dark Apostle, he schemes against Kor Phaeron for control of the Word Bearers.",
    jab: "Erebus started the biggest war in history and still thinks it was a team effort",
    page: "Erebus",
    sides: [["word-bearers"]],
    triggers: ["Erebus", "Hand of Destiny"],
    character: true,
  },
  {
    id: "kor-phaeron",
    title: "Kor Phaeron",
    text: "Kor Phaeron was Lorgar's foster father and priest on Colchis, too old to become a full Space Marine, so others in the Legion sneered at him as a half-Astartes. He did more than anyone to lead Lorgar and the Word Bearers to Chaos. Today he is their Black Cardinal and Erebus' bitter rival.",
    jab: "Kor Phaeron is technically half a Space Marine and fully a pain",
    page: "Kor_Phaeron",
    sides: [["word-bearers"]],
    triggers: ["Kor Phaeron", "Black Cardinal"],
    character: true,
  },
  {
    id: "abaddon",
    title: "Abaddon the Despoiler",
    text: "Ezekyle Abaddon was First Captain of the Sons of Horus and Horus' favourite. After the Heresy he renamed the Legion the Black Legion and made himself Warmaster of Chaos. He leads the Black Crusades out of the Eye of Terror, and in the thirteenth he finally destroyed Cadia.",
    jab: "it took Abaddon thirteen tries, but he did eventually knock over Cadia",
    page: "Abaddon_the_Despoiler",
    sides: [["black-legion"]],
    triggers: ["Abaddon", "Despoiler", "Ezekyle", "Black Crusade", "Black Crusades"],
    character: true,
  },
  {
    id: "belakor",
    title: "Be'lakor",
    text: "Be'lakor, the Dark Master, was the first mortal ever made a Daemon Prince, raised by all four Chaos Gods together. He proved too hard to control, so the gods began favouring other champions instead, and he has schemed to win back his place ever since.",
    jab: "Be'lakor was the first Daemon Prince and has never stopped mentioning it",
    page: "Be'lakor",
    sides: [["chaos-daemons", "chaos-space-marines"]],
    triggers: ["Be'lakor", "Belakor", "Dark Master"],
    character: true,
  },
  {
    id: "kharn",
    title: "Khârn the Betrayer",
    text: "Khârn was Angron's equerry and is now Khorne's greatest mortal champion, second only to his primarch in bloodlust. He earned his name on Skalathrax, where he turned on his own World Eaters rather than let them shelter from the cold. He swings the chainaxe Gorechild, which once belonged to Angron.",
    jab: "Khârn doesn't have friends, he has people he hasn't got to yet",
    page: "Kharn",
    sides: [["world-eaters"]],
    triggers: ["Khârn", "Kharn", "Betrayer", "Skalathrax", "Gorechild"],
    character: true,
  },
  {
    id: "typhus",
    title: "Typhus",
    text: "Typhus, once Calas Typhon, First Captain of the Death Guard, is the Herald of Nurgle. When the Death Guard were stranded in the Warp dying of plague, he took the disease into himself and became the host of the Destroyer Hive, a swarm of plague flies. He commands a Plague Fleet and spreads Nurgle's gifts across the stars.",
    jab: "Typhus is never alone, because he is mostly flies",
    page: "Typhus",
    sides: [["death-guard"]],
    triggers: ["Typhus", "Calas Typhon", "Typhon", "Destroyer Hive"],
    character: true,
  },
  {
    id: "ahriman",
    title: "Ahriman",
    text: "Ahzek Ahriman was Chief Librarian of the Thousand Sons and is their greatest sorcerer after Magnus. Trying to cure the Legion's mutations, he cast the Rubric, which turned most of them into dust inside sealed armour. Magnus exiled him for it, and he wanders the galaxy looking for the knowledge to undo it.",
    jab: "Ahriman fixed the Thousand Sons' mutation problem; there's just nobody left inside the armour",
    page: "Ahriman",
    sides: [["thousand-sons"]],
    triggers: ["Ahriman", "Ahzek", "Rubric of Ahriman"],
    character: true,
  },
  {
    id: "lucius",
    title: "Lucius the Eternal",
    text: "Lucius the Eternal is the Emperor's Children's finest swordsman and Fulgrim's champion, who came to love pain and scarred himself with it. Slaanesh has cursed his killers: whoever kills him and feels a moment of pride is slowly turned into him, and his soul lives on in his armour.",
    jab: "killing Lucius is easy; not becoming him afterwards is the hard part",
    page: "Lucius_the_Eternal",
    sides: [["emperors-children"]],
    triggers: ["Lucius", "Lucius the Eternal"],
    character: true,
  },
  {
    id: "fabius-bile",
    title: "Fabius Bile",
    text: "Fabius Bile, the Clone Lord, was Chief Apothecary of the Emperor's Children. He roams the galaxy experimenting with cloning and gene-craft, trying to outdo the Emperor's work on the primarchs and create a perfect new kind of human. He sells his services to any side that can pay.",
    jab: "Fabius Bile's bedside manner is mostly needles",
    page: "Fabius_Bile",
    sides: [["emperors-children", "chaos-space-marines"]],
    triggers: ["Fabius Bile", "Fabius", "Clone Lord"],
    character: true,
  },
  {
    id: "huron",
    title: "Huron Blackheart",
    text: "Lufgt Huron was Chapter Master of the Astral Claws and made himself ruler of Badab, then led his Chapter into open rebellion in the Badab War. Left nearly dead at the end of it and rebuilt with machines that keep him in constant pain, he now leads the Red Corsairs, renegade pirates in the Maelstrom.",
    jab: "Huron lost the war, kept the claw and started a pirate crew",
    page: "Huron_Blackheart",
    sides: [["chaos-space-marines"]],
    triggers: ["Huron Blackheart", "Huron", "Tyrant of Badab", "Badab War", "Red Corsairs"],
    character: true,
  },
  {
    id: "cypher",
    title: "Cypher",
    text: "Cypher is the most wanted of the Fallen, the Dark Angels who turned on the Lion when Caliban fell. Nobody knows what he really wants, and the Dark Angels have been hunting him, in secret, for nearly ten thousand years without catching him.",
    jab: "Cypher has won ten thousand years of hide and seek against the Dark Angels",
    page: "Cypher",
    sides: [["dark-angels", "chaos-space-marines"]],
    triggers: ["Cypher", "Fallen Angels"],
    character: true,
  },
  {
    id: "vashtorr",
    title: "Vashtorr the Arkifane",
    text: "Vashtorr is a Greater Daemon of Chaos Undivided who rules the Forge of Souls, where daemon weapons and daemon engines are made. He claims to owe nothing to the four gods: he was born from mortals' obsession with invention at any cost.",
    jab: "Vashtorr is what happens when an engineer never asks whether they should",
    page: "Vashtorr_the_Arkifane",
    sides: [["chaos-space-marines", "chaos-daemons"]],
    triggers: ["Vashtorr", "Arkifane", "Forge of Souls"],
    character: true,
  },
  {
    id: "skarbrand",
    title: "Skarbrand",
    text: "Skarbrand was once the mightiest of Khorne's Bloodthirsters, until Tzeentch's tricks drove his rage so high that he struck at Khorne himself. Khorne exiled him from his realm forever. He now kills more than ever, without any hope of being let back in.",
    jab: "Skarbrand once hit Khorne, and has been grounded for eternity",
    page: "Skarbrand",
    sides: [[KHORNE, "chaos-daemons"]],
    triggers: ["Skarbrand", "Exiled One"],
    character: true,
  },
  {
    id: "kairos",
    title: "Kairos Fateweaver",
    text: "Kairos Fateweaver, the Oracle of Tzeentch, is the mightiest Lord of Change. He knows the whole past and future but cannot see the present. Of his two heads, one always tells the truth and the other an equally believable lie.",
    jab: "Kairos always tells the truth, half the time",
    page: "Kairos_Fateweaver",
    sides: [[TZEENTCH, "chaos-daemons"]],
    triggers: ["Kairos", "Fateweaver", "Oracle of Tzeentch"],
    character: true,
  },

  // Xenos.
  {
    id: "ghazghkull",
    title: "Ghazghkull Thraka",
    text: "Ghazghkull Mag Uruk Thraka, a Goff warlord with a metal plate where part of his skull used to be, is the most important Ork in the galaxy and a prophet of Gork and Mork. He led the second and third wars for Armageddon, which became an endless war, and billions of Orks follow his Waaagh.",
    jab: "Ghazghkull has had a bit of his brain replaced, and somehow it made him smarter",
    page: "Ghazghkull_Mag_Uruk_Thraka",
    sides: [["orks"]],
    triggers: ["Ghazghkull", "Ghazghkull Thraka", "Ghazkull", "Ghazgkull", "Ghaz", "Thraka"],
    character: true,
  },
  {
    id: "eldrad",
    title: "Eldrad Ulthran",
    text: "Eldrad Ulthran of Ulthwé is the oldest and mightiest Farseer, over ten thousand years old. His visions have saved countless Aeldari, often at the cost of other races' lives; he even tried to warn the Imperium about Horus. He also helped wake Ynnead, the Aeldari god of the dead.",
    jab: "Eldrad has seen every possible future and still sacrifices everyone else's planet first",
    page: "Eldrad_Ulthran",
    sides: [["aeldari"]],
    triggers: ["Eldrad", "Eldrad Ulthran", "Ulthran"],
    character: true,
  },
  {
    id: "yvraine",
    title: "Yvraine",
    text: "Yvraine is the Emissary of Ynnead, the Aeldari god of the dead. Reborn during the Night of Revelations in Commorragh, she leads the Ynnari, who draw Aeldari from craftworlds, the Dark City and the Harlequins. She helped revive Roboute Guilliman.",
    jab: "Yvraine's big plan for beating Slaanesh involves everyone dying first",
    page: "Yvraine",
    sides: [["aeldari", "drukhari"]],
    triggers: ["Yvraine", "Ynnead", "Night of Revelations"],
    character: true,
  },
  {
    id: "vect",
    title: "Asdrubael Vect",
    text: "Asdrubael Vect rose from slavery to rule Commorragh, the Drukhari Dark City in the Webway, as archon of the Kabal of the Black Heart. He shaped it from a pirate port into a vast empire of cruelty and is the most devious of a devious people, said to rival Tzeentch for cunning.",
    jab: "Vect has a plan for everyone, including the people who think they're in on it",
    page: "Asdrubael_Vect",
    sides: [["drukhari"]],
    triggers: ["Vect", "Asdrubael Vect", "Asdrubael"],
    character: true,
  },
  {
    id: "lelith",
    title: "Lelith Hesperax",
    text: "Lelith Hesperax leads the Cult of Strife and is the undisputed champion of Commorragh's arenas, and Vect's favourite. Rivals whisper that she must be enhanced, but she is simply a born killer, fighting with blades and even barbed hair.",
    jab: "Lelith can kill you with her hair, and she'd rather you watched",
    page: "Lelith_Hesperax",
    sides: [["drukhari"]],
    triggers: ["Lelith", "Lelith Hesperax", "Hesperax"],
    character: true,
  },
  {
    id: "szarekh",
    title: "Szarekh, the Silent King",
    text: "Szarekh was the last Silent King of the Necrontyr. He made the deal with the C'tan that turned his people into soulless machines, then, after the War in Heaven, broke the C'tan into shards and put the Necrons to sleep before leaving into exile. He returned when the Great Rift opened.",
    jab: "the Silent King made one bad deal and has been trying to apologise for sixty million years",
    page: "Szarekh",
    sides: [["necrons"]],
    triggers: ["Szarekh", "Silent King"],
    character: true,
  },
  {
    id: "imotekh",
    title: "Imotekh the Stormlord",
    text: "Imotekh the Stormlord is phaeron of the Sautekh Dynasty, ruling dozens of Tomb Worlds, and perhaps the greatest Necron general awake. Proud and brilliant, he is reconquering the galaxy for his dynasty one sector at a time.",
    jab: "Imotekh has a plan, a backup plan and eighty Tomb Worlds",
    page: "Imotekh_the_Stormlord",
    sides: [["necrons"]],
    triggers: ["Imotekh", "Stormlord"],
    character: true,
  },
  {
    id: "trazyn",
    title: "Trazyn the Infinite",
    text: "Trazyn the Infinite is a Necron Overlord who collects history, taking artefacts and even living people for his galleries on Solemnace. He fights wars mainly to grow his collection, and because he can jump into spare bodies, killing him rarely sticks.",
    jab: "Trazyn wants you for his museum, and he has a spot picked out",
    page: "Trazyn_the_Infinite",
    sides: [["necrons"]],
    triggers: ["Trazyn", "Trazyn the Infinite", "Solemnace"],
    character: true,
  },
  {
    id: "red-terror",
    title: "The Red Terror",
    text: "The Red Terror was a monstrous Ravener-strain of Hive Fleet Kraken, seen only once, on the mining world of Devlan Primus. For twenty days it burst out of the tunnels to kill and carry off the defenders, and it slaughtered the team sent down to hunt it. Nobody knows if it was the only one.",
    jab: "the Red Terror is the reason nobody on Devlan Primus goes into the tunnels",
    page: "Red_Terror",
    sides: [["tyranids"]],
    triggers: ["Red Terror"],
    character: true,
  },
  {
    id: "old-one-eye",
    title: "Old One Eye",
    text: "Old One Eye is a huge, scarred Carnifex that regenerates from wounds that should kill it. Imperial soldiers tell stories of it being killed more than a dozen times, and it keeps coming back.",
    jab: "Old One Eye has died more often than most armies have fought",
    page: "Old_One_Eye",
    sides: [["tyranids"]],
    triggers: ["Old One Eye", "Old One-Eye"],
    character: true,
  },
  {
    id: "swarmlord",
    title: "The Swarmlord",
    text: "The Swarmlord is the Hive Mind's greatest synapse creature, as old as the Tyranids themselves: to a Hive Tyrant what a Hive Tyrant is to a Termagant. It led Hive Fleet Behemoth against the Ultramarines at Macragge, and when it dies the Hive Mind simply makes it again.",
    jab: "killing the Swarmlord just means it comes back having taken notes",
    page: "Swarmlord",
    sides: [["tyranids"]],
    triggers: ["Swarmlord"],
    character: true,
  },
  {
    id: "farsight",
    title: "Commander Farsight",
    text: "Commander Farsight (O'Shovah), protégé of the great Commander Puretide, is the T'au's most famous and most divisive warrior. He led a crusade beyond the empire's borders and set up the independent Farsight Enclaves, so the Ethereals declared him a traitor to the Greater Good.",
    jab: "Farsight left the Greater Good and took the good sword with him",
    page: "Commander_Farsight",
    sides: [["tau-empire"]],
    triggers: ["Farsight", "O'Shovah", "Farsight Enclaves"],
    character: true,
  },
  {
    id: "shadowsun",
    title: "Commander Shadowsun",
    text: "Commander Shadowsun (Shas'O Shaserra), another student of Commander Puretide, was chosen by Aun'Va to lead the Third Sphere Expansion after Farsight broke away. She is the loyal face of the Fire Caste and its finest living commander.",
    jab: "Shadowsun got the job because she was the one who didn't run off",
    page: "Commander_Shadowsun",
    sides: [["tau-empire"]],
    triggers: ["Shadowsun", "Shaserra"],
    character: true,
  },
  {
    id: "aunva",
    title: "Aun'Va",
    text: "Aun'Va was the Ethereal Supreme and head of state of the T'au Empire, the oldest Ethereal and an almost holy figure to his people. His hand guided the empire's rapid growth, including the Second and Third Sphere Expansions.",
    jab: "Aun'Va only had to say please, and an empire did it",
    page: "Aun'Va",
    sides: [["tau-empire"]],
    triggers: ["Aun'Va", "Ethereal Supreme"],
    character: true,
  },
  {
    id: "uthar",
    title: "Ûthar the Destined",
    text: "Ûthar the Destined is the most respected Kâhl of the Greater Thurian League of the Leagues of Votann, victor of the Deadstar Campaign and slayer of Gorbrak the Iron Beast. Since the Great Rift opened he has led the Thurian defence against the Chaos forces pouring out of a nearby warp storm.",
    jab: "Ûthar is destined for greatness and has filed the grudges to prove it",
    page: "Uthar_the_Destined",
    sides: [["leagues-of-votann"]],
    triggers: ["Ûthar", "Uthar", "Uthar the Destined"],
    character: true,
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
/** Asking who someone is, right before their name: "Who was Horus?", not "Who is affected by Guilliman's aura?". */
const WHO_BEFORE = /\b(?:who\s+(?:is|was|were)|what\s+happened\s+to)\s+(?:the\s+)?$/i;

/** Most lore given to one answer, so it can never crowd the rules out. */
export const MAX_LORE = 3;

function phrase(words: string[]): RegExp {
  // Either apostrophe, as phones type them: "El'Jonson" or "El’Jonson".
  const body = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+").replace(/['’]/g, "['’]")).join("|");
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

/** A character asked about by name: in a question that might be about the story, or right after "who was". */
function characterNamed(re: RegExp, text: string, maybe: boolean): boolean {
  return [...text.matchAll(re)].some(
    (m) => !inName(text, m.index, m.index + m[0].length) && (maybe || WHO_BEFORE.test(text.slice(0, m.index))),
  );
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
    const re = TRIGGERS.get(e.id);
    const outright = !!re && (e.character ? characterNamed(re, question, maybe) : named(re, question));
    const feud = e.sides.length > 1 && sidesHit === e.sides.length;
    const about = e.sides.some((s) => s.some((k) => asked.has(k)));
    if (!outright && !feud && !about) return [];
    // On a tie the gods and feuds before an army's characters, then the narrower entry: "the lore of Khorne" wants
    // Khorne before the overview of all four gods.
    const minor = e.character && !outright ? 1 : 0;
    return [{ e, score: (outright ? 4 : 0) + (feud ? 2 : 0) + sidesHit, minor, width: e.sides.flat().length, order }];
  })
    .sort((a, b) => b.score - a.score || a.minor - b.minor || a.width - b.width || a.order - b.order)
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
