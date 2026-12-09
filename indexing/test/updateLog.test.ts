import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkUpdateLog, isoDate, parseUpdateLog, LOG_URL } from "../updateLog";
import { sqliteCf } from "./sqlite";

const MIGRATIONS = join(import.meta.dirname, "../../migrations");

const entry = (where: string, what: string) =>
  `<div class="print:break-inside-avoid-page"><div class="bg-accent mb-2 flex flex-col"><span class="mb-2 text-lg">${where}</span><span>${what}</span></div></div>`;

const page = `<html><body><div><h2 class="text-xl">v1.7</h2></div>
<h1 class="font-header">UPDATE LOG</h1>
<div><button>v1.6 - October 23, 2026</button></div>
<div><h2 class="font-header">v1.7 - December 9, 2026</h2>
<h3>Core Rules</h3>
<h2>Event Companion</h2><h3>Errata</h3>${entry("Chapter Approved Mission Deck, Determined Acquisition", "Change to: ‘objectives’ that you did not control.")}
<h2>Core Rules</h2><h3>Errata</h3>${entry("01.02.06", "Add: ▪ A unit must be split into two units.")}
<h3>Asuryani</h3><h2>Codex: Aeldari</h2><h3>Errata</h3>${entry("Wraithknight", "Change Toughness to 12.")}
<h3>Necrons</h3><h2>Codex: Necrons</h2><h3>Errata</h3>${entry("Reanimation Protocols", "Change to D3+1.")}${entry("Overlord", "Add Strategic Commander.")}
<h3>FAQs</h3>${entry("<i>Do Warriors re-roll the D3?</i>", "Yes.")}
<h3>Adeptus Titanicus</h3>
<h2>v1.6 - October 23, 2026</h2><h3>Orks</h3><h2>Codex: Orks</h2><h3>Errata</h3>${entry("Old", "Old change.")}
</div><footer>Terms</footer></body></html>`;

describe("parseUpdateLog", () => {
  it("reads dates", () => {
    expect(isoDate("December 9, 2026")).toBe("2026-12-09");
    expect(isoDate("Smarch 9, 2026")).toBeNull();
  });

  it("reads the current version's entries under their army and publication", () => {
    const log = parseUpdateLog(page)!;
    expect([log.version, log.released]).toEqual(["v1.7", "2026-12-09"]);
    expect(log.rows.map((r) => [r.faction, r.heading])).toEqual([
      [null, "Event Companion – Errata"],
      [null, "Core Rules – Errata"],
      ["aeldari", "Codex: Aeldari – Errata"],
      ["necrons", "Codex: Necrons – Errata"],
      ["necrons", "Codex: Necrons – FAQs"],
    ]);
    expect(log.rows[3]!.text).toBe("Reanimation Protocols\nChange to D3+1.\n\nOverlord\nAdd Strategic Commander.");
    expect(log.rows.map((r) => r.text).join(" ")).not.toMatch(/Old change/);
  });

  it("is null for a page that isn't the log", () => {
    expect(parseUpdateLog("<html><h1>Something else</h1></html>")).toBeNull();
  });
});

describe("checkUpdateLog", () => {
  function db() {
    const cf = sqliteCf();
    for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) cf.db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
    return cf;
  }
  const fakeFetch = (body = page, robots = "User-Agent: *\nAllow: /\n") =>
    (async (url: string | URL | Request) => new Response(String(url).endsWith("/robots.txt") ? robots : body, { status: 200 })) as typeof fetch;

  it("stores the log once and rewrites it only when it changes", async () => {
    const cf = db();
    expect(await checkUpdateLog(cf.query, { fetch: fakeFetch() })).toMatchObject({ version: "v1.7", rows: 5, changed: true });
    expect(cf.db.prepare("SELECT source, ref, url, released, faction FROM rule_changes WHERE faction = 'aeldari'").all()).toEqual([
      { source: "official-log", ref: `${LOG_URL}#v1.7`, url: LOG_URL, released: "2026-12-09", faction: "aeldari" },
    ]);
    expect(await checkUpdateLog(cf.query, { fetch: fakeFetch() })).toMatchObject({ changed: false });
    await checkUpdateLog(cf.query, { fetch: fakeFetch(page.replace("Change Toughness to 12.", "Change Toughness to 11.")) });
    expect(cf.db.prepare("SELECT count(*) AS n FROM rule_changes").get()).toEqual({ n: 5 });
  });

  it("stays away when robots.txt says so, or can't be read", async () => {
    expect(await checkUpdateLog(db().query, { fetch: fakeFetch(page, "User-Agent: *\nDisallow: /\n") })).toMatchObject({ skipped: expect.stringMatching(/robots/) });
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await expect(checkUpdateLog(db().query, { fetch: down })).rejects.toThrow(/503/);
  });
});
