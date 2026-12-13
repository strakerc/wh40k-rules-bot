import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changeLines, checkOfficialPoints, factionPages, parsePointsPage, pointsRows, slugFaction, POINTS_HEADING, SITEMAP_URL } from "../officialPoints";
import { SITE } from "../updateLog";
import { sqliteCf } from "./sqlite";

const MIGRATIONS = join(import.meta.dirname, "../../migrations");

// Laid out like GW's points pages, with made-up names and costs.
const div = (s: string, cls = "") => `<div class="${cls}">${s}</div>`;
const span = (s: string, cls = "") => `<span class="${cls}">${s}</span>`;
const unit = (name: string, mark: string, body: string) =>
  div(div(span(name) + (mark ? span(mark) : ""), "bg-emerald-600") + body);
const page = (extra = "") => `<html><head><script>self.__next_f.push(["▼ (-99) 1 pts"])</script></head><body>
${div("NECRONS")}${div("v1.7")}${div("FACTION POINTS")}
${div("DETACHMENTS")}${div("TEST DYNASTY")}${div("2DP")}${div("ENHANCEMENTS")}
<ul><li>${span("Shiny Bauble")}${span("15 pts")}</li><li>${span("Grim Trinket")}${span("▲ (+5) 20 pts", "text-red")}</li></ul>
${div("OTHER DYNASTY")}${div("1DP")}<ul><li>${span("Plain Charm")}${span("10 pts")}</li></ul>
${unit("TEST OVERLORD", "▼", `${div("YOUR 1ST UNIT COSTS")}${div("1 model")}${span("▼ (-10) 60 pts")}${div("YOUR 2ND + UNIT COSTS")}${div("1 model")}${span("▼ (-10) 70 pts")}${div("LEADER")}${div("TEST WARRIORS")}`)}
${unit("TEST WARRIORS", "", `${div("YOUR UNIT COSTS")}${div("10 models")}${span("90 pts")}`)}
${unit("TEST KNIGHTS", "▲▼", `${div("YOUR 1ST TO 2ND UNITS COST")}${div("3 models")}${span("▲ (+5) 115 pts")}${div("6 models")}${span("230 pts")}${div("YOUR 3RD + UNIT COSTS")}${div("3 models")}${span("▼ (-5) 120 pts")}${div("WARGEAR OPTIONS")}${div("per Test Shield")}${span("▲ (+5) 10 pts")}`)}
${extra}<footer>Terms of Website Use</footer></body></html>`;

describe("parsePointsPage", () => {
  it("reads the version and every cost marked as changed, by unit, bracket, models and enhancement, biggest moves first", () => {
    const p = parsePointsPage(page())!;
    expect(p.version).toBe("v1.7");
    expect(changeLines(p.changes)).toEqual([
      "- TEST OVERLORD: 60 pts (down 10) for your 1st unit, 1 model; 70 pts (down 10) for your 2nd+ unit, 1 model",
      "- Enhancement Grim Trinket (TEST DYNASTY): 20 pts (up 5)",
      "- TEST KNIGHTS: 115 pts (up 5) for your 1st to 2nd units, 3 models; 120 pts (down 5) for your 3rd+ unit, 3 models",
      "- TEST KNIGHTS, wargear per Test Shield: 10 pts (up 5)",
    ]);
  });

  it("gives a unit's cost to the unit even without a model count", () => {
    const p = parsePointsPage(page(unit("TEST TANK", "▼", `${div("YOUR UNIT COSTS")}${span("▼ (-15) 150 pts")}`)))!;
    expect(changeLines(p.changes)[0]).toBe("- TEST TANK: 150 pts (down 15)");
  });

  it("has no version on a page that isn't a points page", () => {
    expect(parsePointsPage("<html><body><p>Not found</p></body></html>")).toBeNull();
  });

  it("packs changes into rows that each say what they are", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `- UNIT ${i}: ${"9".repeat(40)} pts (down 5) for 1 model`);
    const rows = pointsRows("v1.7", lines);
    expect(rows.length).toBeGreaterThan(1);
    for (const r of rows) {
      expect(r.length).toBeLessThanOrEqual(1_200);
      expect(r.startsWith("Points changes in Munitorum Field Manual v1.7")).toBe(true);
    }
    expect(rows.join("\n").match(/- UNIT/g)!.length).toBe(40);
  });
});

describe("faction pages", () => {
  it("come from the sitemap, on the site only", () => {
    const sm = `<urlset><url><loc>${SITE}/</loc></url><url><loc>${SITE}/necrons</loc></url><url><loc>${SITE}/imperial-agents</loc></url>
<url><loc>https://evil.example/orks</loc></url><url><loc>${SITE}/en/necrons/updates</loc></url></urlset>`;
    expect(factionPages(sm)).toEqual([{ slug: "necrons", faction: "necrons" }, { slug: "imperial-agents", faction: "agents-of-the-imperium" }]);
    const localized = `<urlset><url><loc>${SITE}/en</loc></url><url><loc>${SITE}/en/core-rules</loc></url><url><loc>${SITE}/en/orks</loc></url></urlset>`;
    expect(factionPages(localized)).toEqual([{ slug: "orks", faction: "orks" }]);
  });

  it("map to armies", () => {
    expect(slugFaction("necrons")).toBe("necrons");
    expect(slugFaction("imperial-agents")).toBe("agents-of-the-imperium");
    expect(slugFaction("space-wolves")).toBe("space-wolves");
    expect(slugFaction("titan-legions")).toBeNull();
  });
});

describe("checkOfficialPoints", () => {
  function db() {
    const cf = sqliteCf();
    for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) cf.db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
    cf.db.prepare("INSERT INTO update_log_versions (version, released, hash, fetched_at) VALUES ('v1.7', '2026-12-09', 'h', '')").run();
    return cf;
  }
  const sitemap = `<urlset><url><loc>${SITE}/necrons</loc></url><url><loc>${SITE}/space-wolves</loc></url><url><loc>${SITE}/space-marines</loc></url><url><loc>${SITE}/titan-legions</loc></url></urlset>`;
  const wolves = unit("TEST WOLF LORD", "▲", `${div("YOUR UNIT COSTS")}${div("1 model")}${span("▲ (+20) 170 pts")}`);
  const fakeFetch = (pages: Record<string, string>) => {
    const calls: string[] = [];
    const f = (async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      if (u.endsWith("/robots.txt")) return new Response("User-Agent: *\nAllow: /\n");
      if (u === SITEMAP_URL) return new Response(sitemap);
      const slug = u.split("/").at(-1)!;
      return pages[slug] ? new Response(pages[slug]) : new Response("missing", { status: 404 });
    }) as typeof fetch;
    return { f, calls };
  };
  const sleep = async () => {};
  const NOW = new Date("2026-12-10T08:00:00Z");

  it("writes each army's marked changes, leaves a chapter only its own, and skips unchanged pages", async () => {
    const cf = db();
    const marines = page();
    const { f } = fakeFetch({ necrons: page(), "space-marines": marines, "space-wolves": page(wolves), "titan-legions": page() });
    const r = await checkOfficialPoints(cf.query, { fetch: f, sleep, now: NOW });
    expect(r.failed).toEqual([]);
    expect(r.changed.sort()).toEqual(["necrons", "space-marines", "space-wolves"]);
    const rows = cf.db.prepare("SELECT source, ref, title, released, faction, heading, added FROM rule_changes ORDER BY faction").all() as Record<string, string>[];
    expect(rows.map((x) => [x.source, x.faction, x.heading, x.title, x.released])).toEqual([
      ["official-log", "necrons", POINTS_HEADING, "Munitorum Field Manual v1.7", "2026-12-09"],
      ["official-log", "space-marines", POINTS_HEADING, "Munitorum Field Manual v1.7", "2026-12-09"],
      ["official-log", "space-wolves", POINTS_HEADING, "Munitorum Field Manual v1.7", "2026-12-09"],
    ]);
    expect(rows[2]!.added).toBe("Points changes in Munitorum Field Manual v1.7 (from the previous version):\n- TEST WOLF LORD: 170 pts (up 20) for 1 model");
    expect(rows[0]!.ref).toBe(`${SITE}/en/necrons#v1.7`);

    // Read again within 20 hours: nothing fetched.
    const again = fakeFetch({});
    expect((await checkOfficialPoints(cf.query, { fetch: again.f, sleep, now: new Date("2026-12-10T12:00:00Z") })).skipped).toMatch(/20 hours/);
    expect(again.calls).toEqual([]);

    // A day later, a changed page is rewritten and the rest are left alone.
    const later = fakeFetch({ necrons: page(wolves), "space-marines": marines, "space-wolves": page(wolves) });
    const r2 = await checkOfficialPoints(cf.query, { fetch: later.f, sleep, now: new Date("2026-12-11T09:00:00Z") });
    expect(r2.changed).toEqual(["necrons"]);
    const nec = cf.db.prepare("SELECT added FROM rule_changes WHERE faction = 'necrons'").all() as { added: string }[];
    expect(nec.length).toBe(1);
    expect(nec[0]!.added).toContain("TEST WOLF LORD");
  });

  it("reads again early when the update log moves to a new version", async () => {
    const cf = db();
    const { f } = fakeFetch({ necrons: page() });
    await checkOfficialPoints(cf.query, { fetch: f, sleep, now: NOW });
    cf.db.prepare("INSERT INTO update_log_versions (version, released, hash, fetched_at) VALUES ('v1.8', '2026-12-10', 'h', '')").run();
    const soon = fakeFetch({ necrons: page() });
    expect((await checkOfficialPoints(cf.query, { fetch: soon.f, sleep, now: new Date("2026-12-10T09:00:00Z") })).skipped).toMatch(/3 hours/);
    const next = fakeFetch({ necrons: page() });
    await checkOfficialPoints(cf.query, { fetch: next.f, sleep, now: new Date("2026-12-10T11:30:00Z") });
    expect(next.calls.length).toBeGreaterThan(0);
    // Once per log version: the pages kept v1.7, and the next early read waits the full 20 hours.
    const after = fakeFetch({ necrons: page() });
    expect((await checkOfficialPoints(cf.query, { fetch: after.f, sleep, now: new Date("2026-12-10T15:00:00Z") })).skipped).toMatch(/20 hours/);
  });

  it("keeps a chapter's rows when its main army's page fails", async () => {
    const cf = db();
    const { f } = fakeFetch({ necrons: page(), "space-wolves": page(wolves) });
    const r = await checkOfficialPoints(cf.query, { fetch: f, sleep, now: NOW });
    expect(r.failed.sort()).toEqual(["space-marines: HTTP 404", "space-wolves: its main army's page (space-marines) was not read"]);
    expect(cf.db.prepare("SELECT COUNT(*) AS n FROM rule_changes WHERE faction = 'space-wolves'").get()).toEqual({ n: 0 });
  });

  it("reports a page that fails without its text", async () => {
    const cf = db();
    const { f } = fakeFetch({ necrons: "<html><body>secret rules text</body></html>" });
    const r = await checkOfficialPoints(cf.query, { fetch: f, sleep, now: NOW });
    expect(r.failed.find((x) => x.startsWith("necrons"))).toMatch(/^necrons: no version found \(\d+ characters\)$/);
    expect(r.failed.join(" ")).not.toContain("secret");
  });
});
