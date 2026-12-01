// Hand-written notes on how the Force Dispositions match up, summarised in our own words from Tabletop Battles'
// (formerly Goonhammer) disposition reviews, for /matchup. That site turns automated readers away, so these were read
// in a browser and written up here, like the lore in lore.ts; articles from sites that allow automated reading are
// fetched daily into D1 by indexing/community.ts and searched alongside these.
//
// Opinion, never rules. Each review rates a matchup from its own disposition's side, 1 (very bad) to 5 (very good),
// on how easily each player can score primary points. Keep the notes short and paraphrased: the reviews are their
// authors' work. Fixes go through a normal PR.

export type Disposition = "take-and-hold" | "disruption" | "purge-the-foe" | "priority-assets" | "reconnaissance";

export interface MatchupNote {
  url: string;
  /** The article's own title. */
  title: string;
  source: string;
  published: string;
  heading: string;
  body: string;
  /** The dispositions it is about. A matchup note has two (or one for a mirror match). */
  dispositions: Disposition[];
  /** Whose point of view its ratings take. */
  side?: Disposition;
  /** A review's overall verdict, which questions about the strongest or weakest disposition want. */
  overview?: boolean;
}

const TTB = "Tabletop Battles";
const TH: Disposition = "take-and-hold";
const DIS: Disposition = "disruption";
const PTF: Disposition = "purge-the-foe";
const PA: Disposition = "priority-assets";
const REC: Disposition = "reconnaissance";

interface Review {
  url: string;
  title: string;
  published: string;
  side: Disposition;
  overview: string;
  matchups: { vs: Disposition; heading: string; body: string }[];
}

const REVIEWS: Review[] = [
  {
    url: "https://www.tabletopbattles.com/40k-11th-edition-force-disposition-review-disruption/",
    title: "[40K] 11th Edition Force Disposition Review: Disruption",
    published: "2026-06-06",
    side: DIS,
    overview:
      "The review's overall score is 2.2 out of 5, the lowest of the five reviews, with no matchup rated in Disruption's favour. Ratings for the Disruption player: mirror 3, vs Take and Hold 2.5, vs Priority Assets 2, vs Reconnaissance 2, vs Purge the Foe 1.5, so Purge the Foe is the hardest matchup. Disruption wants a flexible army with infiltrators and lots of small units for early scoring, which is awkward if Purge the Foe becomes popular.",
    matchups: [
      { vs: DIS, heading: "Disruption mirror (Outmanoeuvre): 3/5", body: "A mirror match, so even." },
      {
        vs: TH, heading: "Disruption vs Take and Hold (Death Trap): 2.5/5",
        body: "The reviewers split between even and 2: Disruption scores early by trapping terrain, then tends to lose units crossing the middle of the table to Take and Hold's guns.",
      },
      {
        vs: PTF, heading: "Disruption vs Purge the Foe (Delaying Action): 1.5/5",
        body: "Disruption's worst matchup. Purge the Foe can condemn units (they can't go into reserves or embark), wins the trade of kills and can pin a unit in place, and the layouts help it. The Purge the Foe review rated the same game 3.5 for Purge.",
      },
      {
        vs: PA, heading: "Disruption vs Priority Assets (Locate and Deny): 2/5",
        body: "Hard to call, with a slight edge to Priority Assets, whose actions score easily.",
      },
      {
        vs: REC, heading: "Disruption vs Reconnaissance (Smoke and Mirrors): 2/5",
        body: "Reconnaissance can reach roughly 43 primary points without much trouble, so Disruption has to out-score that.",
      },
    ],
  },
  {
    url: "https://www.tabletopbattles.com/40k-11th-edition-force-disposition-review-purge-the-foe/",
    title: "[40K] 11th Edition Force Disposition Review: Purge the Foe",
    published: "2026-06-03",
    side: PTF,
    overview:
      "The review's overall score is 3.6 out of 5, and the reviewers' pick for the strongest disposition: it rewards killing units and holding objectives, which every army already does, and single big central objectives suit it. Ratings for the Purge the Foe player: vs Take and Hold 5, vs Disruption 3.5, mirror 3, vs Reconnaissance 3, vs Priority Assets 2.5, so Priority Assets is the one to plan for.",
    matchups: [
      {
        vs: TH, heading: "Purge the Foe vs Take and Hold (Unstoppable Force): 5/5",
        body: "The best matchup in the reviews. Every layout has one big central objective, so Purge scores steadily by killing a unit, holding an objective and walking onto another each turn, while keeping Take and Hold off the centre.",
      },
      {
        vs: PTF, heading: "Purge the Foe mirror (Meatgrinder): 3/5",
        body: "Whoever kills more and protects their home objective wins. Don't give away cheap kills, bring durable units, and going second helps.",
      },
      {
        vs: REC, heading: "Purge the Foe vs Reconnaissance (Consecrate): 3/5",
        body: "Even. Purge can't sit back or it loses on primary, so it wants fast melee or shooting units that kill and end on an objective in the same turn. Heroic Intervention is the hidden weapon.",
      },
      {
        vs: PA, heading: "Purge the Foe vs Priority Assets (Destroyer's Wrath): 2.5/5",
        body: "Purge's hardest matchup. It hinges on move-blocking and cheap Heroic Interventions to stop Priority Assets' actions; the split central objectives in these layouts hurt Purge.",
      },
      {
        vs: DIS, heading: "Purge the Foe vs Disruption (Punishment): 3.5/5",
        body: "Disruption scores well passively, but the layouts favour Purge and it maxes primary more easily. Again, don't give up free kills.",
      },
    ],
  },
  {
    url: "https://www.tabletopbattles.com/40k-11th-edition-force-disposition-review-take-and-hold/",
    title: "[40k] 11th Edition Force Disposition Review: Take and Hold",
    published: "2026-06-02",
    side: TH,
    overview:
      "The review's overall score is 2.6 out of 5. Take and Hold is simple to play and its games are close in every matchup except Purge the Foe, which is very bad for it; Priority Assets is slightly bad. Ratings for the Take and Hold player: mirror 3, vs Disruption 3, vs Reconnaissance 3, vs Priority Assets 2.5, vs Purge the Foe 1.5. Most of its missions have one big central objective that gets shot at, so go wide with lots of cheap units.",
    matchups: [
      {
        vs: TH, heading: "Take and Hold mirror (Battlefield Dominance): 3/5",
        body: "Even. Units in the centre will die, so bring plenty of small high-OC units and infiltrators.",
      },
      {
        vs: DIS, heading: "Take and Hold vs Disruption (Determined Acquisition): 3/5",
        body: "Even. Take and Hold scores slightly more by default, but Disruption has more control over its scoring, especially on Hammer and Anvil and Crucible of Battle. Charge their action units early and break their hold on the far objective.",
      },
      {
        vs: PTF, heading: "Take and Hold vs Purge the Foe (Immovable Object): 1.5/5",
        body: "An uphill fight. Deny Purge first-turn kills, play cagey, and use strategic reserves and Rapid Ingress.",
      },
      {
        vs: PA, heading: "Take and Hold vs Priority Assets (Inescapable Dominion): 2.5/5",
        body: "Take and Hold can score about 44 just by sitting on objectives, but Priority Assets scores even more easily, so the edge goes to them. Deny early kills and don't overextend.",
      },
      {
        vs: REC, heading: "Take and Hold vs Reconnaissance (Purge and Secure): 3/5",
        body: "Even. Don't feed Reconnaissance units, and spread out to stop it scoring for being in all four table quarters.",
      },
    ],
  },
  {
    url: "https://www.tabletopbattles.com/40k-11th-edition-force-disposition-review-priority-assets/",
    title: "[40K] 11th Edition Force Disposition Review: Priority Assets",
    published: "2026-06-04",
    side: PA,
    overview:
      "The review's overall score is 3.3 out of 5 (3.1 if you agree with the reviewer who rated the Purge matchup lower): above average, and the best of the action-heavy dispositions. Ratings for the Priority Assets player: vs Disruption 4, vs Take and Hold 3.5, vs Purge the Foe 3, vs Reconnaissance 3, mirror 3. Its actions are easy as long as it isn't locked out of the terrain.",
    matchups: [
      {
        vs: TH, heading: "Priority Assets vs Take and Hold (Secure Asset): 3.5/5",
        body: "Knife-edge: both sides score a lot by default, and steady scoring narrowly favours Priority Assets, but on the Dawn of War layout it is easier to get run over. Lots of 5-model OC2 units in transports help.",
      },
      {
        vs: PTF, heading: "Priority Assets vs Purge the Foe (Vital Link): 3/5",
        body: "Anywhere from 2 to 3.5 depending on the list. Purge's answer is to kill you and block you off the central objectives, so one very durable unit that can hold the middle makes it much easier.",
      },
      { vs: PA, heading: "Priority Assets mirror (Sabotage): 3/5", body: "Even. The side with more cheap chaff units to spend usually comes out ahead." },
      {
        vs: DIS, heading: "Priority Assets vs Disruption (Extract Relic): 4/5",
        body: "Favours Priority Assets: its sensor-sweep action scores easily even if both sides trade early. Bring durable units with many models on big bases to move-block.",
      },
      {
        vs: REC, heading: "Priority Assets vs Reconnaissance (Vanguard Operation): 3/5",
        body: "Even, with both sides able to reach 40+. Use units that can hide while doing actions or are just durable, don't give away kills, and finish the game in Reconnaissance's half, ideally on its home objective.",
      },
    ],
  },
  {
    url: "https://www.tabletopbattles.com/40k-11th-edition-force-disposition-review-reconnaissance/",
    title: "[40k] 11th Edition Force Disposition Review: Reconnaissance",
    published: "2026-06-05",
    side: REC,
    overview:
      "The review's overall score is 3.5 out of 5 (3.3 if the Priority Assets matchup is called even). Ratings for the Reconnaissance player: vs Disruption 4, vs Priority Assets 4, vs Take and Hold 3.5, mirror 3, vs Purge the Foe 2.5. It thrives on board control and actions against other action-heavy armies, but hard-hitting Purge the Foe lists punish a fragile, mobile list.",
    matchups: [
      {
        vs: TH, heading: "Reconnaissance vs Take and Hold (Reconnaissance Sweep): 3.5/5",
        body: "Reconnaissance scores for where it stands, like being in all four table quarters, rather than for holding objectives, so it can give up the defended middle. It isn't higher because Take and Hold is well rewarded for attacking. Bring fast units and lots of them.",
      },
      {
        vs: PTF, heading: "Reconnaissance vs Purge the Foe (Triangulation): 2.5/5",
        body: "A list check: Purge brings heavier hitters than a light skirmishing list can stand up to. Mobile units and wide screens help.",
      },
      {
        vs: REC, heading: "Reconnaissance mirror (Gather Intel): 3/5",
        body: "Even, decided by movement, screening your home area and trading cheap units to stop the other side's actions.",
      },
      {
        vs: DIS, heading: "Reconnaissance vs Disruption (Surveil the Foe): 4/5",
        body: "Reconnaissance can wipe Disruption's markers just by ending moves near the objective terrain, scoring steadily while denying Disruption's points.",
      },
      {
        vs: PA, heading: "Reconnaissance vs Priority Assets (Search and Scour): 4/5",
        body: "The layouts funnel play through three central objectives, so Priority Assets' action units have to walk into Reconnaissance's guns. Bring lots of damage and zoning.",
      },
    ],
  },
];

const NORMIES = {
  url: "https://www.tabletopbattles.com/warhammer-40k-dispositions-for-normies/",
  title: "Warhammer 40K: Dispositions for Normies",
  published: "2026-07-01",
};

const BEGINNER: { side: Disposition; heading: string; body: string }[] = [
  {
    side: TH, heading: "Take and Hold for beginners",
    body: "The simplest disposition, good for new players: put units on objectives. It likes layouts with two central objectives. Standing in objective terrain leaves it exposed to shooting armies, and a single central objective bunches it up for melee armies. Build with lots of cheap high-OC battleline, or go tough with big-footprint units like Knights or Custodes.",
  },
  {
    side: PTF, heading: "Purge the Foe for beginners",
    body: "Rewards killing, which armies already do; a big central ruin is ideal. It struggles against very durable armies such as Knights and on tables with poor sightlines, and it has to be aggressive from turn one. Build with the killiest units plus a few cheap fast ones for secondaries and stealing the enemy home objective.",
  },
  {
    side: REC, heading: "Reconnaissance for beginners",
    body: "About movement and board control: table quarters, actions and spotting enemy units, like farming points with little worker units. Its units are cheap and fragile, so pace them out and keep them hidden. Infiltrators and Deep Strikers are great.",
  },
  {
    side: DIS, heading: "Disruption for beginners",
    body: "Sneaky aggression, a mix of Purge the Foe and Reconnaissance with complicated missions. Suits tricky armies like Aeldari, Genestealer Cults, Raven Guard and Drukhari. Build flexible: infiltrators, fast units, Lone Operatives, and detachments that let units do actions and still shoot.",
  },
  {
    side: PA, heading: "Priority Assets for beginners",
    body: "Actions on objectives, often in the opponent's half, plus holding more objectives or killing units in the centre; probably the strongest action disposition. It's in trouble if shut out of midfield. Build with cheap action units, ideally OC2 or more, and one very durable unit to camp the centre.",
  },
];

/** Every note, review by review: each review's overview first, then its matchups; then the beginner's guide. */
export const MATCHUP_NOTES: MatchupNote[] = [
  ...REVIEWS.flatMap((r): MatchupNote[] => [
    {
      url: r.url, title: r.title, source: TTB, published: r.published, heading: "Overall verdict", body: r.overview,
      dispositions: [r.side], side: r.side, overview: true,
    },
    ...r.matchups.map((m) => ({
      url: r.url, title: r.title, source: TTB, published: r.published, heading: m.heading, body: m.body,
      dispositions: m.vs === r.side ? [r.side] : [r.side, m.vs], side: r.side,
    })),
  ]),
  {
    ...NORMIES, source: TTB, heading: "How dispositions work",
    body: "Each detachment has a disposition, and you pick one of your detachments' dispositions for your army (3 detachment points at 2,000 points). The two players' dispositions decide each side's mission, each with three layouts, and at tournaments you keep one disposition all event. The guide suggests learning one or two dispositions that suit the detachments you like; hordes like Genestealer Cults find actions easier than Custodes do.",
    dispositions: [],
  },
  ...BEGINNER.map((b): MatchupNote => ({ ...NORMIES, source: TTB, heading: b.heading, body: b.body, dispositions: [b.side], side: b.side })),
];
