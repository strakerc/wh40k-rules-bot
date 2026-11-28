import { describe, expect, it } from "vitest";
import { bodySize, chunkPages } from "../../workers/ingest/src/chunk";
import { cardLoader, cardSlugs, checkRapidIngress, decode, parseCard, versionFor, type Card, type CardStore } from "../rapidIngress";

// Made-up pages with the same markup as the site's (no real card text).
const hub = (slugs: string[]) =>
  `<html><body><header><h1>40k Missions<small>11th edition</small></h1></header><h2 id="primary">Primary</h2>
   <section><div><h3 data-fd="TH">Alpha Family</h3><a href="/40k-missions/alpha-family">All 5 Alpha Family cards</a></div>
   <div>${slugs.map((s) => `<a href="/40k-missions/${s}" data-mission-slug="${s}"><span>vs <span>Beta</span></span><span>${s}</span></a>`).join("")}</div></section></body></html>`;

const card = (name: string, sub: string, extra = "") =>
  `<html><head><script>var x = "<h2>not this</h2>";</script></head><body><header><h1>${name}<small>vs <span data-fd="TH">${sub}</span></small></h1></header>
   <div><article data-deck="TH"><header><div>Primary mission · ${sub}</div><h3>${name}</h3></header>
   <div><section><div>End of your Command phase</div><div><span><b>3</b><small>VP</small></span><p>Hold the centre marker &amp; one other.</p></div></section></div></article></div>
   <h2>Layouts for this mission</h2><div><article><div><h3>Layout A</h3><dl><div><dt>Narrowest gap</dt><dd>8.0&quot;</dd></div></dl></div></article></div>
   <h2>How to play it</h2><div><section><h3>Game plan</h3><ul><li>Move early and screen the flank with something cheap.</li></ul></section></div>
   ${extra}
   <h2>Other Alpha cards</h2><div><a href="/40k-missions/other">Other</a></div>
   <footer>This is a summary, not the card text.</footer></body></html>`;

describe("parseCard", () => {
  it("reads title, headings and scoring lines", () => {
    const c = parseCard("first-strike", card("First Strike", "Beta Family"))!;
    expect(c.title).toBe("Rapid Ingress summary: First Strike (vs Beta Family)");
    expect(c.url).toBe("https://rapidingress.com/40k-missions/first-strike");
    const texts = c.lines.map((l) => [l.text, l.size]);
    expect(texts).toContainEqual(["Layouts for this mission: Layout A", 14]);
    expect(texts).toContainEqual(["How to play it: Game plan", 14]);
    expect(c.text).toContain("3 VP: Hold the centre marker & one other.");
    expect(c.text).toContain('Narrowest gap: 8.0"');
    expect(c.text).not.toContain("Other Alpha cards");
    expect(c.text).not.toContain("not this");
  });

  it("skips pages with no card, and the family pages that repeat five cards", () => {
    expect(parseCard("alpha-family", hub(["a"]))).toBeNull();
    const family = `<h1>Alpha<small>Primary missions</small></h1>${'<article data-deck="TH"><h3>x</h3></article>'.repeat(5)}`;
    expect(parseCard("alpha-family", family)).toBeNull();
  });

  it("chunks under the page's headings", () => {
    const c = parseCard("first-strike", card("First Strike", "Beta Family"))!;
    const page = { page: 1, lines: c.lines };
    const { chunks } = chunkPages("ri::first-strike", versionFor(c), [page], bodySize([page]), null);
    expect(chunks.map((ch) => ch.heading)).toEqual(["First Strike", "Layouts for this mission: Layout A", "How to play it: Game plan"]);
    expect(chunks[0]!.text).toContain("3 VP:");
  });

  it("decodes entities", () => {
    expect(decode("No Man&#39;s Land &#x2014; 8&quot;")).toBe("No Man's Land — 8\"");
  });
});

describe("cardSlugs", () => {
  it("lists linked card pages once each, in order", () => {
    expect(cardSlugs(hub(["b", "a", "b"]))).toEqual(["alpha-family", "b", "a"]);
  });
});

function memoryStore(lastChecked: string | null = null) {
  const rows = new Map<string, { file: string; removed: boolean }>();
  const store: CardStore = {
    lastChecked: async () => lastChecked,
    save: async (c: Card) => {
      const id = `ri::${c.slug}`;
      const prev = rows.get(id);
      rows.set(id, { file: versionFor(c), removed: false });
      return !prev || prev.file !== versionFor(c) || prev.removed;
    },
    removeOthers: async (keep, _at, maxShare) => {
      const live = [...rows].filter(([, r]) => !r.removed);
      const gone = live.filter(([id]) => !keep.includes(id));
      if (gone.length > Math.max(3, live.length * maxShare)) throw new Error(`would remove ${gone.length}`);
      for (const [, r] of gone) r.removed = true;
      return gone.length;
    },
  };
  return { store, rows };
}

function site(slugs: string[], body: (slug: string) => string = (s) => card(s.toUpperCase(), "Beta"), broken = new Set<string>()) {
  const urls: string[] = [];
  const get = (async (url: string) => {
    urls.push(url);
    const slug = url.split("/40k-missions")[1]!.replace(/^\//, "");
    if (broken.has(slug)) return new Response("no", { status: 500 });
    return new Response(slug ? (slug === "alpha-family" ? hub(slugs) : body(slug)) : hub(slugs));
  }) as unknown as typeof fetch;
  return { get, urls };
}

const many = Array.from({ length: 12 }, (_, i) => `card-${i}`);

describe("checkRapidIngress", () => {
  it("records every card, then only reports changes", async () => {
    const { store, rows } = memoryStore();
    const s = site(many);
    const first = await checkRapidIngress(store, { fetch: s.get, sleep: async () => {} });
    expect(first.report).toMatchObject({ checked: 12, removed: 0 });
    expect(first.report.changed).toHaveLength(12);
    expect(first.cards.size).toBe(12);
    expect(s.urls[0]).toBe("https://rapidingress.com/40k-missions");

    const second = await checkRapidIngress(store, { fetch: site(many.slice(1)).get, sleep: async () => {}, force: true });
    expect(second.report).toMatchObject({ checked: 11, changed: [], removed: 1 });
    expect(rows.get("ri::card-0")!.removed).toBe(true);
  });

  it("waits a day between checks unless forced, and waits between pages", async () => {
    const now = new Date("2026-11-28T12:00:00Z");
    const { store } = memoryStore("2026-11-28T06:00:00Z");
    const s = site(many);
    expect((await checkRapidIngress(store, { fetch: s.get, now: () => now })).report.skipped).toBe(true);
    expect(s.urls).toEqual([]);
    const waits: number[] = [];
    await checkRapidIngress(store, { fetch: s.get, now: () => now, force: true, sleep: async (ms) => void waits.push(ms) });
    expect(waits.length).toBeGreaterThan(10);
    expect(waits.every((w) => w > 900 && w <= 1000)).toBe(true);
  });

  it("carries on past a broken page, and removes nothing after a failed or implausible check", async () => {
    const { store, rows } = memoryStore();
    await checkRapidIngress(store, { fetch: site(many).get, sleep: async () => {} });
    const r = await checkRapidIngress(store, { fetch: site(many.slice(1), undefined, new Set(["card-5"])).get, sleep: async () => {}, force: true });
    expect(r.report.checked).toBe(10);
    expect(r.report.failed).toEqual(["card-5: https://rapidingress.com/40k-missions/card-5 returned HTTP 500"]);
    expect(r.report.removed).toBe(0);
    expect(rows.get("ri::card-0")!.removed).toBe(false);

    const half = await checkRapidIngress(store, { fetch: site(many.slice(0, 9)).get, sleep: async () => {}, force: true });
    expect(half.report.failed).toEqual([]); // fewer than 10 parsed cards: no removal attempted
    expect(half.report.removed).toBe(0);
  });

  it("refuses a hub that suddenly lists almost nothing", async () => {
    const { store, rows } = memoryStore();
    await expect(checkRapidIngress(store, { fetch: site(["one"]).get, sleep: async () => {} })).rejects.toThrow(/only 2 cards/);
    expect(rows.size).toBe(0);
  });
});

describe("cardLoader", () => {
  it("only fetches Rapid Ingress mission pages", async () => {
    const open = cardLoader(new Map(), site(many).get);
    await expect(open({ objectId: "ri::x", url: "https://evil.example/40k-missions/x", file: "f" })).rejects.toThrow(/Not a Rapid Ingress/);
    const current = versionFor(parseCard("card-1", card("CARD-1", "Beta"))!);
    const pdf = await open({ objectId: "ri::card-1", url: "https://rapidingress.com/40k-missions/card-1", file: current });
    expect((await pdf.page(1)).lines[0]!.text).toBe("CARD-1");
  });

  it("won't index text that changed since the version on record", async () => {
    const open = cardLoader(new Map(), site(many).get);
    await expect(open({ objectId: "ri::card-2", url: "https://rapidingress.com/40k-missions/card-2", file: "old" })).rejects.toThrow(/changed since/);
  });
});
