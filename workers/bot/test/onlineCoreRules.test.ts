// GW's online Core Rules replace the older copies of the same rules (the PDFs, Wahapedia's app-only sections) once they
// are indexed, so an answer never rules from wording an erratum replaced.
import { describe, expect, it } from "vitest";
import { coreRulesFile, ONLINE_CORE_RULES_DOC as DOC } from "../../shared/coreRules";
import { classifyChunk } from "../src/authority";
import { referenceLine } from "../src/render";
import { isOutdated, linkedSectionIds, MAX_CORE_AMENDMENTS, retrieve, sectionUrl } from "../src/retrieve";
import { APP_ONLY_CORE_RULES_DOC, d1Store, RULES_APPENDIX_DOC } from "../src/store";
import { sqliteD1 } from "./d1-sqlite";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

const URL = "https://40k-rules.warhammer-community.com/en/core-rules";
const online = (page: number, n: number, heading: string, text: string) =>
  chunk(`${DOC}:v:${page}:${n}`, { doc_id: DOC, page, heading, text, title: "Core Rules", url: URL, doc_version: "v", current_file: "v", last_updated: "2026-12-09" });

describe("the older copies", () => {
  const PDF = "entry::00000000-0000-0000-0000-000000000001::english";
  const UPDATES = "entry::00000000-0000-0000-0000-000000000002::english";
  const PACK = "entry::00000000-0000-0000-0000-000000000003::english";
  function setup() {
    const { d1, raw } = sqliteD1();
    const doc = (id: string, title: string, category: string, updated: string) => {
      raw.prepare(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at, last_updated)
                   VALUES (?, ?, ?, ?, 'v', 'x', '', '', 'now', ?)`).run(id, title, id, category, updated);
      raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, 1, '24.18 Rule', 'Change to: x', 'v')").run(`${id}:v:1:0`, id);
    };
    doc(PDF, "Core Rules", "core-rules-and-key-downloads", "2026-06-01");
    doc(UPDATES, "Universal Rules Updates", "core-rules-and-key-downloads", "2026-08-26");
    doc(PACK, "Faction Pack: Orks", "faction-packs", "2026-06-01");
    doc(APP_ONLY_CORE_RULES_DOC, "Wahapedia: Core Rules - Muster Armies (app-only sections)", "wahapedia", "2026-12-20");
    doc(RULES_APPENDIX_DOC, "Wahapedia: Core Rules - Rules Appendix (app-only entries)", "wahapedia", "2026-12-20");
    doc(DOC, "Core Rules", "core-rules-and-key-downloads", "2026-12-09");
    const job = (status: string) => raw.prepare(`INSERT INTO index_jobs (object_id, file, status, updated_at) VALUES (?, 'v', ?, 'now')
      ON CONFLICT (object_id) DO UPDATE SET status = excluded.status`).run(DOC, status);
    const ids = [PDF, UPDATES, PACK, APP_ONLY_CORE_RULES_DOC, RULES_APPENDIX_DOC, DOC];
    raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, 26, 'Universal Rules Updates: Sharing', 'x', 'v')").run(`${DOC}:v:26:0`, DOC);
    const store = d1Store(d1);
    const got = async () => (await store.getChunks(ids.map((d) => `${d}:v:1:0`))).map((c) => c.doc_id).sort();
    return { raw, job, ids, store, got };
  }

  it("are used until the online Core Rules are fully indexed, then left out everywhere", async () => {
    const { job, ids, store, got } = setup();
    job("pending");
    expect(await got()).toEqual([...ids].sort());
    expect(new Set((await store.coreRuleHeadings()).map((h) => h.doc_id))).toEqual(new Set([PDF, APP_ONLY_CORE_RULES_DOC, RULES_APPENDIX_DOC, DOC]));
    expect((await store.amendmentCandidates()).map((c) => c.doc_id)).toContain(UPDATES);
    job("done");
    expect(await got()).toEqual([PACK, DOC].sort());
    // Both scans were cached a moment ago, from documents that are still there but no longer used.
    expect((await store.coreRuleHeadings()).map((h) => h.doc_id)).toEqual([DOC]);
    expect(new Set((await store.amendmentCandidates()).map((c) => c.doc_id))).toEqual(new Set([PACK, DOC]));
    // A member's note based on one of them is outdated now.
    expect(await store.currentFiles([PDF, DOC])).toEqual({ [DOC]: "v" });
    expect((await store.chunksOnPages([`${PDF}:v:1:`]))).toEqual([]);
  });

  it("keep the Universal Rules Updates PDF when the online copy has none", async () => {
    const { raw, job, got } = setup();
    job("done");
    raw.exec("DELETE FROM chunks WHERE heading LIKE 'Universal Rules Updates%'");
    expect(await got()).toEqual([UPDATES, PACK, DOC].sort());
  });

  it("come back when Wahapedia's text changed after GW's page was last read", async () => {
    const { raw, job, got } = setup();
    job("done");
    raw.prepare("UPDATE documents SET fetched_at = '2026-12-30T06:45:00Z'").run();
    raw.prepare("UPDATE documents SET fetched_at = '2027-02-01T04:20:00Z' WHERE object_id = ?").run(APP_ONLY_CORE_RULES_DOC);
    expect(await got()).toContain(APP_ONLY_CORE_RULES_DOC);
    expect(await got()).not.toContain(RULES_APPENDIX_DOC);
  });

  it("don't list the online FAQs, errata and universal updates as rules to look up", async () => {
    const { raw, job, store } = setup();
    for (const [n, h] of ["24.18 Rule: FAQs", "24.18 Rule: Errata", "24.19 Other"].entries()) {
      raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, 24, ?, 'x', 'v')").run(`${DOC}:v:24:${n}`, DOC, h);
    }
    job("done");
    expect((await store.coreRuleHeadings()).map((h) => h.heading).sort()).toEqual(["24.18 Rule", "24.19 Other"]);
  });

  it("don't take places from live rules when the search still finds them", async () => {
    const store = new MemoryStore();
    const rows = Array.from({ length: 12 }, (_, i) => chunk(`pack:v:${i}:0`, { doc_id: "pack", title: "Orks", category: "faction-packs", heading: `Rule ${i}` }));
    for (const c of rows) store.chunks.set(c.id, c);
    const search = new FakeSearch();
    search.ruleHits = [...Array.from({ length: 5 }, (_, i) => ({ id: `old:v:1:${i}`, score: 0.95 })), ...rows.map((c, i) => ({ id: c.id, score: 0.9 - i / 100 }))];
    expect((await retrieve("q", search, store)).sources.map((s) => s.chunkId)).toEqual(rows.slice(0, 10).map((c) => c.id));
  });

  it("come back when the online copy is withdrawn or re-indexed, and a PDF when GW reissues it", async () => {
    const { raw, job, ids, got } = setup();
    job("done");
    raw.prepare("UPDATE documents SET last_updated = '2027-01-15' WHERE object_id = ?").run(PDF);
    expect(await got()).toEqual([PDF, PACK, DOC].sort());
    raw.prepare("UPDATE documents SET removed_at = 'now' WHERE object_id = ?").run(DOC);
    expect(await got()).toEqual(ids.filter((d) => d !== DOC).sort());
  });
});

describe("answers from the online Core Rules", () => {
  const rule = online(24, 17, "24.18 [Ignores Crumbs]", "Crumbs have no effect.");
  const errata = online(24, 18, "24.18 [Ignores Crumbs]: Errata", "Change to: Crumbs have no effect.");
  const run = async (question: string, hits: string[], rows: ReturnType<typeof chunk>[]) => {
    const store = new MemoryStore();
    for (const c of rows) store.chunks.set(c.id, c);
    const search = new FakeSearch();
    search.ruleHits = hits.map((id, i) => ({ id, score: 0.9 - i / 100 }));
    return (await retrieve(question, search, store)).sources;
  };

  it("are cited by section, with no page number, and linked to the section itself", async () => {
    const [s] = await run("crumbs?", [rule.id], [rule]);
    expect(s).toMatchObject({ kind: "core-rules", page: 0, url: `${URL}#24.18` });
    expect(referenceLine(s!)).toBe(`[Core Rules, 24.18 Ignores Crumbs](${URL}#24.18)`);
    expect(sectionUrl(online(5, 3, "05.02.01 Several Snacks", ""))).toBe(`${URL}#05.02.01`);
    expect(sectionUrl(online(5, 4, "05.02 Snack Rolls: FAQs", ""))).toBe(`${URL}#05.02`);
    expect(sectionUrl(online(5, 0, "Rolling", ""))).toBe(`${URL}#05`);
  });

  it("bring the errata and FAQs of the sections found, a couple at most, and none that only mention a rule", async () => {
    expect(classifyChunk(errata)).toBe("rules-update");
    const faqs = [1, 2, 3].map((n) => online(24, 20 + n, "24.18 [Ignores Crumbs]: FAQs", `Q: Question ${n}?\nA: No.`));
    const universal = [1, 2, 3, 4].map((n) => online(26, n, `Universal Rules Updates: Update ${n}`, "Rules like Ignores Crumbs cost 1 less."));
    const other = online(3, 2, "03.02 Eating: FAQs", "Q: Does Ignores Crumbs apply?\nA: No.");
    const pack = chunk("pack:v:9:0", { doc_id: "pack", title: "Faction Pack: Orks", category: "faction-packs", heading: "Rules updates", text: "Change to: this unit has Ignores Crumbs." });
    const own = chunk("pack:v:8:0", { doc_id: "pack", title: "Faction Pack: Orks", category: "faction-packs", heading: "Tidy Eaters" });
    const got = (await run("crumbs?", [rule.id, own.id], [rule, own, errata, ...faqs, ...universal, other, pack])).map((s) => s.chunkId);
    expect(got).toContain(pack.id);
    expect(got).not.toContain(other.id);
    expect(got.filter((id) => [errata, ...faqs].some((c) => c.id === id))).toHaveLength(MAX_CORE_AMENDMENTS);
  });

  it("count as changed for a member's note only with a new version number", () => {
    const note = { doc_versions: JSON.stringify({ [DOC]: coreRulesFile("v1.7", "a".repeat(64)) }) };
    expect(isOutdated(note, { [DOC]: coreRulesFile("v1.7", "b".repeat(64)) })).toBe(false);
    expect(isOutdated(note, { [DOC]: coreRulesFile("v1.8", "a".repeat(64)) })).toBe(true);
    expect(isOutdated(note, {})).toBe(true);
    const unnumbered = { doc_versions: JSON.stringify({ [DOC]: coreRulesFile(null, "a".repeat(64)) }) };
    expect(isOutdated(unnumbered, { [DOC]: coreRulesFile(null, "b".repeat(64)) })).toBe(true);
  });

  it("follow section 25's own references first, then those to other rules, and no other section's", () => {
    const size = online(25, 3, "25.03 Select Basket Size", "SMALL: Limit: 2");
    const fill = online(25, 4, "25.04 Fill Your Basket: Select Snacks", "Up to the limit (25.03), as Sharing Snacks (19.01).");
    const sharing = online(19, 1, "19.01 Sharing Snacks", "See the basket (25.03).");
    const headings = [size, fill, sharing].map((c) => ({ id: c.id, heading: c.heading!, doc_id: c.doc_id }));
    expect(linkedSectionIds(fill, headings, new Set(), true)).toEqual([{ ids: [size.id], parent: false }]);
    expect(linkedSectionIds(fill, headings, new Set()).map((l) => l.ids)).toEqual([[size.id], [sharing.id]]);
    expect(linkedSectionIds(sharing, headings, new Set())).toEqual([]);
  });
});
