import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareVersions, documentFaction, factionOfHeading, sectionsOf, sentences, updateChangelog, wholeDocument, type ArchivedChunk } from "../changelog";
import { sqliteCf } from "./sqlite";

const MIGRATIONS = join(import.meta.dirname, "../../migrations");

function db() {
  const cf = sqliteCf();
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) cf.db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  return cf;
}

const chunk = (page: number, n: number, heading: string | null, text: string, ver = "v1"): ArchivedChunk => ({
  chunk_id: `doc:${ver}:${page}:${n}`, page, heading, text,
});

describe("factions", () => {
  it("reads an army from a heading or a title", () => {
    expect(factionOfHeading("SPACE WOLVES")?.key).toBe("space-wolves");
    expect(factionOfHeading("ADEPTA SORORITAS UPDATES")?.key).toBe("adepta-sororitas");
    expect(factionOfHeading("Codex: Necrons")?.key).toBe("necrons");
    expect(factionOfHeading("ARMY OF FAITH DETACHMENT")).toBeNull();
    expect(factionOfHeading("DATASHEETS")).toBeNull();
    expect(documentFaction("Faction Pack: Adepta Sororitas")).toBe("adepta-sororitas");
    expect(documentFaction("Space Marines")).toBe("space-marines");
    expect(documentFaction("Faction Pack: Imperial Agents")).toBe("agents-of-the-imperium");
    expect(documentFaction("Balance Dataslate")).toBeNull();
    expect(documentFaction("Core Rules")).toBeNull();
  });
});

describe("sentences", () => {
  it("ignores line breaks, so reflowed text is the same text", () => {
    const a = sentences("Light of the Emperor Stratagem, CP Cost\nChange to '2CP'. Blinding Radiance\nStratagem.");
    const b = sentences("Light of the Emperor Stratagem, CP\nCost Change to ‘2CP’.\nBlinding Radiance Stratagem.");
    expect(a).toEqual(b);
  });

  it("ignores the stray characters of text indexed before cleaning", () => {
    const old = [chunk(32, 0, "SERAPTEK", "must take a Battle-shock test\ufffd DAMAGED: 1-9 WOUNDS")];
    const current = [chunk(32, 0, "SERAPTEK", "must take a Battle-shock test. DAMAGED: 1-9 WOUNDS", "v2")];
    expect(compareVersions(old, current, "necrons")).toEqual([]);
  });

  it("still sees a change of a rules symbol", () => {
    const old = [chunk(5, 0, "RULES", "Reanimation Protocols: D3+1 wounds.")];
    const current = [chunk(5, 0, "RULES", "Reanimation Protocols: D3-1 wounds.", "v2")];
    expect(compareVersions(old, current, "necrons")).toHaveLength(1);
  });

  it("splits bullet points", () => {
    expect(sentences("You gain 1 Miracle dice:\n▪ At the start of each turn.\n▪ Each time a unit is destroyed.")).toEqual([
      "You gain 1 Miracle dice:", "At the start of each turn.", "Each time a unit is destroyed.",
    ]);
  });
});

describe("compareVersions", () => {
  it("reports only the sentences that changed, under their section", () => {
    const old = [
      chunk(13, 0, "ARMY OF FAITH DETACHMENT", "Light of the Emperor Stratagem, CP Cost. Change to '2CP'."),
      chunk(13, 1, "DATASHEETS", "Celestian Sacresants, Keywords section. Add 'CELESTIAN'."),
    ];
    const current = [
      chunk(13, 0, "ARMY OF FAITH DETACHMENT", "Light of the Emperor Stratagem, CP Cost. Change to '1CP'.", "v2"),
      chunk(13, 1, "DATASHEETS", "Celestian Sacresants, Keywords section. Add 'CELESTIAN'.", "v2"),
      chunk(14, 0, "BRINGERS OF FLAME DETACHMENT", "Shield of Aversion Stratagem. Change to 'worsen the AP by 1'.", "v2"),
    ];
    const changes = compareVersions(old, current, "adepta-sororitas");
    expect(changes).toEqual([
      { faction: "adepta-sororitas", heading: "ARMY OF FAITH DETACHMENT", page: 13, added: "Change to '1CP'.", removed: "Change to '2CP'." },
      { faction: "adepta-sororitas", heading: "BRINGERS OF FLAME DETACHMENT", page: 14, added: "Shield of Aversion Stratagem. Change to 'worsen the AP by 1'.", removed: "" },
    ]);
  });

  it("reports a section the new version dropped", () => {
    const changes = compareVersions([chunk(1, 0, "OLD RULE", "Something that went away.")], [chunk(1, 0, "NEW RULE", "Something new.", "v2")], null);
    expect(changes.map((c) => [c.heading, c.added, c.removed])).toEqual([
      ["NEW RULE", "Something new.", ""],
      ["OLD RULE", "", "Something that went away."],
    ]);
  });

  it("pairs repeated headings by what they share, so a new one doesn't shift the rest", () => {
    const old = [chunk(1, 0, "UPDATES", "Alpha rule. Change to 1."), chunk(2, 0, "FAQS", "Q: x? A: y."), chunk(3, 0, "UPDATES", "Beta rule. Change to 2.")];
    const current = [chunk(1, 0, "UPDATES", "Gamma rule. Change to 3.", "v2"), ...old.map((c) => ({ ...c, chunk_id: c.chunk_id.replace("v1", "v2"), page: c.page + 1 }))];
    expect(compareVersions(old, current, null).map((c) => [c.heading, c.added, c.removed])).toEqual([["UPDATES", "Gamma rule. Change to 3.", ""]]);
  });

  it("doesn't pair a new section with an old one it shares nothing with, when another fits", () => {
    const old = [chunk(1, 0, "UPDATES", "Alpha rule. Change to 1."), chunk(2, 0, "FAQS", "Q: x? A: y."), chunk(3, 0, "UPDATES", "Beta rule. Change to 2.")];
    const current = [
      chunk(1, 0, "UPDATES", "Gamma rule. Change to 3.", "v2"), chunk(2, 0, "FAQS", "Q: z? A: w.", "v2"),
      chunk(3, 0, "UPDATES", "Alpha rule. Change to 1.", "v2"), chunk(4, 0, "FAQS", "Q: x? A: y.", "v2"), chunk(5, 0, "UPDATES", "Beta rule. Change to 2.", "v2"),
    ];
    expect(compareVersions(old, current, null).map((c) => [c.heading, c.added, c.removed])).toEqual([
      ["UPDATES", "Gamma rule. Change to 3.", ""], ["FAQS", "Q: z? A: w.", ""],
    ]);
  });

  it("tags each army's part of a document about many armies, and tells repeated headings apart", () => {
    const doc = [
      chunk(1, 0, "CORE RULES", "Deep Strike. Change 9\" to 6\"."),
      chunk(2, 0, "SPACE WOLVES", "Intro text for the wolves."),
      chunk(2, 1, "DATASHEETS", "Logan Grimnar. Add 'Strategic Commander'."),
      chunk(3, 0, "ORKS", "Waaagh! changes."),
      chunk(3, 1, "DATASHEETS", "Ghazghkull. Add 'Strategic Commander'."),
    ];
    const s = sectionsOf(doc, null);
    expect(s.map((x) => [x.faction, x.heading])).toEqual([
      [null, "CORE RULES"], ["space-wolves", "SPACE WOLVES"], ["space-wolves", "DATASHEETS"], ["orks", "ORKS"], ["orks", "DATASHEETS"],
    ]);
    // Only the Orks' datasheet changed.
    const next = doc.map((c) => (c.text.startsWith("Ghazghkull") ? { ...c, text: "Ghazghkull. Add 'Strategic Commander'. Points 260." } : c));
    expect(compareVersions(doc, next, null)).toEqual([{ faction: "orks", heading: "DATASHEETS", page: 3, added: "Points 260.", removed: "" }]);
    expect(wholeDocument(doc, null)).toHaveLength(5);
  });
});

describe("updateChangelog", () => {
  function seed(cf: ReturnType<typeof db>, opts: { created: string; file: string; text: string; heading?: string }) {
    cf.db.prepare("DELETE FROM chunks").run();
    cf.db.prepare(
      `INSERT INTO documents (object_id, title, slug, category, file, url, created_at, last_updated, r2_key, sha256, fetched_at)
       VALUES ('d1', 'Faction Pack: Orks', 'orks', 'faction-packs', ?1, 'https://assets.example/' || ?1, ?2, '2026-12-09', '', '', '')
       ON CONFLICT (object_id) DO UPDATE SET file = excluded.file, url = excluded.url, created_at = excluded.created_at`,
    ).run(opts.file, opts.created);
    cf.db.prepare("INSERT OR REPLACE INTO index_jobs (object_id, file, status, updated_at) VALUES ('d1', ?1, 'done', '')").run(opts.file);
    cf.db.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?1, 'd1', 5, ?2, ?3, ?4)")
      .run(`d1:${opts.file}:5:0`, opts.heading ?? "DATASHEETS", opts.text, opts.file);
  }

  it("keeps an old document as a baseline, then records what its next version changed", async () => {
    const cf = db();
    seed(cf, { created: "2026-06-01", file: "orks-1.pdf", text: "Boyz. Change Toughness to 5." });
    const first = await updateChangelog(cf.query, { now: new Date("2026-12-09T06:00:00Z") });
    expect(first).toMatchObject({ archived: 1, baselines: 1, compared: [], newDocuments: [] });
    expect(cf.db.prepare("SELECT count(*) AS n FROM rule_changes").get()).toEqual({ n: 0 });

    seed(cf, { created: "2026-06-01", file: "orks-2.pdf", text: "Boyz. Change Toughness to 6." });
    const second = await updateChangelog(cf.query, { now: new Date("2026-12-09T12:00:00Z") });
    expect(second.compared).toEqual([{ title: "Faction Pack: Orks", changes: 1 }]);
    expect(cf.db.prepare("SELECT source, ref, version, faction, heading, page, added, removed, released FROM rule_changes").all()).toEqual([
      { source: "document", ref: "d1", version: "orks-2.pdf", faction: "orks", heading: "DATASHEETS", page: 5, added: "Change Toughness to 6.", removed: "Change Toughness to 5.", released: "2026-12-09" },
    ]);
    // Nothing new: nothing to do, and the old version's text is still archived.
    expect(await updateChangelog(cf.query, { now: new Date("2026-12-09T18:00:00Z") })).toMatchObject({ archived: 0, compared: [] });
    expect(cf.db.prepare("SELECT count(*) AS n FROM chunk_archive").get()).toEqual({ n: 2 });
  });

  it("follows a hand re-index of the same version, so the next version is compared with text chunked the same way", async () => {
    const cf = db();
    seed(cf, { created: "2026-06-01", file: "orks-1.pdf", text: "Boyz. Old chunking.", heading: "OLD HEADING" });
    await updateChangelog(cf.query, { now: new Date("2026-12-09T06:00:00Z") });
    seed(cf, { created: "2026-06-01", file: "orks-1.pdf", text: "Boyz. New chunking.", heading: "DATASHEETS" });
    expect(await updateChangelog(cf.query, { now: new Date("2026-12-09T07:00:00Z") })).toMatchObject({ archived: 1 });
    expect(cf.db.prepare("SELECT heading, text FROM chunk_archive").all()).toEqual([{ heading: "DATASHEETS", text: "Boyz. New chunking." }]);
  });

  it("takes a document first seen after the changelog started as all new", async () => {
    const cf = db();
    seed(cf, { created: "2026-12-09", file: "slate-1.pdf", text: "Deep Strike. Change to 6 inches.", heading: "CORE RULES" });
    const r = await updateChangelog(cf.query, { now: new Date("2026-12-09T12:00:00Z") });
    expect(r.newDocuments).toEqual([{ title: "Faction Pack: Orks", changes: 1 }]);
  });

  it("skips a version whose indexing hasn't finished", async () => {
    const cf = db();
    seed(cf, { created: "2026-06-01", file: "orks-1.pdf", text: "Boyz." });
    cf.db.prepare("UPDATE index_jobs SET status = 'paused'").run();
    expect(await updateChangelog(cf.query)).toMatchObject({ archived: 0, baselines: 0 });
  });
});
