// The "what changed?" evals (workers/bot/evals/changes.ts) on a made-up update shaped like GW's December 2026 one:
// the same sources, sizes and quirks (20 long core FAQs, chapters, two errata per army, a dozen army previews, pack comparisons, preview articles, older
// updates' rows), with invented text. No Games Workshop text goes in this public repo.
import { describe, expect, it } from "vitest";
import { CHANGE_EVALS, checkChangeEval, runChangeEvals } from "../evals/changes";
import { changeSourcesFor, d1ChangeStore } from "../src/changes";
import { Glossary } from "../src/glossary";
import { sqliteD1 } from "./d1-sqlite";

const NOW = new Date("2026-12-09T17:00:00Z");
const ARMIES = [
  "space-marines", "space-wolves", "grey-knights", "adepta-sororitas", "adeptus-mechanicus", "astra-militarum", "imperial-knights",
  "agents-of-the-imperium", "chaos-space-marines", "death-guard", "thousand-sons", "world-eaters", "emperors-children",
  "chaos-daemons", "chaos-knights", "aeldari", "drukhari", "necrons", "orks", "tau-empire", "tyranids", "genestealer-cults",
  "leagues-of-votann", "adeptus-custodes", "blood-angels", "dark-angels", "black-templars", "deathwatch",
];
const NAMES: Record<string, string> = { necrons: "Necrons", tyranids: "Tyranids", "agents-of-the-imperium": "Imperial Agents" };
const filler = (n: number, word: string) => Array.from({ length: Math.ceil(n / (word.length + 1)) }, () => word).join(" ").slice(0, n);

function december() {
  const { d1, raw } = sqliteD1();
  const ins = raw.prepare(
    `INSERT INTO rule_changes (source, ref, version, title, url, released, faction, heading, page, added, removed, created_at)
     VALUES (?, ?, ?, ?, 'https://x.example/', ?, ?, ?, ?, ?, '', '')`,
  );
  const log = (faction: string | null, heading: string, added: string) =>
    ins.run("official-log", "log#v1.7", "v1.7", "Warhammer 40,000 rules update log v1.7", "2026-12-09", faction, heading, null, added);
  const article = (title: string, released: string, faction: string | null, heading: string | null, added: string) =>
    ins.run("article", `https://a.example/${title.length}`, "h", title, released, faction, heading, null, added);

  // The official log: core errata, a wall of long core FAQs, the event companion, and every army's errata and FAQs.
  for (let i = 0; i < 6; i++) log(null, "Core Rules – Errata", `Core errata ${i}. ${filler(950, "errata")}`);
  for (let i = 0; i < 20; i++) log(null, "Core Rules – FAQs", `Core question ${i}? ${filler(1050, "answer")}`);
  log(null, "Event Companion – Errata", `Event errata. ${filler(300, "event")}`);
  for (const a of ARMIES) {
    const name = NAMES[a] ?? a;
    log(a, `Codex: ${name} – Errata`, `${a === "necrons" ? "Add Strategic Commander to the detachment rule. " : ""}${name} errata. ${filler(900, "army")}`);
    log(a, `Codex: ${name} – Errata`, `More ${name} errata. ${filler(900, "army")}`);
    log(a, `Codex: ${name} – FAQs`, `${name} question? ${filler(700, "faq")}`);
  }
  // The Munitorum Field Manual's points changes: one row per army, more for a big one.
  for (const a of ARMIES) {
    const lines = a === "necrons" ? "- CHRONOMANCER: 60 pts (down 10) for 1 model" : a === "space-wolves" ? "- LOGAN GRIMNAR: 170 pts (up 20) for 1 model" : `- ${a.toUpperCase()} UNIT: 100 pts (up 5) for 5 models\n${filler(700, "- UNIT 90 pts (down 5)")}`;
    ins.run("official-log", `https://x.example/en/${a}#v1.7`, "v1.7", "Munitorum Field Manual v1.7", "2026-12-09", a, "Points", null, `Points changes in Munitorum Field Manual v1.7 (from the previous version):\n${lines}`);
  }
  // Pack comparisons, including Datasheets sections (the word "data" in a question must not pull these first).
  for (const a of ["necrons", "tyranids", "grey-knights", "thousand-sons", "agents-of-the-imperium", "chaos-space-marines"]) {
    ins.run("document", `pack-${a}`, "v2", `Faction Pack: ${NAMES[a] ?? a}`, "2026-12-09", a, "Datasheets", 20, `New datasheet ability. ${filler(600, "datasheet")}`);
    ins.run("document", `pack-${a}`, "v2", `Faction Pack: ${NAMES[a] ?? a}`, "2026-12-09", a, "FAQs", 21, `A pack FAQ. ${filler(400, "faq")}`);
  }
  // Preview articles: GW's balance update intro, the core rules article, and the army articles.
  article("The Warhammer 40,000 Balance Update", "2026-12-09", null, null, `The balance update is here. ${filler(700, "intro")}`);
  for (const h of ["Command Points for Everyone", "Stay stealthy", "Never skip tread day", "Hold the line", "Charge!", "Objectives matter", "Big guns never tire"]) {
    article("December Core Rules updates", "2026-12-07", null, h, `${h}: what changes. ${filler(700, "core")}`);
  }
  for (const a of ["necrons", "tyranids", "orks", "space-marines", "aeldari", "drukhari", "death-guard", "world-eaters", "adeptus-custodes", "chaos-knights", "tau-empire", "genestealer-cults"]) {
    article("December update – armies", "2026-12-08", a, NAMES[a] ?? a, `Points and rules for ${a}. ${filler(1000, "preview")}`);
  }
  // Older updates: September's pack comparisons and an October article. Neither belongs in a December answer.
  ins.run("document", "pack-tyranids", "v1", "Faction Pack: Tyranids", "2026-09-30", "tyranids", "Datasheets", 20, `September change. ${filler(500, "old")}`);
  article("The Updates Update", "2026-10-29", null, null, `October news. ${filler(500, "old")}`);

  raw.prepare("INSERT INTO update_log_versions (version, released, hash, fetched_at) VALUES ('v1.7', '2026-12-09', 'h', '')").run();
  raw.prepare("INSERT INTO doc_releases (doc_id, doc_version, title, released, status, changes, compared_at) VALUES ('pack-necrons', 'v2', 'Faction Pack: Necrons', '2026-12-09', 'compared', 2, '')").run();
  return d1ChangeStore(d1);
}

describe("change evals on a December-shaped update", () => {
  it.each(CHANGE_EVALS.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    const store = december();
    const ctx = await changeSourcesFor(c.question, store, Glossary.builtin, NOW);
    expect(checkChangeEval(c, ctx)).toEqual([]);
  });

  it("runs every case, and skips known answers for another update", async () => {
    const results = await runChangeEvals(december(), Glossary.builtin, NOW, CHANGE_EVALS.map((c) => (c.logVersion ? { ...c, logVersion: "v9.9" } : c)));
    expect(results.filter((r) => r.skipped).length).toBe(CHANGE_EVALS.filter((c) => c.logVersion).length);
    expect(results.flatMap((r) => r.fails)).toEqual([]);
  });

  it("catches what went wrong on 9 December: a missed question, and older changes mixed in", () => {
    const c = CHANGE_EVALS.find((x) => x.name.startsWith("the question members asked"))!;
    expect(checkChangeEval({ ...c, question: "what are the biggest changes to my list building?" }, null)).toEqual(["no changelog context"]);
    const old = { id: 1, source: "document" as const, ref: "p", version: "v1", title: "t", url: "u", released: "2026-09-30", faction: "tyranids", heading: "H", page: 1, added: "September change, long enough.", removed: "" };
    const now = { ...old, id: 2, released: "2026-12-09", added: "December change, long enough." };
    expect(checkChangeEval(c, { sources: [], rows: [now, old], status: { today: "2026-12-09", latestDocuments: null, latestArticles: [] } })).toEqual([
      "1 change(s) from before the latest update (2026-09-30)",
    ]);
  });
});
