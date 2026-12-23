import { describe, expect, it } from "vitest";
import { changeSource, changeSourcesFor, d1ChangeStore, isChangeQuestion, keywords, MAX_CHANGE_CHARS, MAX_CHANGE_SOURCES, newestFirst, pickChanges, questionFactions, type ChangeRow } from "../src/changes";
import { Glossary } from "../src/glossary";
import { citationLabel } from "../src/render";
import { sqliteD1 } from "./d1-sqlite";
import { FakeSearch, MemoryStore } from "./fakes";
import { retrieve } from "../src/retrieve";
import { buildUserMessage } from "../src/answer";

let nextId = 1;
const row = (over: Partial<ChangeRow>): ChangeRow => ({
  id: nextId++, source: "document", ref: "slate", version: "slate-1.pdf", title: "Balance Dataslate",
  url: "https://assets.example/slate.pdf", released: "2026-12-09", faction: null, heading: null, page: 1, added: "", removed: "", ...over,
});

describe("isChangeQuestion", () => {
  it.each([
    "What are the biggest changes in the December dataslate?",
    "What changed for Space Wolves in the dataslate?",
    "Did Guilliman go up in points?",
    "any changes to Orks?",
    "what got nerfed this update",
    "points changes for necrons",
    "What's changed with Stealth?",
    "Were Eradicators nerfed?",
    "Did Boyz cost more after the update?",
    "how did CSM recently change?",
    "How has the Chaos Space Marines army changed?",
    "Has Abaddon changed?",
    "Did Orks change at all?",
    "what got updated for Necrons?",
    "Any recent changes for Tau?",
    "Was Ghaz updated recently?",
  ])("%s", (q) => expect(isChangeQuestion(q)).toBe(true));

  it.each([
    "Do buffs from two auras stack?",
    "Does it cost more CP to use a stratagem twice?",
    "Can I fire overwatch in my own turn?",
    "How does Stealth work against Ignores Cover?",
    "Can Thunderwolves move through ruins?",
    "How does Stealth change the hit roll?",
    "If a unit has made a Normal move and changed its formation, can it shoot?",
    "What happens if the target changed after I declared the charge?",
    "Can a unit change its target after shooting?",
  ])("not: %s", (q) => expect(isChangeQuestion(q)).toBe(false));
});

describe("questionFactions", () => {
  it("finds the armies a question names, with a chapter's main army", () => {
    expect([...questionFactions("What changed for Space Wolves?", Glossary.builtin)].sort()).toEqual(["space-marines", "space-wolves"]);
    expect([...questionFactions("Any changes to the Smurfs?", Glossary.builtin)].sort()).toEqual(["space-marines", "ultramarines"]);
    expect([...questionFactions("What are the biggest changes?", Glossary.builtin)]).toEqual([]);
  });
});

describe("pickChanges", () => {
  it("leaves out tables of contents and terrain diagrams, but not other short or layout changes", () => {
    const rows = [
      row({ ref: "companion", version: "v1", released: "2026-12-01", heading: "Generating CP", added: "One a round." }),
      row({ ref: "companion", version: "v2", heading: "Layout a Vital Link Consecrate", added: '34 AB EF GH CD 7" VS' }),
      row({ ref: "companion", version: "v2", heading: "FORCE DISPOSITION MISSION LAYOUT B VITAL LINK", page: null, removed: '35 AB EF 4" VS' }),
      row({ ref: "companion", version: "v2", heading: "Contents", added: "Orks 70", removed: "Orks 68" }),
      row({ heading: "Contents", added: "Each player gains 2CP." }), // an unheaded page after the contents
      row({ ref: "companion", version: "v2", heading: "Terrain Layouts Layouts Updated", added: "Take and Hold vs Disruption - Layout B" }),
      row({ heading: "BOYZ", added: 'M T SV 6" 5 5+' }),
    ];
    const picked = pickChanges(rows, new Set(), []);
    expect(picked.map((p) => p.row.heading)).toEqual(["Contents", "Terrain Layouts Layouts Updated", "BOYZ", "Generating CP"]);
    expect(picked[3]!.row.added).toContain("From the 2026-12-01 version"); // still known to be an older version's
  });

  it("gives a comparison only the room its text needs, and still sends it whole", () => {
    for (const [added, removed] of [["New wording.", "Old."], ["New.", "A much longer old wording than the new."], ["", "Gone."], ["Only new.", ""]] as const) {
      const [p] = pickChanges([row({ heading: "RULE", added, removed })], new Set(), []);
      expect(p!.chars).toBeLessThan(150);
      const { text } = changeSource(p!, "C1");
      if (added) expect(text).toContain(`Added or reworded: ${added}`);
      if (removed) expect(text).toContain(`Removed: ${removed}`);
    }
  });

  it("still gives every army a turn after dozens of short general changes, and them the slots no army needs", () => {
    const general = Array.from({ length: 90 }, (_, i) => row({ source: "official-log", heading: `RULE ${i}`, added: "A short change." }));
    const armies = Array.from({ length: 30 }, (_, i) => row({ faction: `army-${i}`, heading: "DATASHEETS", added: "Boyz." }));
    const covered = (picked: ReturnType<typeof pickChanges>) => new Set(picked.map((p) => p.row.faction).filter(Boolean)).size;
    expect(covered(pickChanges([...general, ...armies], new Set(), []))).toBe(30);
    expect(pickChanges([...general.slice(0, 70), armies[0]!], new Set(), [])).toHaveLength(71);
    // Army rows the question's words already brought in need no place kept: 80 - 30 are left for core changes.
    expect(pickChanges([...general, ...armies], new Set(), ["boyz"]).filter((p) => !p.row.faction)).toHaveLength(50);
    // Every army has two first rows (errata and points), and the core changes still get in.
    const all = Array.from({ length: 39 }, (_, i) => ["Errata", "Points"].map((heading) => row({ source: "official-log", faction: `army-${i}`, heading, added: "Boyz." }))).flat();
    const picked = pickChanges([...general.slice(0, 30), ...all], new Set(), []);
    expect(picked.filter((p) => !p.row.faction)).toHaveLength(30);
    expect(covered(picked)).toBe(25);
  });

  const rows = [
    row({ heading: "CORE RULES", added: "Deep Strike now 6 inches." }),
    row({ faction: "orks", heading: "DATASHEETS", added: "Boyz cost 80 points." }),
    row({ faction: "orks", heading: "DETACHMENTS", added: "Waaagh! lasts longer." }),
    row({ faction: "space-wolves", heading: "DATASHEETS", added: "Logan Grimnar gets Strategic Commander." }),
    row({ faction: "space-marines", heading: "DATASHEETS", added: "Roboute Guilliman goes up 20 points." }),
    row({ heading: "UNIVERSAL RULES", added: "Space Wolves Thunderwolf Cavalry may move through vehicles." }),
  ];

  it("gives one army its own changes, its main army's, and general ones that name it", () => {
    const picked = pickChanges(rows, new Set(["space-wolves", "space-marines"]), []).map((p) => p.row.added);
    expect(picked.sort()).toEqual([
      "Logan Grimnar gets Strategic Commander.", "Roboute Guilliman goes up 20 points.", "Space Wolves Thunderwolf Cavalry may move through vehicles.",
    ]);
  });

  it("gives an overview: what the question names, then general changes, then every army in turn", () => {
    const picked = pickChanges(rows, new Set(), ["guilliman"]).map((p) => p.row.added);
    expect(picked).toEqual([
      "Roboute Guilliman goes up 20 points.",
      "Deep Strike now 6 inches.",
      "Space Wolves Thunderwolf Cavalry may move through vehicles.",
      "Boyz cost 80 points.",
      "Logan Grimnar gets Strategic Commander.",
      "Waaagh! lasts longer.",
    ]);
  });

  it("leaves every army room in an overview, however many core changes there are", () => {
    const core = Array.from({ length: 40 }, (_, i) => row({ id: 1000 + i, source: "official-log", faction: null, heading: "Core Rules – Errata", added: "x".repeat(1_200) }));
    const army = ["orks", "necrons", "tyranids"].map((faction, i) => row({ id: 2000 + i, faction, added: "An army change." }));
    const picked = pickChanges([...core, ...army], new Set(), []);
    expect(picked.filter((p) => p.row.faction).length).toBe(3);
    expect(picked.filter((p) => !p.row.faction).reduce((n, p) => n + p.chars, 0)).toBeLessThanOrEqual(MAX_CHANGE_CHARS / 2 + 1_200);
  });

  it("gives every army's points a place in an overview's first round, after its top rule change", () => {
    const armies = ["orks", "necrons", "tyranids"];
    const rows = armies.flatMap((faction, i) => [
      row({ id: 3000 + i, source: "official-log", faction, heading: "Codex – Errata", added: "e".repeat(900) }),
      row({ id: 3100 + i, source: "official-log", faction, heading: "Codex – Errata", added: "f".repeat(900) }),
      row({ id: 3200 + i, source: "official-log", faction, heading: "Points", added: "p".repeat(900) }),
    ]);
    const picked = pickChanges(rows, new Set(), []);
    expect(picked.slice(0, 6).map((p) => p.row.heading)).toEqual(["Codex – Errata", "Points", "Codex – Errata", "Points", "Codex – Errata", "Points"]);
    expect(picked[1]!.chars).toBeLessThan(picked[0]!.chars);
  });

  it("counts a short change at its own length, not its whole allowance", () => {
    const picked = pickChanges([row({ id: 1, source: "official-log", faction: "orks", added: "Short." })], new Set(), []);
    expect(picked[0]!.chars).toBe("Short.".length);
  });

  it("matches the question's words whole, give or take a plural", () => {
    const rows = [row({ id: 1, faction: "orks", heading: "Core Stratagems – Errata", added: "a" }), row({ id: 2, faction: "necrons", heading: "Datasheets", added: "b" })];
    expect(pickChanges(rows, new Set(), ["stratagem"])[0]!.row.id).toBe(1);
    expect(pickChanges(rows, new Set(), ["data"]).map((p) => p.row.id)).toEqual([1, 2]);
  });

  it("stays inside its text budget", () => {
    const many = Array.from({ length: 200 }, (_, i) => row({ faction: "orks", added: "x".repeat(2000) + i }));
    const picked = pickChanges(many, new Set(["orks"]), []);
    expect(picked.length).toBeLessThanOrEqual(MAX_CHANGE_SOURCES);
    expect(picked.reduce((n, p) => n + p.chars, 0)).toBeLessThanOrEqual(MAX_CHANGE_CHARS);
  });
});

describe("keywords", () => {
  it("keeps the words worth searching for", () => {
    expect(keywords("Did Guilliman go up in points in the dataslate?")).toEqual(["guilliman"]);
  });
});

describe("changeSource", () => {
  it("cites a document change by page and an article by its page on the site", () => {
    const doc = changeSource({ row: row({ faction: "orks", heading: "DATASHEETS", page: 7, added: "Boyz 80.", removed: "Boyz 85." }), chars: 900 }, "S1");
    expect(doc).toMatchObject({ kind: "change-log", heading: "Orks – DATASHEETS", url: "https://assets.example/slate.pdf#page=7", text: "Added or reworded: Boyz 80.\nRemoved: Boyz 85." });
    expect(citationLabel(doc)).toBe("Balance Dataslate, p. 7, Orks – DATASHEETS");
    const art = changeSource({ row: row({ source: "article", ref: "https://w.example/a/", url: "https://w.example/a/", title: "December update", faction: "death-guard", heading: "Death Guard", page: null, added: "Mortarion goes up." }), chars: 900 }, "S2");
    expect(art).toMatchObject({ kind: "update-article", url: "https://w.example/a/", page: 0 });
    expect(citationLabel(art)).toBe("Warhammer Community: December update, Death Guard");
    const other = changeSource({ row: row({ faction: "space-marines", heading: "Chaos Space Marines allies", page: 2, added: "x." }), chars: 900 }, "S3");
    expect(other.heading).toBe("Space Marines – Chaos Space Marines allies");
  });
});

describe("newestFirst", () => {
  it("keeps an older version's changes, saying which version they came from, cited as the newest without a page", () => {
    const v2 = row({ ref: "orks", version: "v2", released: "2026-12-01", faction: "orks", heading: "DATASHEETS", page: 12, added: "Boyz T5." });
    const v3 = row({ ref: "orks", version: "v3", released: "2026-12-09", faction: "orks", heading: "DATASHEETS", page: 14, added: "Nobz 2W." });
    const art = row({ source: "article", ref: "https://a.example/", version: "h", faction: "orks", heading: "Orks", page: null, added: "Cheaper." });
    expect(newestFirst([v3, v2, art]).map((r) => [r.added, r.version, r.page])).toEqual([
      ["Nobz 2W.", "v3", 14],
      ["(From the 2026-12-01 version; the 2026-12-09 version may have changed this section again.) Boyz T5.", "v3", null],
      ["Cheaper.", "h", null],
    ]);
  });
});

describe("changeSourcesFor (D1)", () => {
  const ins = (raw: ReturnType<typeof sqliteD1>["raw"]) => raw.prepare(
    `INSERT INTO rule_changes (source, ref, version, title, url, released, faction, heading, page, added, removed, created_at)
     VALUES (?, 'r', 'v', 'Balance Dataslate', 'https://x.example/s.pdf', ?, ?, 'H', 3, ?, '', '')`,
  );
  const NOW = new Date("2026-12-09T09:00:00Z");

  it("reads the latest update's changes for a change question, with what the changelog holds, and nothing otherwise", async () => {
    const { d1, raw } = sqliteD1();
    ins(raw).run("document", "2026-12-09", "orks", "Boyz cost 80 points.");
    ins(raw).run("article", "2026-12-08", "orks", "Orks get cheaper.");
    ins(raw).run("document", "2026-12-09", "necrons", "Necron change.");
    ins(raw).run("document", "2026-06-01", "orks", "An old change from June.");
    raw.prepare("INSERT INTO doc_releases (doc_id, doc_version, title, released, status, changes, compared_at) VALUES ('r', 'v', 'Balance Dataslate', '2026-12-09', 'new-document', 3, '')").run();
    raw.prepare("INSERT INTO update_articles (url, title, published, hash, fetched_at) VALUES ('https://a.example/', 'December update', '2026-12-08', 'h', '')").run();
    const store = d1ChangeStore(d1);
    const got = await changeSourcesFor("What changed for Orks?", store, Glossary.builtin, NOW);
    expect(got!.sources.map((s) => s.text)).toEqual(["Added or reworded: Boyz cost 80 points.", "Orks get cheaper."]);
    expect(got!.status).toEqual({
      today: "2026-12-09",
      latestLog: null,
      latestDocuments: { released: "2026-12-09", titles: ["Balance Dataslate"] },
      latestArticles: [{ published: "2026-12-08", title: "December update" }],
    });
    expect(await changeSourcesFor("Can Orks fire overwatch?", store, Glossary.builtin, NOW)).toBeNull();
  });

  it("says so when no update is indexed yet, and answers from the previews when only they are", async () => {
    const { d1, raw } = sqliteD1();
    const store = d1ChangeStore(d1);
    const empty = await changeSourcesFor("What are the biggest changes in the dataslate?", store, Glossary.builtin, NOW);
    expect(empty).toEqual({ sources: [], rows: [], status: { today: "2026-12-09", latestLog: null, latestDocuments: null, latestArticles: [] } });
    const msg = buildUserMessage("q", { sources: [], notes: [], changelog: empty!.status });
    expect(msg).toContain("<changelog_status>\nToday: 2026-12-09.\nNo update's documents have been compared yet");

    ins(raw).run("article", "2026-12-08", null, "Deep Strike changes.");
    raw.prepare("INSERT INTO update_articles (url, title, published, hash, fetched_at) VALUES ('https://a.example/', 'Core Rules updates', '2026-12-07', 'h', '')").run();
    const previews = await changeSourcesFor("What are the biggest changes in the dataslate?", store, Glossary.builtin, NOW);
    expect(previews!.sources.map((s) => s.kind)).toEqual(["update-article"]);
  });
});

describe("retrieve with the changelog", () => {
  it("puts an update's changes first for a change question, numbered with the rules after them", async () => {
    const store = new MemoryStore();
    const rules = { id: "core:1:5:0", doc_id: "core", page: 5, heading: "DEEP STRIKE", text: "Set up more than 9\" away.", doc_version: "1", title: "Core Rules", url: "https://x.example/core.pdf", current_file: "1", category: "core-rules-and-key-downloads", last_updated: "2026-06-01", on_update_page: 0 };
    store.chunks.set(rules.id, rules);
    const withChanges = Object.assign(store, {
      async changelogStatus() { return { latestDocuments: { released: "2026-12-09", titles: ["Balance Dataslate"] }, latestArticles: [] }; },
      async ruleChanges() { return [row({ heading: "CORE RULES", added: "Deep Strike: 6 inches." })]; },
    });
    const search = new FakeSearch();
    search.ruleHits = [{ id: rules.id, score: 0.9 }];
    const ctx = await retrieve("What are the biggest changes in the dataslate?", search, withChanges);
    expect(ctx.sources.map((s) => [s.key, s.kind])).toEqual([["S1", "change-log"], ["S2", "core-rules"]]);
    expect(buildUserMessage("q", ctx)).toContain('<source id="S1" kind="change-log" updated="2026-12-09">\nBalance Dataslate | page 1 | CORE RULES\nAdded or reworded: Deep Strike: 6 inches.');
    expect(ctx.changelog?.latestDocuments?.released).toBe("2026-12-09");
    const plain = await retrieve("How does Deep Strike work?", search, withChanges);
    expect(plain.sources.map((s) => s.kind)).toEqual(["core-rules"]);
    expect(plain.changelog).toBeUndefined();
  });
});

describe("the official update log", () => {
  it("comes first, anchors the update, is cited as the log, and skips rows still being written", async () => {
    const { d1, raw } = sqliteD1();
    const ins = raw.prepare(
      `INSERT INTO rule_changes (source, ref, version, title, url, released, faction, heading, page, added, removed, created_at)
       VALUES (?, ?, 'v', ?, 'https://x.example/', '2026-12-09', 'necrons', ?, ?, ?, '', '')`,
    );
    ins.run("article", "https://a.example/", "December update", "Necrons", null, "Necrons get cheaper.");
    ins.run("document", "np", "Faction Pack: Necrons", "Datasheets", 29, "Add Strategic Commander.");
    ins.run("official-log", "log#v1.7", "Warhammer 40,000 rules update log v1.7", "Codex: Necrons – Errata", null, "Reanimation Protocols: change to D3+1.");
    ins.run("official-log", "log#v1.8#pending", "Warhammer 40,000 rules update log v1.8", "Codex: Necrons – Errata", null, "Half-written row.");
    raw.prepare("INSERT INTO update_log_versions (version, released, hash, fetched_at) VALUES ('v1.7', '2026-12-09', 'h', '')").run();
    const got = await changeSourcesFor("What changed for Necrons?", d1ChangeStore(d1), Glossary.builtin, new Date("2026-12-09T20:00:00Z"));
    expect(got!.status.latestLog).toEqual({ version: "v1.7", released: "2026-12-09" });
    expect(got!.sources.map((s) => s.kind)).toEqual(["update-log", "change-log", "update-article"]);
    expect(citationLabel(got!.sources[0]!)).toBe("Warhammer 40,000 rules update log v1.7, Codex: Necrons – Errata");
    expect(buildUserMessage("q", { sources: got!.sources, notes: [], changelog: got!.status })).toContain(
      "Current version of Games Workshop's official rules update log: v1.7, 2026-12-09.",
    );
  });
});
