import { describe, expect, it } from "vitest";
import { changeSource, changeSourcesFor, d1ChangeStore, isChangeQuestion, keywords, pickChanges, questionFactions, type ChangeRow } from "../src/changes";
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
  ])("%s", (q) => expect(isChangeQuestion(q)).toBe(true));

  it.each([
    "Can I fire overwatch in my own turn?",
    "How does Stealth work against Ignores Cover?",
    "Can Thunderwolves move through ruins?",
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

  it("stays inside its text budget", () => {
    const many = Array.from({ length: 200 }, (_, i) => row({ faction: "orks", added: "x".repeat(2000) + i }));
    const picked = pickChanges(many, new Set(["orks"]), []);
    expect(picked.length).toBeLessThanOrEqual(30);
    expect(picked.reduce((n, p) => n + p.chars, 0)).toBeLessThanOrEqual(24_000);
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
  });
});

describe("changeSourcesFor (D1)", () => {
  it("reads the latest update's changes for a change question, and nothing otherwise", async () => {
    const { d1, raw } = sqliteD1();
    const ins = raw.prepare(
      `INSERT INTO rule_changes (source, ref, version, title, url, released, faction, heading, page, added, removed, created_at)
       VALUES (?, 'r', 'v', 'Balance Dataslate', 'https://x.example/s.pdf', ?, ?, 'H', 3, ?, '', '')`,
    );
    ins.run("document", "2026-12-09", "orks", "Boyz cost 80 points.");
    ins.run("article", "2026-12-08", "orks", "Orks get cheaper.");
    ins.run("document", "2026-06-01", "orks", "An old change from June.");
    const store = d1ChangeStore(d1);
    const got = await changeSourcesFor("What changed for Orks?", store, Glossary.builtin);
    expect(got.map((s) => s.text)).toEqual(["Added or reworded: Boyz cost 80 points.", "Orks get cheaper."]);
    expect(await changeSourcesFor("Can Orks fire overwatch?", store, Glossary.builtin)).toEqual([]);
  });
});

describe("retrieve with the changelog", () => {
  it("puts an update's changes first for a change question, numbered with the rules after them", async () => {
    const store = new MemoryStore();
    const rules = { id: "core:1:5:0", doc_id: "core", page: 5, heading: "DEEP STRIKE", text: "Set up more than 9\" away.", doc_version: "1", title: "Core Rules", url: "https://x.example/core.pdf", current_file: "1", category: "core-rules-and-key-downloads", last_updated: "2026-06-01", on_update_page: 0 };
    store.chunks.set(rules.id, rules);
    const withChanges = Object.assign(store, {
      async latestRelease() { return "2026-12-09"; },
      async ruleChanges() { return [row({ heading: "CORE RULES", added: "Deep Strike: 6 inches." })]; },
    });
    const search = new FakeSearch();
    search.ruleHits = [{ id: rules.id, score: 0.9 }];
    const ctx = await retrieve("What are the biggest changes in the dataslate?", search, withChanges);
    expect(ctx.sources.map((s) => [s.key, s.kind])).toEqual([["S1", "change-log"], ["S2", "core-rules"]]);
    expect(buildUserMessage("q", ctx)).toContain('<source id="S1" kind="change-log" updated="2026-12-09">\nBalance Dataslate | page 1 | CORE RULES\nAdded or reworded: Deep Strike: 6 inches.');
    const plain = await retrieve("How does Deep Strike work?", search, withChanges);
    expect(plain.sources.map((s) => s.kind)).toEqual(["core-rules"]);
  });
});
