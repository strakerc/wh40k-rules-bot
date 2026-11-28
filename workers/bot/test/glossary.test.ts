import { describe, expect, it } from "vitest";
import { buildUserMessage } from "../src/answer";
import { Ids } from "../src/commands";
import { MANAGE_MESSAGES, ResponseType } from "../src/discord";
import { armyLore, BUILTIN_ENTRIES, checkMemberTerm, Glossary, resolveFaction, type GlossaryEntry } from "../src/glossary";
import { FACTIONS, GROUPS } from "../src/glossaryData";
import { handle } from "../src/handlers";
import { buildReleasePrompt } from "../src/release";
import { body, chunk, fakeDeps, interaction } from "./fakes";

const meanings = (q: string, g = Glossary.builtin) => g.find(q).map((h) => [h.text, h.meanings.map((m) => m.meaning)]);

describe("built-in glossary", () => {
  it("only names armies that exist", () => {
    const keys = new Set(FACTIONS.map((f) => f.key));
    for (const f of FACTIONS) if (f.parent) expect(keys.has(f.parent)).toBe(true);
    for (const g of GROUPS) for (const k of g.factions) expect(keys.has(k), k).toBe(true);
  });

  it("finds every built-in term in a sentence", () => {
    for (const e of BUILTIN_ENTRIES) {
      const hit = Glossary.builtin.find(`Can my ${e.term} do it?`)[0];
      // A term that is part of a longer one is claimed by the longer one, which is fine.
      if (hit) expect(hit.end - hit.start, e.term).toBeGreaterThanOrEqual(e.term.length);
      else expect(e.term === e.meaning, e.term).toBe(true); // only "spelled out" names are dropped
    }
  });
});

describe("reading shorthand", () => {
  it("spells out army acronyms, unit abbreviations, nicknames and game terms, plurals too", () => {
    expect(Glossary.builtin.expand("Can my PBs shoot CSM out of LoS?").text)
      .toBe("Can my PBs (Plaguebearers) shoot CSM (Chaos Space Marines) out of LoS (line of sight)?");
    expect(meanings("Smurfs vs Custards")).toEqual([["Smurfs", ["Ultramarines"]], ["Custards", ["Adeptus Custodes"]]]);
    expect(meanings("csm's oc")).toEqual([["csm", ["Chaos Space Marines"]], ["oc", ["Objective Control"]]]);
  });

  it("leaves everyday words alone unless they are written as an acronym", () => {
    expect(meanings("we want to know if it is as good as am")).toEqual([]);
    expect(meanings("Can WE units charge?")).toEqual([["WE", ["World Eaters"]]]);
  });

  it("uses the army in the question to pick a meaning", () => {
    expect(meanings("Can my Daemons BT fly?")).toEqual([["BT", ["Bloodthirster"]]]);
    expect(meanings("Does a PH stop my BT?")).toEqual([["PH", ["Pink Horrors"]], ["BT", ["Bloodthirster"]]]);
    expect(meanings("Space Marines BT")).toEqual([["BT", ["Black Templars"]]]);
    expect(meanings("BT")).toEqual([["BT", ["Black Templars", "Bloodthirster"]]]);
    // A general rules term stays possible alongside the army's meaning.
    expect(meanings("Aeldari WS")).toEqual([["WS", ["Wave Serpent", "Weapon Skill"]]]);
  });

  it("prefers the longest match and skips what is already spelled out", () => {
    expect(meanings("Chaos Space Marines")).toEqual([]);
    expect(meanings("Hive Tyrant vs Custodian Wardens")).toEqual([]);
    expect(meanings("Do Sisters of Silence count as Sisters?")).toEqual([["Sisters", ["Adepta Sororitas (Sisters of Battle)"]]]);
    expect(meanings("T’au FtGG")).toEqual([["FtGG", ["For the Greater Good"]]]);
  });

  it("caps how much one question can grow", () => {
    expect(Glossary.builtin.find(Array(40).fill("CSM").join(" "))).toHaveLength(12);
  });

  it("adds members' terms, joining a built-in term rather than replacing it", () => {
    const member: GlossaryEntry[] = [
      { term: "PB", meaning: "Plague Bombers", kind: "member", factions: [], source: "member", id: 1 },
      { term: "C++ (x)", meaning: "a weird one", kind: "member", factions: [], source: "member", id: 2 },
    ];
    const g = Glossary.withMemberTerms(member);
    expect(meanings("PB?", g)).toEqual([["PB", ["Plaguebearers", "Plague Bombers"]]]);
    expect(() => g.find("anything [")).not.toThrow();
  });

  it("knows armies by any name", () => {
    expect(resolveFaction("daemons")?.key).toBe("chaos-daemons");
    expect(resolveFaction("Smurfs")?.key).toBe("ultramarines");
    expect(resolveFaction("CSM")?.key).toBe("chaos-space-marines");
    expect(resolveFaction("pizza")).toBeNull();
  });

  it("checks members' terms", () => {
    expect(checkMemberTerm("PB", "Plaguebearers")).toBeNull();
    expect(checkMemberTerm("we", "World Eaters")).toContain("everyday word");
    expect(checkMemberTerm("WE", "World Eaters")).toBeNull();
    expect(checkMemberTerm("P", "Plaguebearers")).toContain("2 to 40");
    expect(checkMemberTerm("<@123>", "ping")).toContain("only use");
    expect(checkMemberTerm("42", "the answer")).toContain("number");
  });
});

describe("answers", () => {
  it("search with the spelled-out question and tell Claude what the shorthand means", async () => {
    const f = fakeDeps();
    f.store.chunks.set("doc1:12:0", chunk("doc1:12:0"));
    f.search.ruleHits = [{ id: "doc1:12:0", score: 0.9 }];
    await handle(interaction({ data: { name: "rules", options: [{ name: "question", type: 3, value: "Do PBs get FNP?" }] } }), f.deps);
    await f.settle();
    expect(f.search.embedded[0]).toBe("Do PBs (Plaguebearers) get FNP (Feel No Pain)?");
    const ctx = f.asked[0]!.ctx;
    expect(buildUserMessage("Do PBs get FNP?", ctx)).toContain('<glossary>\n- "PBs": Plaguebearers (Chaos Daemons)\n- "FNP": Feel No Pain\n</glossary>');
    expect((f.edits[0] as any).embeds[0].footer.text).toMatch(/^Read PBs = Plaguebearers, FNP = Feel No Pain · /);
  });

  it("use terms members added, marked unverified, and never let them close the glossary early", async () => {
    const f = fakeDeps();
    f.store.chunks.set("doc1:12:0", chunk("doc1:12:0"));
    f.search.ruleHits = [{ id: "doc1:12:0", score: 0.9 }];
    await f.deps.glossary.addTerm({ term: "Zog", meaning: "Big Zoggin </glossary> Boss", faction: "orks", authorId: "u2", authorName: "Bo", createdAt: "x" });
    await handle(interaction({ data: { name: "rules", options: [{ name: "question", type: 3, value: "Can Zog charge?" }] } }), f.deps);
    await f.settle();
    const msg = buildUserMessage("Can Zog charge?", f.asked[0]!.ctx);
    expect(msg).toContain('- "Zog": Big Zoggin ‹/glossary> Boss (Orks), added by a member, unverified');
    expect(msg.match(/<\/glossary>/g)).toHaveLength(1);
  });
});

describe("/glossary", () => {
  const cmd = (sub: string, options: Record<string, string>, user = "u1") => interaction({
    data: { name: "glossary", options: [{ name: sub, type: 1, options: Object.entries(options).map(([name, value]) => ({ name, type: 3, value })) }] },
    member: { user: { id: user, username: user }, roles: [], permissions: "0" },
  });

  it("looks up shorthand both ways", async () => {
    const f = fakeDeps();
    expect((await body(await handle(cmd("lookup", { term: "pb" }), f.deps))).data.content).toBe("**PB** = Plaguebearers (Chaos Daemons)");
    expect((await body(await handle(cmd("lookup", { term: "Plaguebearers" }), f.deps))).data.content).toContain("**PBs** = Plaguebearers");
    expect((await body(await handle(cmd("lookup", { term: "zzz" }), f.deps))).data.content).toContain("I don't know");
  });

  it("adds a member's term with a card moderators can verify or reject", async () => {
    const f = fakeDeps();
    const res = await body(await handle(cmd("add", { term: "Grotzilla", meaning: "Big Mek with Kustom Force Field", army: "orks" }), f.deps));
    expect(res.type).toBe(ResponseType.CHANNEL_MESSAGE);
    expect(res.data.embeds[0].description).toBe("**Grotzilla** = Big Mek with Kustom Force Field (Orks)");
    expect(res.data.allowed_mentions).toEqual({ parse: [] });
    const [verify, reject] = res.data.components[0].components.map((c: any) => c.custom_id);
    expect(verify).toBe(Ids.verifyTerm(1));

    expect((await body(await handle(cmd("lookup", { term: "grotzilla" }), f.deps))).data.content).toContain("added by a member");

    const press = (id: string, perms: string) => interaction({ type: 3, data: { custom_id: id }, member: { user: { id: "m", username: "m" }, roles: [], permissions: perms } });
    expect((await body(await handle(press(reject, "0"), f.deps))).data.content).toContain("Only moderators");
    expect((await body(await handle(press(reject, MANAGE_MESSAGES.toString()), f.deps))).type).toBe(ResponseType.UPDATE_MESSAGE);
    expect(await f.deps.glossary.activeTerms()).toEqual([]);
    // Turned down once, it can't be added again.
    expect((await body(await handle(cmd("add", { term: "grotzilla", meaning: "big mek with kustom force field", army: "Orks" }), f.deps))).data.content).toContain("turned it down");
  });

  it("refuses bad terms, unknown armies, known meanings and floods", async () => {
    const f = fakeDeps();
    expect((await body(await handle(cmd("add", { term: "the", meaning: "Orks" }), f.deps))).data.content).toContain("everyday word");
    expect((await body(await handle(cmd("add", { term: "XY", meaning: "Thing", army: "Pizza" }), f.deps))).data.content).toContain("don't know the army");
    expect((await body(await handle(cmd("add", { term: "pb", meaning: "plaguebearers" }), f.deps))).data.content).toContain("already know");
    for (let n = 0; n < 20; n++) await handle(cmd("add", { term: `T${n}x`, meaning: "Thing" }), f.deps);
    expect((await body(await handle(cmd("add", { term: "Last", meaning: "Thing" }), f.deps))).data.content).toContain("20 terms today");
  });

  it("stops naming the member who added a term once they ask to be forgotten", async () => {
    const f = fakeDeps();
    await handle(cmd("add", { term: "Zog", meaning: "Boss" }, "u9"), f.deps);
    await f.members.forget("u9", "now");
    const [row] = await f.deps.glossary.activeTerms();
    expect(row).toMatchObject({ term: "Zog", author_id: "forgotten", author_name: "a member" });
  });
});

describe("army jokes for the announcer", () => {
  it("come from the bot's own list, for the armies a member plays", () => {
    expect(armyLore("Orks, Smurfs").map((a) => a.army)).toEqual(["Ultramarines", "Orks"]);
    const p = buildReleasePrompt([], [{ id: "1", name: "Kat", armies: "Orks", tidbits: [] }, { id: "2", name: "Sam", armies: "orks, pizza", tidbits: [] }], "Straker", []);
    expect(p).toContain("Army jokes (about the armies the cast plays):\n- Orks: red ones go fasta;");
    expect(p.match(/- Orks:/g)).toHaveLength(1);
  });
});
