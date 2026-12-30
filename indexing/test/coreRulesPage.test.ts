import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bodySize, chunkPages } from "../../workers/ingest/src/chunk";
import { ONLINE_CORE_RULES_DOC } from "../../workers/shared/coreRules";
import { updateChangelog } from "../changelog";
import { restJobStore } from "../deps";
import type { Cloudflare } from "../cloudflare";
import { checkCoreRules, coreRulesLoader, CORE_RULES_URL, forgetPrevious, parseCoreRules, problemWith, versionFor } from "../coreRulesPage";
import { sqliteCf } from "./sqlite";

const MIGRATIONS = join(import.meta.dirname, "../../migrations");

// Made-up rules in the page's markup: no Games Workshop text in this repo.
const button = `<button type="button"><svg><path d="M0"></path></svg></button>`;
const chapter = (id: string, title: string, body: string) => `<div><div id="${id}" class="anchor"><h1 class="x">${title}</h1>${button}</div>${body}</div>`;
const section = (id: string, title: string, body: string) => `<div><div id="${id}" class="anchor"><h2 class="x">${id} - <!-- -->${title}</h2>${button}</div><div class="pb-2">${body}</div></div>`;
const entry = (id: string, title: string, body: string) => `<div><div id="${id}"><h3>${id}${title ? ` - ${title}` : ""}</h3>${button}</div><div>${body}</div></div>`;
const part = (name: string, ...items: [string, string][]) =>
  `<div><h3>${name}</h3>${items.map(([q, a]) => `<div><span><div id="k_1"><i>${q}</i></div></span><span>${a}</span></div>`).join("")}</div>`;
const page = (body: string) => `<html><body><nav><h1>9. Menu</h1></nav><main class="m"><h2 class="v">v1.7</h2><h1>CORE RULES</h1><nav><ul><li>Contents</li></ul></nav>${body}</main><footer>Terms</footer></body></html>`;

const small = page(
  chapter("05", "05. Rolling", `<h2>Rolling</h2><div>How to roll.</div>` +
    section("05.02", "Snack Rolls", `Roll for each snack:<table><tbody><tr><td>Unmodified 1</td><td>FAILS</td></tr><tr><td>Snack is <b>BIGGER</b> &amp; tastier</td><td>3+</td></tr></tbody></table>` +
      entry("05.02.01", "Several Snacks", `Use the <b>biggest</b>.<ul><li>If shared, use yours.</li></ul>`)) +
    part("FAQs", ["Is a <b>crumb</b> a snack?", "No."], ["Is soup?", "It depends:\nsee Snacks (05.01)."])) +
  chapter("15", "15. Tricks", section("15.08", "Biscuit Watch", `<table role="presentation"><caption>Flavour text.</caption><tbody><tr><td><span>COST:</span> <span>1 CP</span></td></tr><tr><td><span>WHEN:<!-- --> </span>Teatime.</td></tr></tbody></table>`)) +
  chapter("24", "24. Abilities", section("24.18", "[IGNORES CRUMBS]", "Crumbs have no effect.") + part("Errata", ["24.18 [IGNORES CRUMBS] Update", "Change to: Crumbs have no effect."]) +
    section("24.37", "[TORRENT]", "Pours.") + entry("24.37.01", "", "Pours twice.")) +
  chapter("25", "25. Packing", section("25.03", "Select Basket Size", `Pick one.<div><table><thead><tr><td>BASKET</td><td>Points Total</td><td>Limit*</td></tr></thead><tbody><tr><td>SMALL</td><td>10</td><td>2</td></tr></tbody></table></div>`) +
    section("25.04", "Fill Your Basket", `Now fill it.\n<b>SELECT SNACKS</b>\n\nChoose <b>FRUIT</b> first.`)) +
  chapter("26", "Universal Rules Updates", `<div><h2>Sharing</h2><div>Sharing costs 1 less.</div></div>`),
);

const chunksOf = (html: string) => {
  const r = parseCoreRules(html)!;
  return chunkPages(ONLINE_CORE_RULES_DOC, "v", r.pages, bodySize(r.pages), null).chunks;
};

describe("parseCoreRules", () => {
  it("gives each rule its section number, its entries, FAQs and errata, one page per chapter", () => {
    expect(parseCoreRules(small)!.version).toBe("v1.7");
    expect(chunksOf(small).map((c) => [c.page, c.heading])).toEqual([
      [5, "Rolling"], [5, "05.02 Snack Rolls"], [5, "05.02.01 Several Snacks"], [5, "05.02 Snack Rolls: FAQs"],
      [15, "15.08 Biscuit Watch 1CP"],
      [24, "24.18 [Ignores Crumbs]"], [24, "24.18 [Ignores Crumbs]: Errata"], [24, "24.37 [Torrent]"], [24, "24.37.01 [Torrent]"],
      [25, "25.03 Select Basket Size"], [25, "25.04 Fill Your Basket"], [25, "25.04 Fill Your Basket: Select Snacks"],
      [26, "Universal Rules Updates: Sharing"],
    ]);
  });

  it("keeps bold keywords in the text, and gives merged cells to every row they cover", () => {
    const chunks = chunksOf(page(chapter("05", "05. Rolling", section("05.02", "Snack", `Select one <b>FRIENDLY</b> <b>INFANTRY</b>\nunit. It can move.\nPick:\n<b>CAVALRY</b>\n<b>MONSTER</b>\nThen go.`) +
      section("05.03", "Sizes", `<table><tbody><tr><td rowspan="3">BIG</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr><tr><td colspan="2"><ul><li>One.</li></ul></td></tr><tr><td><h3>All sizes</h3></td><td><h3>9</h3></td></tr></tbody></table>`))));
    expect(chunks.map((c) => [c.heading, c.text])).toEqual([
      ["05.02 Snack", "Select one FRIENDLY INFANTRY\nunit. It can move.\nPick:\nCAVALRY\nMONSTER\nThen go."],
      ["05.03 Sizes", "BIG: 1, 2\nBIG: 3, 4\nBIG\n• One.\nAll sizes: 9"],
    ]);
  });

  it("keeps an unnumbered heading inside the numbered section it is in", () => {
    const chunks = chunksOf(page(chapter("05", "05. Rolling", section("05.02", "Snack", `${"Eat it. ".repeat(20)}<h3>Example</h3>Like so.`) + part("FAQs", ["Is soup?", "No."]))));
    expect(chunks.map((c) => c.heading)).toEqual(["05.02 Snack", "05.02 Snack: Example", "05.02 Snack: FAQs"]);
  });

  it("keeps a bold keyword in the middle of a sentence, and the universal updates' name on numbered ones", () => {
    const eat = "Eat it. ".repeat(20).trim();
    const chunks = chunksOf(page(chapter("05", "05. Rolling", section("05.02", "Snack", `${eat} Select one friendly\n<b>INFANTRY</b>\nunit. It can move.\n<b>CAVALRY</b>\nunits too.`)) +
      chapter("26", "Universal Rules Updates", section("15.08", "Watch", "Costs 1 less.") + `<div><h2>Sharing</h2><div>Costs 2 less.</div></div>`)));
    expect(chunks.filter((c) => c.page === 5).map((c) => [c.heading, c.text])).toEqual([
      ["05.02 Snack", `${eat} Select one friendly\nINFANTRY\nunit. It can move.`], ["05.02 Snack", "CAVALRY\nunits too."]]);
    expect(chunks.filter((c) => c.page === 6).map((c) => c.heading)).toEqual(["Universal Rules Updates: 15.08 Watch", "Universal Rules Updates: Sharing"]);
  });

  it("never splits an FAQ's answer from its question", () => {
    const long = (w: string) => `${w} `.repeat(200).trim(); // about 1,000 characters each
    const faqs = chunksOf(page(chapter("05", "05. Rolling", section("05.02", "Snack Rolls", long("roll")) +
      part("FAQs", ["Is a crumb a snack?", long("yes")], ["Is soup?", long("nope")], ["Is tea?", "No."])))).filter((c) => /FAQs$/.test(c.heading!));
    expect(faqs.map((c) => c.heading)).toEqual(["05.02 Snack Rolls: FAQs", "05.02 Snack Rolls: FAQs"]);
    expect(faqs.map((c) => c.text.match(/^[QA]: \w+ \w+/gm))).toEqual([["Q: Is a", "A: yes yes"], ["Q: Is soup", "A: nope nope", "Q: Is tea"]]);
  });

  it("writes tables, lists, FAQs and keywords as lines that read on their own", () => {
    const text = Object.fromEntries(chunksOf(small).map((c) => [c.heading, c.text]));
    expect(text["05.02 Snack Rolls"]).toBe("Roll for each snack:\nUnmodified 1: FAILS\nSnack is BIGGER & tastier: 3+");
    expect(text["05.02.01 Several Snacks"]).toBe("Use the biggest.\n• If shared, use yours.");
    expect(text["05.02 Snack Rolls: FAQs"]).toBe("Q: Is a crumb a snack?\nA: No.\nQ: Is soup?\nA: It depends:\nsee Snacks (05.01).");
    expect(text["15.08 Biscuit Watch 1CP"]).toBe("COST: 1 CP\nWHEN: Teatime.");
    expect(text["25.03 Select Basket Size"]).toBe("Pick one.\nSMALL: Points Total: 10; Limit*: 2");
    expect(text["25.04 Fill Your Basket: Select Snacks"]).toBe("Choose FRUIT first.");
  });

  it("keeps a table's column names when they don't line up with its rows, and spaces between a cell's lines", () => {
    const table = (head: string, row: string) => chunksOf(page(chapter("01", "01. A", section("01.01", "Tables", `<table><thead>${head}</thead><tbody><tr>${row}</tr></tbody></table>`))))[0]!.text;
    const names = "<tr><th>BASKET</th><th>Points</th></tr>";
    expect(table(`<tr><th>Baskets</th></tr>${names}`, "<td>One<br>Two</td><td><div>5</div><div>each</div></td>")).toBe("Baskets\nOne Two: Points: 5 each");
    expect(table(names, "<td>SMALL</td><td>10</td><td>2</td>")).toBe("BASKET | Points\nSMALL: 10, 2");
    expect(table(names, "<td>SMALL</td><td><ul><li>Ten</li></ul></td>")).toBe("BASKET | Points\nSMALL\n• Ten");
  });

  it("keeps a heading short enough for the chunker, and a quoted title inside its erratum", () => {
    const long = "A Very Long Rule Title That Goes On And On For Quite A While Until It Is Nearly Ninety Letters";
    const got = chunksOf(page(chapter("01", "01. A", section("01.01", long, `${"first ".repeat(60)}end.\n<b>PACKING THE BIGGEST BASKET OF THEM ALL BEFORE LUNCH</b>\nSecond.`) +
      entry("01.01.01", "Entry", "third") + part("Errata", ["01.01", "Change to:\n<b>NEW TITLE</b>\nNew wording."]))));
    expect(got.map((c) => c.text)).toEqual([`${"first ".repeat(60)}end.`, "Second.", "third", "01.01\nChange to:\nNEW TITLE\nNew wording."]);
    expect(got.every((c) => c.heading!.length <= 90)).toBe(true);
    expect(got[1]!.heading).toMatch(/^01\.01 A Very.*…: Packing the Biggest Basket of Them All Before Lunch$/);
    expect(got[3]!.heading).toMatch(/^01\.01 A Very.*…: Errata$/);
  });

  it("doesn't take a page without chapters, or with too few, for the Core Rules", () => {
    expect(parseCoreRules("<html><h1>Not found</h1></html>")).toBeNull();
    expect(parseCoreRules(page("<p>Down for maintenance</p>"))).toBeNull();
    expect(problemWith(parseCoreRules(small)!)).toMatch(/only 5 chapters/);
  });
});

/** A made-up page as big as the real one. */
const whole = (word = "snack", version = "v1.7") => page(
  Array.from({ length: 25 }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return chapter(n, `${n}. Chapter ${word}`, Array.from({ length: 7 }, (_, j) => section(`${n}.0${j + 1}`, `Rule ${j}`, `${word} `.repeat(150))).join(""));
  }).join(""),
).replace("v1.7", version);

describe("checkCoreRules", () => {
  function db() {
    const cf = sqliteCf();
    for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) cf.db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
    return cf;
  }
  const site = (body: string, robots = "User-Agent: *\nAllow: /\n", status = 200) =>
    (async (url: string | URL | Request) => String(url).endsWith("/robots.txt") ? new Response(robots) : new Response(body, { status })) as typeof fetch;
  const row = (cf: ReturnType<typeof db>) => cf.db.prepare("SELECT title, category, file, url, last_updated, removed_at FROM documents WHERE object_id = ?").get(ONLINE_CORE_RULES_DOC) as Record<string, string> | undefined;

  it("records the page as a document, dated by GW's update log, with a new version only when its text changes", async () => {
    const cf = db();
    cf.db.exec("INSERT INTO update_log_versions (version, released, hash, fetched_at) VALUES ('v1.7', '2026-12-09', 'h', 'now')");
    const first = await checkCoreRules(cf.query, { fetch: site(whole()), now: new Date("2026-12-30T00:00:00Z") });
    expect(first.report).toMatchObject({ version: "v1.7", sections: 175, changed: true });
    const saved = row(cf)!;
    expect(saved).toMatchObject({ title: "Core Rules", category: "core-rules-and-key-downloads", url: CORE_RULES_URL, last_updated: "2026-12-09", file: versionFor(first.rules!) });
    expect((await checkCoreRules(cf.query, { fetch: site(whole()) })).report.changed).toBe(false);
    // A version the update log isn't read for yet is dated the day it was seen, and keeps that date.
    const next = { fetch: site(whole("biscuit", "v1.8")), now: new Date("2027-01-20T00:00:00Z") };
    expect((await checkCoreRules(cf.query, next)).report.changed).toBe(true);
    expect(row(cf)).toMatchObject({ last_updated: "2027-01-20" });
    expect(row(cf)!.file).not.toBe(saved.file);
    await checkCoreRules(cf.query, { ...next, now: new Date("2027-01-25T00:00:00Z") });
    expect(row(cf)).toMatchObject({ last_updated: "2027-01-20" });
  });

  it("dates a correction made without a new version number the day it was seen", async () => {
    const cf = db();
    cf.db.exec("INSERT INTO update_log_versions (version, released, hash, fetched_at) VALUES ('v1.7', '2026-12-09', 'h', 'now')");
    await checkCoreRules(cf.query, { fetch: site(whole()) });
    await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), now: new Date("2027-01-10T00:00:00Z") });
    await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), now: new Date("2027-01-11T00:00:00Z") });
    expect(row(cf)).toMatchObject({ last_updated: "2027-01-10" });
  });

  it("puts the version before back when the new one couldn't be finished", async () => {
    const cf = db();
    await checkCoreRules(cf.query, { fetch: site(whole()) });
    const old = row(cf)!;
    const done = (file: string) => cf.db.prepare(`INSERT INTO index_jobs (object_id, file, status, chunks, updated_at) VALUES (?1, ?2, 'done', 2, 'now')
      ON CONFLICT (object_id) DO UPDATE SET file = ?2, status = 'done'`).run(ONLINE_CORE_RULES_DOC, file);
    const removed: string[][] = [];
    const remove = async (ids: string[]) => void removed.push(ids);
    // Never finished: nothing to go back to.
    expect((await checkCoreRules(cf.query, { fetch: site(whole("cake")) })).undo).toBeUndefined();
    await checkCoreRules(cf.query, { fetch: site(whole()) });
    done(old.file as string);
    const chunk = cf.db.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, 1, 'h', 't', ?)");
    for (const id of ["a", "b"]) chunk.run(id, ONLINE_CORE_RULES_DOC, old.file as string);
    expect((await checkCoreRules(cf.query, { fetch: site(whole()) })).undo).toBeUndefined(); // unchanged

    const next = await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), remove });
    const file = row(cf)!.file as string;
    cf.db.prepare("UPDATE index_jobs SET file = ?, status = 'failed', attempts = 1").run(file);
    chunk.run("new", ONLINE_CORE_RULES_DOC, file);
    expect(await next.undo!()).toBe(true);
    expect(removed).toEqual([["new"]]); // none of the old version's
    expect(row(cf)!.file).toBe(old.file);
    expect(cf.db.prepare("SELECT file, status, attempts, chunks FROM index_jobs").get()).toMatchObject({ file: old.file, status: "done", attempts: 1, chunks: 2 });

    // It is tried twice more, then left alone, unless it is forced.
    for (const attempts of [2, 3]) {
      const retry = await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), remove });
      cf.db.prepare("UPDATE index_jobs SET file = ?, status = 'failed', attempts = 1, error = 'x'").run(file);
      expect(await retry.undo!()).toBe(true);
      expect(cf.db.prepare("SELECT attempts FROM index_jobs").get()).toMatchObject({ attempts });
    }
    expect(await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), remove })).toMatchObject({ report: { gaveUp: true }, rules: null });
    expect((await checkCoreRules(cf.query, { fetch: site(whole("pastry")) })).rules).not.toBeNull(); // another text
    cf.db.prepare("UPDATE documents SET file = ?").run(old.file as string);

    // A forced rebuild of the same text takes it out of use too.
    expect((await checkCoreRules(cf.query, { fetch: site(whole()), force: true, room: 0 })).report.waiting).toBe(true);
    const forced = await checkCoreRules(cf.query, { fetch: site(whole()), force: true });
    cf.db.prepare("DELETE FROM index_jobs").run();
    expect(await forced.undo!()).toBe(true);
    expect(cf.db.prepare("SELECT file, status FROM index_jobs").get()).toMatchObject({ file: old.file, status: "done" });

    const again = await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), remove });
    done(file);
    expect(await again.undo!()).toBe(false);
    expect(row(cf)!.file).toBe(file);
    // With the old chunks already going, there is nothing to go back to.
    cf.db.prepare("UPDATE documents SET file = ?").run(old.file as string);
    done(old.file as string);
    const late = await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), remove });
    cf.db.prepare("UPDATE index_jobs SET file = ?, status = 'failed'").run(file);
    await forgetPrevious(cf.query);
    expect(await late.undo!()).toBe(false);
    // Too big for one run: it goes on where it stopped instead.
    expect((await checkCoreRules(cf.query, { fetch: site(whole("cake")), room: 10, most: 10 })).undo).toBeUndefined();
  });

  it("puts back the version a killed run took out of use", async () => {
    const cf = db();
    await checkCoreRules(cf.query, { fetch: site(whole()) });
    const old = row(cf)!.file as string;
    cf.db.prepare("INSERT INTO index_jobs (object_id, file, status, chunks, updated_at) VALUES (?, ?, 'done', 1, 'now')").run(ONLINE_CORE_RULES_DOC, old);
    cf.db.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES ('a', ?, 1, 'h', 't', ?)").run(ONLINE_CORE_RULES_DOC, old);
    const killed = async () => {
      await checkCoreRules(cf.query, { fetch: site(whole("biscuit")) });
      cf.db.prepare("UPDATE index_jobs SET file = ?, status = 'pending', attempts = 0, error = NULL").run(row(cf)!.file as string);
    };
    await killed();
    // Even when the page can't be read next time.
    await expect(checkCoreRules(cf.query, { fetch: site("<html></html>") })).rejects.toThrow();
    expect(row(cf)!.file).toBe(old);
    await killed();
    // The next run has no room for the new one, or can't finish it either: the old one is in use again.
    expect((await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), room: 0 })).report.waiting).toBe(true);
    expect(row(cf)!.file).toBe(old);
    expect(cf.db.prepare("SELECT file, status FROM index_jobs").get()).toMatchObject({ file: old, status: "done" });
    const removed: string[][] = [];
    await killed();
    cf.db.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES ('new', ?, 1, 'h', 't', ?)").run(ONLINE_CORE_RULES_DOC, row(cf)!.file as string);
    await expect(checkCoreRules(cf.query, { fetch: site("<html></html>"), remove: async (ids) => void removed.push(ids) })).rejects.toThrow();
    expect(removed).toEqual([["new"]]);
    // A text that kills every run is given up on.
    expect(await checkCoreRules(cf.query, { fetch: site(whole("biscuit")) })).toMatchObject({ report: { gaveUp: true }, rules: null });
    expect(row(cf)!.file).toBe(old);
  });

  it("goes ahead with a page bigger than any run can hold, rather than wait for ever", async () => {
    const cf = db();
    await checkCoreRules(cf.query, { fetch: site(whole()) });
    expect((await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), room: 9, most: 10 })).report.waiting).toBe(true);
    expect((await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), room: 10, most: 10 })).rules).not.toBeNull();
  });

  it("keeps the copy in use until a run can embed all of the new one", async () => {
    const cf = db();
    expect((await checkCoreRules(cf.query, { fetch: site(whole()), room: 0 })).rules).not.toBeNull(); // nothing to keep yet
    const { file } = row(cf)!;
    const waiting = await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), room: 10 });
    expect(waiting).toMatchObject({ report: { waiting: true }, rules: null });
    expect(row(cf)!.file).toBe(file);
    expect((await checkCoreRules(cf.query, { fetch: site(whole()), room: 0 })).rules).not.toBeNull(); // unchanged: carries on
    expect((await checkCoreRules(cf.query, { fetch: site(whole("biscuit")), room: 850 })).report.waiting).toBeUndefined();
    expect(row(cf)!.file).not.toBe(file);
  });

  it("keeps the copy it has when the page is missing, cut short or not allowed, and never quotes it in the error", async () => {
    const cf = db();
    await checkCoreRules(cf.query, { fetch: site(whole()) });
    const { file } = row(cf)!;
    await expect(checkCoreRules(cf.query, { fetch: site("gone", undefined, 404) })).rejects.toThrow("HTTP 404");
    await expect(checkCoreRules(cf.query, { fetch: site(small) })).rejects.toThrow(/^(?!.*(?:crumb|Biscuit)).*only 5 chapters/);
    const blocked = await checkCoreRules(cf.query, { fetch: site(whole("cake"), "User-Agent: *\nDisallow: /en/core-rules\n") });
    expect(blocked.report.skipped).toMatch(/robots/);
    expect(row(cf)!.file).toBe(file);
  });

  it("opens the version on record for the indexer, and sits out a run that couldn't read the page", async () => {
    const rules = parseCoreRules(whole())!;
    const pdf = await coreRulesLoader(rules)({ file: versionFor(rules) });
    expect(pdf.numPages).toBe(25);
    expect((await pdf.page(25)).page).toBe(25);
    await expect(coreRulesLoader(rules)({ file: "gw-core-rules-old" })).rejects.toThrow("changed since");
    const cf = db();
    await checkCoreRules(cf.query, { fetch: site(whole()) });
    cf.db.prepare("INSERT INTO index_jobs (object_id, file, status, updated_at) VALUES (?, 'f', 'done', 'now')").run(ONLINE_CORE_RULES_DOC);
    const jobs = restJobStore(cf as unknown as Cloudflare, { category: "wahapedia", only: false, except: ONLINE_CORE_RULES_DOC });
    await jobs.forget("all");
    await jobs.forget(ONLINE_CORE_RULES_DOC);
    expect(await jobs.planRows()).toEqual([]);
    expect(cf.db.prepare("SELECT status FROM index_jobs").all()).toHaveLength(1);
  });

  it("isn't reported as changes by the changelog", async () => {
    const cf = db();
    await checkCoreRules(cf.query, { fetch: site(whole()) });
    const file = row(cf)!.file!;
    cf.db.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES ('c:1:0', ?, 1, '01.01 X', 'text', ?)").run(ONLINE_CORE_RULES_DOC, file);
    cf.db.prepare("INSERT INTO index_jobs (object_id, file, status, updated_at) VALUES (?, ?, 'done', 'now')").run(ONLINE_CORE_RULES_DOC, file);
    expect(await updateChangelog(cf.query)).toMatchObject({ archived: 0, newDocuments: [] });
  });
});
