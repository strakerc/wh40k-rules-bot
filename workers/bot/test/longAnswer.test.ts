// A long "what changed?" answer cites ~25 sources; written out in full, the citations alone overflow Discord's embed
// limit. The answer must still reach members whole (2026-12-18: a Chaos Knights answer stopped mid-detachments).
import { describe, expect, it } from "vitest";
import { renderAnswer } from "../src/render";
import type { Source } from "../src/retrieve";

const LOG = "https://40k-rules.warhammer-community.com/en/update-log";
const PACK = "https://assets.warhammer-community.com/eng_09-12_warhammer_40000_faction_pack_chaos_knights-bhrr78q4tc-a8ipwgohad.pdf";

function sources(): Source[] {
  const s = (key: string, over: Partial<Source>): Source => ({
    key, chunkId: key, docId: "d", docTitle: "Warhammer 40,000 rules update log v1.7", docVersion: "v1.7", page: 0,
    heading: "Codex: Chaos Knights – Errata", text: "", url: LOG, kind: "update-log", ...over,
  });
  const out: Source[] = [s("S1", { docTitle: "Munitorum Field Manual v1.7", heading: "Points", url: "https://40k-rules.warhammer-community.com/en/chaos-knights" })];
  for (let i = 2; i <= 11; i++) out.push(s(`S${i}`, i > 9 ? { heading: "Imperial Armour: Chaos Knights – Errata" } : {}));
  out.push(s("S12", { docTitle: "Faction Pack: Chaos Knights", page: 26, heading: "Lords of Dread Detachment", url: `${PACK}#page=26`, kind: "change-log" }));
  out.push(s("S13", { docTitle: "Warhammer Community: Warhammer 40,000: December update – Forces of Chaos", heading: "Chaos Knights",
    url: "https://www.warhammer-community.com/en-gb/articles/moqhz9rf/warhammer-40000-december-update-forces-of-chaos/", kind: "update-article" }));
  for (let i = 14; i <= 27; i++) {
    out.push(s(`S${i}`, { docTitle: "Faction Pack: Chaos Knights", page: 20 + (i % 8), heading: `Chaos Knights – Section ${i} with a longer title`, url: `${PACK}#page=${20 + (i % 8)}`, kind: "faction" as Source["kind"] }));
  }
  return out;
}

// The bot's real answer, as stored in D1 (bot_answers 1583405844371087401).
const ANSWER = `Answering from the **December 2026 update** (rules update log v1.7 and Munitorum Field Manual v1.7, 9 December 2026).

**Army rules**
- **New Strategic Commander** rule: if your Warlord has it, you gain 1CP at the start of each battle round. It is added to every big Knight datasheet, from the Knight Tyrant and Desecrator to the Acastus and Cerastus Knights [S2, S10].
- **Harbingers of Dread:** Deathly Terror is active from the start of the battle. At the start of battle rounds 1, 2 and 4, you either pick one Dread ability or roll for two at random, re-rolling duplicates [S3, S17].
- **Dread abilities reworked:**
  - Despair now makes one enemy unit within 12" of a friendly Character take a battle-shock roll.
  - Darkness gives Stealth to your Knights more than 12" from the enemy unit that is shooting.
  - Delirium no longer needs the enemy to be Below Half-strength [S4, S17]. The Faction Pack text still shows that requirement, but the update log and Games Workshop's article both drop it [S21].
- **Super-heavy Walker reworded:** models can move through non-Titanic enemy models and through terrain 4" or less tall. You can also opt into MOBILE for a move, then roll a D6 and suffer D3 mortal wounds on a 1 [S2, S25].

**Detachments**
- **Traitoris Lance:** every Dread ability is active from battle round 1. Malevolent Heraldry is now a 9" -1 Ld effect. Storm of Darkness and Imperious Advance are reworded [S9, S19].
- **Houndpack Lance:** Marked Prey grants Lethal Hits or Sustained Hits 1. Three War Dogs gain the Character keyword and Strategic Commander [S7].
- **Helhunt Lance:** changes to Masters of the Pack, Aspect of the Beast, Flush the Quarry (now grants MOBILE) and Merciless Fusillade (now Sustained Hits 1) [S5, S6].
- **Other detachments:**
  - Hunting Warpack: Scenting Fear now gives the target +3" detection range [S7].
  - Bastions of Tyranny: Knight Tyrants get +1 to hit units below Starting Strength [S2].
  - Lords of Dread: Claimed for the Dark Gods is now used at the end of your Movement phase, and Mirror of Fates adds 1CP to an enemy stratagem's cost [S14, S27].

**Datasheets**
- New weapon profiles for the Desecrator, Despoiler, Ruinator, Tyrant, Abominant, Acheron and Castigator [S8, S9, S10, S11, S18, S20].
- Knight Tyrant: Infernal Aegis now gives Feel No Pain 6+ to War Dogs within 6" [S20].
- Asterius and Porphyrion gain the Character keyword but can't take enhancements [S10].

**Points** [S1]
- Knight Tyrant: 400 pts (up 10), or 420 pts for your second and later (up 10).
- Blasphemous Engine: 25 pts (down 10).
- Blade of Celerity: 25 pts (down 10).
- Malevolent Heraldry: 20 pts (down 10).
- Blessing of the Dark Master: 30 pts (up 10).`;

const KEYS = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10", "S11", "S14", "S17", "S18", "S19", "S20", "S21", "S25", "S27"];

function embedTotal(e: any): number {
  return e.title.length + e.description.length + e.footer.text.length + e.fields.reduce((n: number, f: any) => n + f.name.length + f.value.length, 0);
}

describe("a long answer with many citations", () => {
  const msg = renderAnswer("id", { answer: ANSWER, sourceKeys: KEYS, noteKeys: [], confidence: "high", model: "m" }, { sources: sources(), notes: [] }) as any;
  const e = msg.embeds[0];

  it("is sent whole, down to the last points line", () => {
    expect(e.description).toContain("**Detachments**");
    expect(e.description).toContain("Blessing of the Dark Master: 30 pts (up 10).");
    expect(e.description.endsWith("…")).toBe(false);
  });

  it("stays inside Discord's embed limits", () => {
    expect(e.description.length).toBeLessThanOrEqual(4096);
    for (const f of e.fields) expect(f.value.length).toBeLessThanOrEqual(1024);
    expect(embedTotal(e)).toBeLessThanOrEqual(6000);
  });

  it("numbers its citations, and every number is in the references", () => {
    const refs = e.fields.filter((f: any) => f.name.startsWith("References")).map((f: any) => f.value).join("\n");
    const used = new Set([...e.description.matchAll(/\[(\d+(?:, \d+)*)\]/g)].flatMap((m: RegExpMatchArray) => m[1]!.split(", ")));
    expect(used.size).toBeGreaterThan(1);
    for (const n of used) expect(refs).toContain(`**[${n}]**`);
    expect(e.description).not.toMatch(/\[S\d+/);
  });

  it("lists a repeated source once", () => {
    const refs = e.fields.filter((f: any) => f.name.startsWith("References")).map((f: any) => f.value).join("\n");
    expect(refs.match(/Codex: Chaos Knights – Errata/g)).toHaveLength(1);
  });
});

describe("a short answer", () => {
  it("keeps its citations written out in full, and lists a repeated source once", () => {
    const all = sources();
    const msg = renderAnswer("id", { answer: "Yes [S2]. Also [S3] and [S1].", sourceKeys: ["S1", "S2", "S3"], noteKeys: [], confidence: "high", model: "m" },
      { sources: all, notes: [] }) as any;
    const e = msg.embeds[0];
    expect(e.description).toContain("([Warhammer 40,000 rules update log v1.7, Codex: Chaos Knights – Errata](");
    expect(e.description).not.toMatch(/\[\d+\]/);
    expect(e.fields[0].value.split("\n")).toHaveLength(2);
    expect(e.fields[0].value).not.toContain("**[");
  });
});

describe("a long answer that also cites lore", () => {
  it("keeps lore marked as lore, never as a bare number", () => {
    const lore = [{ key: "L1", title: "Horus Heresy", url: "https://warhammer40k.fandom.com/wiki/Horus_Heresy", text: "" }];
    const msg = renderAnswer("id", { answer: `${ANSWER}\nIt all started with Horus [S2, L1].`, sourceKeys: KEYS, noteKeys: [], loreKeys: ["L1"], confidence: "high", model: "m" },
      { sources: sources(), notes: [], lore } as any) as any;
    const e = msg.embeds[0];
    expect(e.description).toMatch(/\[\d+\]/);
    expect(e.description).toContain("It all started with Horus [2] ([lore: Horus Heresy](https://warhammer40k.fandom.com/wiki/Horus_Heresy)).");
  });
});

describe("an answer citing so many sources that even numbered references can't all fit", () => {
  it("never shows a number whose reference was left out", () => {
    const long = (i: number): Source => ({
      key: `S${i}`, chunkId: `c${i}`, docId: "d", docTitle: `Faction Pack: Army number ${i} with a long name`, docVersion: "v", page: i,
      heading: `Section ${i} with a long heading`, text: "", url: `https://assets.warhammer-community.com/${"x".repeat(120)}-${i}.pdf#page=${i}`,
    });
    const all = Array.from({ length: 40 }, (_, i) => long(i + 1));
    const text = all.map((s) => `Rule text for this source goes here and keeps going for a while [${s.key}].`).join("\n");
    const msg = renderAnswer("id", { answer: text, sourceKeys: all.map((s) => s.key), noteKeys: [], confidence: "high", model: "m" }, { sources: all, notes: [] }) as any;
    const e = msg.embeds[0];
    expect(embedTotal(e)).toBeLessThanOrEqual(6000);
    expect(e.description.length).toBeLessThanOrEqual(4096);
    const refs = e.fields.map((f: any) => f.value).join("\n");
    const used = [...e.description.matchAll(/\[(\d+(?:, \d+)*)\](?!\()/g)].flatMap((m: RegExpMatchArray) => m[1]!.split(", "));
    for (const n of used) expect(refs).toContain(`**[${n}]**`);
  });

  it("clips a very long answer but keeps every reference its numbers point at", () => {
    const all = sources().slice(0, 12);
    const text = all.map((s) => `${"Long rules text. ".repeat(25)}[${s.key}]`).join("\n");
    const msg = renderAnswer("id", { answer: text, sourceKeys: all.map((s) => s.key), noteKeys: [], confidence: "high", model: "m" }, { sources: all, notes: [] }) as any;
    const e = msg.embeds[0];
    expect(e.description.endsWith("…")).toBe(true);
    expect(e.description).toMatch(/\[\d+\]/);
    expect(embedTotal(e)).toBeLessThanOrEqual(6000);
    const refs = e.fields.map((f: any) => f.value).join("\n");
    const used = [...e.description.matchAll(/\[(\d+(?:, \d+)*)\](?!\()/g)].flatMap((m: RegExpMatchArray) => m[1]!.split(", "));
    expect(used.length).toBeGreaterThan(1);
    for (const n of used) expect(refs).toContain(`**[${n}]**`);
  });
});
