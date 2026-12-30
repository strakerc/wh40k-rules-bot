import { describe, expect, it, vi } from "vitest";
import { buildUserMessage, SYSTEM_PROMPT } from "../src/answer";
import { classifyChunk, ruleTerms, termMatches } from "../src/authority";
import { MAX_EXTRA_AMENDMENTS, RULES_TOP_K, retrieve } from "../src/retrieve";
import { citationLabel } from "../src/render";
import { APP_ONLY_CORE_RULES_DOC, d1Store, RULES_APPENDIX_DOC, type ChunkRow } from "../src/store";
import { sqliteD1 } from "./d1-sqlite";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

// Shaped like the live Death Guard faction pack: base rules on page 2, its rules updates on page 7.
const DG = "dg:4216a6b0";
const dg = (id: string, over: Partial<ChunkRow>) =>
  chunk(`${DG}:${id}`, {
    doc_id: "dg", doc_version: "dg_v13.pdf", current_file: "dg_v13.pdf", title: "Faction Pack: Death Guard",
    url: "https://assets.warhammer-community.com/dg_v13.pdf", category: "faction-packs", last_updated: "2026-09-30", ...over,
  });

const baseStratagem = dg("2:3", {
  page: 2, heading: "STINKING MIRE 1CP",
  text: "MORTARION'S HAMMER STRATAGEM WHEN: Your opponent's Charge phase. TARGET: One friendly DEATH GUARD unit. EFFECT: Enemy units have -2 to charge rolls.",
});
const update = dg("7:2", {
  page: 7, heading: "MORTARION’S HAMMER DETACHMENT",
  text: "Stinking Mire Stratagem, Target and Effect Sections Change to: ‘TARGET: One friendly unengaged DEATH GUARD VEHICLE unit. EFFECT: … has ‑1 to charge rolls.’",
});
const faq = dg("8:1", { page: 8, heading: "FAQS", text: "Q: Does Spore-laced Shock Waves inflict mortal wounds every turn? A: No." });

const core = (id: string, over: Partial<ChunkRow> = {}) =>
  chunk(`core:8916c76c:${id}`, { doc_id: "core", title: "Core Rules", heading: "NORMAL FIGHT 12.05", text: "ELIGIBLE IF: Your unit is engaged.", ...over });
const universal = chunk("uru:6ef8b4cc:1:5", {
  doc_id: "uru", title: "Universal Rules Updates", last_updated: "2026-08-26", heading: "MOVE TYPES FOR DISEMBARKING UNITS",
  text: "If a rule allows a unit to disembark from a TRANSPORT model that made an advance move, that unit makes a shock disembark move (18.07).",
});

describe("classifyChunk", () => {
  it("tells core rules, faction rules, rules updates and FAQs apart", () => {
    expect(classifyChunk(core("40:5"))).toBe("core-rules");
    expect(classifyChunk(baseStratagem)).toBe("faction-rules");
    expect(classifyChunk(update)).toBe("rules-update");
    expect(classifyChunk(dg("7:1", { heading: "UPDATES ARMY RULES", text: "Nurgle's Gift, Contagion Range Section Add 'Contagion Range cannot be greater than 12\"'." }))).toBe("rules-update");
    expect(classifyChunk(faq)).toBe("faq");
    expect(classifyChunk(universal)).toBe("rules-update");
    expect(classifyChunk(chunk("bc:1:0", { title: "Balance Dataslate", heading: "ADEPTUS ASTARTES", text: "Oath of Moment: re-roll hits." }))).toBe("rules-update");
    expect(classifyChunk(chunk("mfm:1:0", { title: "Munitorum Field Manual", heading: "DEATH GUARD", text: "Plague Marines 90 pts" }))).toBe("other");
  });

  it("counts a chunk continued after a rules updates heading on its page as part of the update", () => {
    const continuation = dg("7:6", { heading: "DATASHEETS", text: "enemy units, it can make a Normal move of up to 5\"." });
    expect(classifyChunk(continuation)).toBe("faction-rules");
    expect(classifyChunk({ ...continuation, on_update_page: 1 })).toBe("rules-update");
  });

  it("keeps event companions, legends and Rapid Ingress summaries out of the amendments", () => {
    const doubles = chunk("dbl:1:4:2", {
      category: "event-companions", title: "Warhammer Doubles - Event Companion", heading: "CORE RULES CHANGES",
      text: "Warhammer Doubles Events use the following Core Rules modifications: Change to: each force gains 1CP.",
    });
    expect(classifyChunk(doubles)).toBe("event-rules");
    expect(classifyChunk(dg("9:0", { heading: "WA R HA M M E R L E G E N D S DEATH GUARD POSSESSED", text: "KEYWORDS: Infantry" }))).toBe("legends");
    expect(classifyChunk(chunk("ri::bd:1:0", { category: "rapid-ingress", title: "Rapid Ingress summary: X", text: "Change to: …" }))).toBe("unofficial-summary");
    expect(classifyChunk(chunk("wp::dg:1:0", { category: "wahapedia", title: "Wahapedia: Death Guard", heading: "FAQS", text: "Q: x? A: y. Change to: z" }))).toBe("community-reference");
  });
});

describe("ruleTerms", () => {
  it("takes the rule's name from its online FAQs and errata", () => {
    expect(ruleTerms(["24.18 [Ignores Crumbs]: Errata", "05.02 Snack Rolls: FAQs"])).toEqual(["24.18", "Ignores Crumbs", "05.02", "Snack Rolls"]);
  });

  it("turns found headings into rule names and section numbers to search updates for", () => {
    expect(ruleTerms(["STINKING MIRE 1CP", "NORMAL FIGHT 12.05", "LANCET OF THE WORLDSORE UPGRADE"])).toEqual([
      "STINKING MIRE", "12.05", "NORMAL FIGHT", "LANCET OF THE WORLDSORE",
    ]);
  });

  it("splits joined headings, cleans PDF debris and drops generic ones", () => {
    expect(ruleTerms(["CONTAGION ENGINES DETACHMENT RULES WARPED AND RUSTED ANIMUS"])).toEqual(["CONTAGION ENGINES", "WARPED AND RUSTED ANIMUS"]);
    expect(ruleTerms(["3\ufffd\bFIGHT\b12.04", "DATASHEETS", "ABILITIES", "FAQS", null, "WA R HA M M E R L E G E N D S DAEMONHOST"])).toEqual([
      "12.04", "FIGHT", "DAEMONHOST",
    ]);
  });

  it("matches across curly apostrophes and PDF hyphens", () => {
    expect(termMatches(update, ["Mortarion's Hammer", "stinking mire", "Lone Operative"])).toBe(2);
    expect(termMatches(dg("7:9", { text: "FOETID BLOAT‑DRONE" }), ["Foetid Bloat-Drone"])).toBe(1);
    expect(termMatches(dg("7:9", { text: "see 112.05 and 12.050; it CHARGED" }), ["12.05", "CHARGE"])).toBe(0);
    expect(termMatches(dg("7:9", { text: "a normal\nfight (12.05)." }), ["NORMAL FIGHT", "12.05"])).toBe(2);
  });
});

describe("retrieve with conflicting rules", () => {
  function setup(chunks: ChunkRow[], hits: string[]) {
    const store = new MemoryStore();
    for (const c of chunks) store.chunks.set(c.id, c);
    const search = new FakeSearch();
    search.ruleHits = hits.map((id, i) => ({ id, score: 0.9 - i * 0.01 }));
    return { store, search };
  }

  it("cites chunks indexed with the PDF's raw heading characters as section number and title", async () => {
    const raw = core("36:2", { page: 36, heading: "2\ufffd\u0008CHARGE\u000811.02" });
    const { store, search } = setup([raw], [raw.id]);
    const ctx = await retrieve("How far can I charge?", search, store);
    expect(citationLabel(ctx.sources[0]!)).toBe("Core Rules, p. 36, 11.02 Charge");
  });

  it("adds the rules update that rewrote a stratagem, even when the vector search missed it", async () => {
    const { store, search } = setup([baseStratagem, update, faq, core("40:5")], [baseStratagem.id]);
    const ctx = await retrieve("What does Stinking Mire do?", search, store);
    expect(ctx.sources.map((s) => [s.key, s.chunkId, s.kind])).toEqual([
      ["S1", baseStratagem.id, "faction-rules"],
      ["S2", update.id, "rules-update"],
    ]);

    const msg = buildUserMessage("What does Stinking Mire do?", ctx);
    expect(msg).toContain('<source id="S1" kind="faction-rules" updated="2026-09-30">\nFaction Pack: Death Guard | page 2 | Stinking Mire 1CP');
    expect(msg).toContain('<source id="S2" kind="rules-update" updated="2026-09-30">\nFaction Pack: Death Guard | page 7 | Mortarion’s Hammer Detachment');
  });

  it("keeps rules updates and FAQs from lower vector hits, but not other lower hits", async () => {
    const top = Array.from({ length: RULES_TOP_K }, (_, i) => core(`${i + 1}:0`, { heading: `RULE ${i}`, text: `rule ${i}` }));
    const lowFaction = dg("3:0", { heading: "PLAGUEVEIL UPGRADE", text: "This unit has -3\" detection range." });
    const { store, search } = setup([...top, lowFaction, faq], [...top.map((c) => c.id), lowFaction.id, faq.id]);
    const ctx = await retrieve("q", search, store);
    expect(ctx.sources).toHaveLength(RULES_TOP_K + 1);
    expect(ctx.sources.at(-1)!.chunkId).toBe(faq.id);
    expect(ctx.sources.at(-1)!.kind).toBe("faq");
  });

  it("prefers the rule's own document, then core and universal updates, and caps how many are added", async () => {
    const otherFaction = (n: number) =>
      chunk(`tau:1:20:${n}`, { doc_id: "tau", title: "Faction Pack: T'au Empire", category: "faction-packs", last_updated: "2026-10-14", heading: "FAQS", text: `Q: Normal Fight ${n}? A: Yes.` });
    const others = Array.from({ length: MAX_EXTRA_AMENDMENTS }, (_, i) => otherFaction(i));
    const coreFaq = core("88:2", { heading: "FAQS", text: "Q: Can a unit make a Normal Fight after a charge? A: Yes.", on_update_page: 1 });
    const unrelated = dg("7:4", { heading: "VIRULENT VECTORIUM DETACHMENT", text: "Worldblight Detachment Rule Change to: …" });
    const ownUpdate = dg("7:5", { heading: "DATASHEETS", text: "Plague Marines, Normal Fight ability Change to: …" });
    const base = [core("40:5"), dg("4:0", { heading: "PLAGUE MARINES", text: "datasheet" })];
    const { store, search } = setup([...base, ...others, coreFaq, unrelated, ownUpdate], base.map((c) => c.id));

    const ctx = await retrieve("Can Plague Marines make a Normal Fight?", search, store);
    const added = ctx.sources.slice(base.length).map((s) => s.chunkId);
    expect(added).toHaveLength(MAX_EXTRA_AMENDMENTS);
    expect(added.slice(0, 2)).toEqual([ownUpdate.id, coreFaq.id]);
    expect(added).not.toContain(unrelated.id);
  });

  it("never adds an event companion's changes to a normal game's answer", async () => {
    const doubles = chunk("dbl:1:4:2", {
      category: "event-companions", title: "Warhammer Doubles - Event Companion", heading: "GAIN CORE CP 08.02",
      text: "Each force gains 1CP. Change to: 08.02 applies per force.",
    });
    const { store, search } = setup([core("30:1", { heading: "GAIN CORE CP 08.02" }), doubles], ["core:8916c76c:30:1"]);
    const ctx = await retrieve("How much CP do I gain?", search, store);
    expect(ctx.sources.map((s) => s.chunkId)).toEqual(["core:8916c76c:30:1"]);
  });

  it("tells Claude how to apply updates over the base rule and to cite both", () => {
    expect(SYSTEM_PROMPT).toContain("Find the base rule");
    expect(SYSTEM_PROMPT).toContain("it wins over the base rule");
    expect(SYSTEM_PROMPT).toContain("the one from the most recently updated document wins");
    expect(SYSTEM_PROMPT).toContain("citing both");
    expect(SYSTEM_PROMPT).toContain("never in a normal game");
    expect(SYSTEM_PROMPT).toContain("wherever it disagrees with any official source, the official source wins");
  });
});

describe("d1Store amendment lookups (real SQLite)", () => {
  function db() {
    const { d1, raw } = sqliteD1();
    const doc = (id: string, title: string, category: string, file: string, updated: string, removed: string | null = null) =>
      raw.prepare(
        `INSERT INTO documents (object_id, title, slug, category, file, url, last_updated, r2_key, sha256, fetched_at, removed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', '', '2026-11-01', ?)`,
      ).run(id, title, id, category, file, `https://x/${file}`, updated, removed);
    const ins = (id: string, doc: string, page: number, heading: string | null, text: string, version: string) =>
      raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, ?, ?, ?, ?)").run(id, doc, page, heading, text, version);
    doc("dg", "Faction Pack: Death Guard", "faction-packs", "dg2.pdf", "2026-09-30");
    doc("core", "Core Rules", "core-rules-and-key-downloads", "core.pdf", "2026-06-01");
    doc("dbl", "Warhammer Doubles - Event Companion", "event-companions", "dbl.pdf", "2026-08-26");
    doc("gone", "Faction Pack: Gone", "faction-packs", "gone.pdf", "2026-10-30", "2026-11-01");
    ins("dg:h2:7:0", "dg", 7, "DEATH GUARD RULES UPDATES", "This section presents updates.", "dg2.pdf");
    ins("dg:h2:7:2", "dg", 7, "MORTARION’S HAMMER DETACHMENT", "Stinking Mire Stratagem Change to: ‘TARGET: One VEHICLE’", "dg2.pdf");
    ins("dg:h2:7:6", "dg", 7, "DATASHEETS", "enemy units, it can make a Normal move.", "dg2.pdf");
    ins("dg:h2:70:0", "dg", 70, "DATASHEETS", "Stinking Mire is mentioned on page 70.", "dg2.pdf");
    ins("dg:h1:7:2", "dg", 7, "MORTARION'S HAMMER DETACHMENT", "Stinking Mire Change to: old version", "dg1.pdf");
    ins("core:c:88:1", "core", 88, "REVIVED", "When a rule revives models…", "core.pdf");
    ins("core:c:88:2", "core", 88, "FAQS", "Q: Is a unit with no ranged weapons eligible to shoot? A: Yes.", "core.pdf");
    ins("dbl:d:4:1", "dbl", 4, "CORE RULES CHANGES", "Stinking Mire Change to: doubles", "dbl.pdf");
    ins("gone:g:1:0", "gone", 1, "RULES UPDATES", "Stinking Mire Change to: withdrawn", "gone.pdf");
    return d1Store(d1);
  }

  it("lists live update and FAQ text only: no old versions, removed documents, events or plain rules", async () => {
    const store = db();
    const found = await store.amendmentCandidates();
    expect(found.map((c) => c.id).sort()).toEqual(["core:c:88:2", "dg:h2:7:0", "dg:h2:7:2"]);
    expect(found.find((c) => c.id === "dg:h2:7:2")).toMatchObject({ last_updated: "2026-09-30", on_update_page: 1 });
    expect(found.map((c) => c.id)[0]).toMatch(/^dg:/); // newest document first
    expect(found.every((c) => classifyChunk(c) === "rules-update" || classifyChunk(c) === "faq")).toBe(true);
  });

  it("the SQL prefilter keeps every chunk classifyChunk calls an update or FAQ", async () => {
    const { d1, raw } = sqliteD1();
    const positives = [
      ["Faction Pack: X", "MORTARION’S HAMMER DETACHMENT", "Stinking Mire Change to: ‘x’"],
      ["Faction Pack: X", "DATASHEETS", "Change the following weapon characteristics"],
      ["Faction Pack: X", "DATASHEETS", "Shield-Captain, Core Abilities Section Add ‘Leader’."],
      ["Faction Pack: X", "DATASHEETS", "Plague Marines Delete 'Icon'."],
      ["Faction Pack: X", "SOMETHING", "Q: Does it? A: No."],
      ["Faction Pack: X", "UPDATES ARMY RULES", "x"],
      ["Faction Pack: X", "FAQS", "x"],
      ["Faction Pack: X", "ERRATA", "x"],
      ["Faction Pack: X", "DESIGNER’S COMMENTARY", "x"],
      ["Universal Rules Updates", "MOVE TYPES", "x"],
      ["Balance Dataslate", "ORKS", "x"],
      ["Rules Commentary", "LEADER", "x"],
      ["Core Rules FAQ", "X", "x"],
      ["Errata: Core", "X", "x"],
    ];
    positives.forEach(([title, heading, text], i) => {
      raw.prepare(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at)
                   VALUES (?, ?, ?, 'faction-packs', 'f.pdf', 'x', '', '', 'now')`).run(`d${i}`, title!, `d${i}`);
      raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, 1, ?, ?, 'f.pdf')").run(`d${i}:v:1:0`, `d${i}`, heading!, text!);
    });
    const found = await d1Store(d1).amendmentCandidates();
    for (const c of found) expect([c.id, classifyChunk(c)]).not.toEqual([c.id, "faction-rules"]);
    expect(found).toHaveLength(positives.length);
  });

  it("scans again when a cached document was re-issued or withdrawn", async () => {
    const { d1, raw } = sqliteD1();
    raw.exec(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at)
              VALUES ('u', 'Universal Rules Updates', 'u', 'core-rules-and-key-downloads', 'u1.pdf', 'x', '', '', 'now')`);
    raw.exec("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES ('u:1:1:0', 'u', 1, 'X', 'old', 'u1.pdf')");
    const store = d1Store(d1);
    expect((await store.amendmentCandidates()).map((c) => c.text)).toEqual(["old"]);
    raw.exec("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES ('u:2:1:0', 'u', 1, 'X', 'new', 'u2.pdf')");
    raw.exec("UPDATE documents SET file = 'u2.pdf' WHERE object_id = 'u'");
    expect((await store.amendmentCandidates()).map((c) => c.text)).toEqual(["new"]);
    raw.exec("UPDATE documents SET removed_at = 'now' WHERE object_id = 'u'");
    expect(await store.amendmentCandidates()).toEqual([]);
  });

  it("answers from the closest rules when the update lookup fails", async () => {
    const store = new MemoryStore();
    store.chunks.set(baseStratagem.id, baseStratagem);
    store.amendmentCandidates = async () => { throw new Error("D1 timeout"); };
    const search = new FakeSearch();
    search.ruleHits = [{ id: baseStratagem.id, score: 0.9 }];
    const ctx = await retrieve("q", search, store);
    expect(ctx.sources.map((s) => s.chunkId)).toEqual([baseStratagem.id]);
  });

  it("doesn't keep a Core Rules heading scan that is missing the PDF", async () => {
    const { d1, raw } = sqliteD1();
    const doc = (id: string, title: string, category: string) =>
      raw.prepare(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at)
                   VALUES (?, ?, ?, ?, 'v', 'x', '', '', 'now')`).run(id, title, id, category);
    const add = (id: string, doc: string, heading: string) =>
      raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, 1, ?, 't', 'v')").run(id, doc, heading);
    doc(APP_ONLY_CORE_RULES_DOC, "Wahapedia: Core Rules - Muster Armies (app-only sections)", "wahapedia");
    doc("core", "Core Rules", "core-rules-and-key-downloads");
    doc("upd", "Core Rules Updates", "core-rules-and-key-downloads");
    add(`${APP_ONLY_CORE_RULES_DOC}:v:1:3`, APP_ONLY_CORE_RULES_DOC, "25.03 Select Battle Size");
    add("upd:v:1:0", "upd", "Rules updates");
    const store = d1Store(d1);
    expect((await store.coreRuleHeadings()).map((h) => h.heading)).toEqual(["25.03 Select Battle Size"]);
    add("core:v:1:0", "core", "15.08 Fire Overwatch 1CP"); // the PDF's chunks arrive after its re-index started
    const both = (await store.coreRuleHeadings()).map((h) => h.heading).sort();
    expect(both).toEqual(["15.08 Fire Overwatch 1CP", "25.03 Select Battle Size"]);
    add("core:v:1:1", "core", "15.09 Snap Shooting");
    expect(await store.coreRuleHeadings()).toHaveLength(2); // a whole scan is kept
  });

  it("lists the Rules Appendix with the Core Rules, but not as the Core Rules on its own", async () => {
    const { d1, raw } = sqliteD1();
    const doc = (id: string, title: string, category: string) =>
      raw.prepare(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at)
                   VALUES (?, ?, ?, ?, 'v', 'x', '', '', 'now')`).run(id, title, id, category);
    const add = (id: string, doc: string, heading: string) =>
      raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, 1, ?, 't', 'v')").run(id, doc, heading);
    doc(RULES_APPENDIX_DOC, "Wahapedia: Core Rules - Rules Appendix (app-only entries)", "wahapedia");
    doc(APP_ONLY_CORE_RULES_DOC, "Wahapedia: Core Rules - Muster Armies (app-only sections)", "wahapedia");
    doc("core", "Core Rules", "core-rules-and-key-downloads");
    add(`${RULES_APPENDIX_DOC}:v:1:0`, RULES_APPENDIX_DOC, "05.02.01 Multiple Toughness Characteristics");
    add(`${APP_ONLY_CORE_RULES_DOC}:v:1:3`, APP_ONLY_CORE_RULES_DOC, "25.03 Select Battle Size");
    const store = d1Store(d1);
    expect(await store.coreRuleHeadings()).toHaveLength(2);
    add("core:v:1:0", "core", "19.02 Attacking Attached Units"); // a scan without the PDF wasn't kept
    expect((await store.coreRuleHeadings()).map((h) => h.heading).sort())
      .toEqual(["05.02.01 Multiple Toughness Characteristics", "19.02 Attacking Attached Units", "25.03 Select Battle Size"]);
  });

  it("keeps a Core Rules heading scan without section 25 for five minutes only", async () => {
    vi.useFakeTimers();
    try {
      const { d1, raw } = sqliteD1();
      raw.exec(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at)
                VALUES ('core', 'Core Rules', 'core', 'core-rules-and-key-downloads', 'v', 'x', '', '', 'now'),
                       ('${APP_ONLY_CORE_RULES_DOC}', 'Wahapedia: Core Rules - Muster Armies (app-only sections)', 'a', 'wahapedia', 'v', 'x', '', '', 'now')`);
      const add = (id: string, doc: string, heading: string) =>
        raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, 1, ?, 't', 'v')").run(id, doc, heading);
      add("core:v:1:0", "core", "15.08 Fire Overwatch 1CP");
      const store = d1Store(d1);
      expect(await store.coreRuleHeadings()).toHaveLength(1);
      add(`${APP_ONLY_CORE_RULES_DOC}:v:1:3`, APP_ONLY_CORE_RULES_DOC, "25.03 Select Battle Size"); // its chunks arrive
      expect(await store.coreRuleHeadings()).toHaveLength(1);
      vi.advanceTimersByTime(5 * 60_000 + 1000);
      expect((await store.coreRuleHeadings()).map((h) => h.heading)).toEqual(["25.03 Select Battle Size", "15.08 Fire Overwatch 1CP"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("scans the table once per cache period, not once per question", async () => {
    const { d1, raw } = sqliteD1();
    raw.exec(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at)
              VALUES ('u', 'Universal Rules Updates', 'u', 'core-rules-and-key-downloads', 'u.pdf', 'x', '', '', 'now')`);
    const add = (id: string) => raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, 'u', 1, 'X', 't', 'u.pdf')").run(id);
    add("u:1:1:0");
    const store = d1Store(d1);
    expect(await store.amendmentCandidates()).toHaveLength(1);
    add("u:1:1:1");
    expect(await store.amendmentCandidates()).toHaveLength(1);
    expect(await d1Store(sqliteD1().d1).amendmentCandidates()).toHaveLength(0); // the cache is per database
  });

  it("marks chunks after an update or FAQ heading on the same page, and nothing before it or on other pages", async () => {
    const rows = await db().getChunks(["dg:h2:7:6", "dg:h2:70:0", "core:c:88:1", "core:c:88:2"]);
    const marked = Object.fromEntries(rows.map((r) => [r.id, r.on_update_page]));
    expect(marked).toEqual({ "dg:h2:7:6": 1, "dg:h2:70:0": 0, "core:c:88:1": 0, "core:c:88:2": 1 });
    expect(classifyChunk(rows.find((r) => r.id === "dg:h2:7:6")!)).toBe("rules-update");
    expect(classifyChunk(rows.find((r) => r.id === "core:c:88:1")!)).toBe("core-rules");
  });
});
