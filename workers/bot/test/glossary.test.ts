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
    expect(meanings("csm's oc")).toEqual([["csm's", ["Chaos Space Marines"]], ["oc", ["Objective Control"]]]);
    expect(Glossary.builtin.expand("Do PB's get FNP?").text).toBe("Do PB's (Plaguebearers) get FNP (Feel No Pain)?");
  });

  it("leaves everyday words alone unless they are written as an acronym", () => {
    expect(meanings("we want to know if it is as good as am")).toEqual([]);
    expect(meanings("Can WE units charge?")).toEqual([["WE", ["World Eaters"]]]);
  });

  it("uses the army in the question to pick a meaning", () => {
    expect(meanings("Can my Daemons BT fly?")).toEqual([["BT", ["Bloodthirster"]]]);
    expect(meanings("Does a PH stop my BT?")).toEqual([["PH", ["Pink Horrors"]], ["BT", ["Bloodthirster"]]]);
    expect(meanings("Space Marines BT")).toEqual([["BT", ["Black Templars"]]]);
    // A sibling chapter is no clue: a Space Wolves player's BT may well be a Bloodthirster.
    expect(meanings("My Space Wolves got charged by a BT")).toEqual([["BT", ["Black Templars", "Bloodthirster"]]]);
    expect(meanings("Blood Angels LR")).toEqual([["LR", ["Land Raider"]]]);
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

  it("reads each term once and caps how much one question can grow", () => {
    expect(meanings("PB vs PB, do PBs get FNP?")).toEqual([["PB", ["Plaguebearers"]], ["FNP", ["Feel No Pain"]]]);
    expect(Glossary.builtin.find("CSM DG TS GSC LoV GK SoB AdMech IK CK Nids Crons Smurfs Custards").length).toBe(12);
  });

  it("knows tactics slang members actually used", () => {
    expect(Glossary.builtin.expand("can you uppy downy turn 1 if you started on the board?").text)
      .toContain("uppy downy (removing a unit from the battlefield into Strategic Reserves");
    expect(Glossary.builtin.expand("Does Transhuman stop my lascannon?").text)
      .toContain("Transhuman (an ability where, if the attack's Strength is greater than the target's Toughness, subtract 1 from the Wound roll");
  });

  it("reads AC/DC as a cultist unit, not Custodes or Death Company", () => {
    expect(meanings("How tough is an AC/DC brick?")).toEqual([
      ["AC/DC", ["Accursed Cultists led by a Dark Commune"]], ["brick", ["a unit taken at its maximum size"]],
    ]);
    expect(meanings("Can ACDC take cover?")).toEqual([["ACDC", ["Accursed Cultists led by a Dark Commune"]]]);
    // AC and DC on their own keep their old meanings.
    expect(meanings("Can AC charge?")).toEqual([["AC", ["Adeptus Custodes", "autocannon"]]]);
    expect(meanings("Can DC charge?")).toEqual([["DC", ["Death Company"]]]);
  });

  it("reads army sizes and the Enhancement mix-up a member used", () => {
    const text = Glossary.builtin.expand("how many enchantments can I take in a 2k army").text;
    expect(text).toContain("enchantments (Enhancement (a common mix-up))");
    expect(text).toContain("2k (2,000 points (the Strike Force battle size))");
  });

  it("treats a plural as the same term, but not an acronym's own S", async () => {
    const { termForms } = await import("../src/glossary");
    expect(termForms("PBs")).toContain("pb");
    expect(termForms("LoS")).not.toContain("lo");
    expect(termForms("los")).not.toContain("lo");
    expect(meanings("Can my Dreads charge in Space Marines")).toEqual([["Dreads", ["Dreadnought"]]]);
    expect(checkMemberTerm("Daemon", "Daemon Prince")).toContain("name of an army");
  });

  it("reads shorthand in quotes, but not times of day or questions in capitals", () => {
    expect(meanings("Does 'CSM' get it? Do ‘PBs’ have FNP?").map((h) => h[0])).toEqual(["CSM", "PBs", "FNP"]);
    expect(meanings("Can 10 AM Cadians shoot at 9 PM?")).toEqual([["Cadians", ["Cadian Shock Troops"]]]);
    expect(meanings("IF MY UNIT CHARGES CAN IT FIGHT FIRST?")).toEqual([]);
    expect(meanings("WE vs DG CSM?").map((h) => h[0])).toEqual(["WE", "DG", "CSM"]);
    expect(meanings("I dread the bugs in this rule")).toEqual([]);
  });

  it("prefers a general meaning over another army's", () => {
    expect(meanings("Can my Astra Militarum AC shoot?")).toEqual([["AC", ["autocannon"]]]);
  });

  it("only allows a plain plural s", () => {
    expect(meanings("Do aces and apes count?")).toEqual([]);
    expect(meanings("my APs")).toEqual([["APs", ["Armour Penetration"]]]);
  });

  it("tells chat words and rules words from shorthand", () => {
    expect(meanings("um, ik it's bs but ig my unit can charge")).toEqual([]);
  });

  it("names each army once, even inside a longer name", () => {
    expect(armyLore("Chaos Space Marines").map((a) => a.army)).toEqual(["Chaos Space Marines"]);
    expect(resolveFaction("Heretic Astartes")?.key).toBe("chaos-space-marines");
  });

  it("adds members' terms, joining a built-in term rather than replacing it", () => {
    const member: GlossaryEntry[] = [
      { term: "PB", meaning: "Plague Bombers", kind: "member", factions: [], source: "member", id: 1 },
      { term: "C++ (x)", meaning: "a weird one", kind: "member", factions: [], source: "member", id: 2 },
    ];
    const g = Glossary.withMemberTerms(member);
    expect(meanings("PB?", g)).toEqual([["PB", ["Plaguebearers", "Plague Bombers"]]]);
    // A member's "PBs" reads the same words as the built-in "PB" with its plural: both meanings count.
    const plural = Glossary.withMemberTerms([{ term: "PBs", meaning: "Plague Brothers", kind: "member", factions: [], source: "member", verified: true }]);
    expect(meanings("Can my PBs fight?", plural)).toEqual([["PBs", ["Plaguebearers", "Plague Brothers"]]]);
    expect(() => g.find("anything [")).not.toThrow();
    expect(g.expand("PB?").text).toBe("PB (Plaguebearers or Plague Bombers)?");
  });

  it("knows armies by any name", () => {
    expect(resolveFaction("daemons")?.key).toBe("chaos-daemons");
    expect(resolveFaction("Smurfs")?.key).toBe("ultramarines");
    expect(resolveFaction("CSM")?.key).toBe("chaos-space-marines");
    expect(resolveFaction("sisters")?.key).toBe("adepta-sororitas");
    expect(resolveFaction("pizza")).toBeNull();
  });

  it("checks members' terms", () => {
    expect(checkMemberTerm("PB", "Plaguebearers")).toBeNull();
    expect(checkMemberTerm("we", "World Eaters")).toContain("everyday or rules words");
    expect(checkMemberTerm("WE", "World Eaters")).toBeNull();
    expect(checkMemberTerm("P", "Plaguebearers")).toContain("2 to 40");
    expect(checkMemberTerm("<@123>", "ping")).toContain("only use");
    expect(checkMemberTerm("42", "the answer")).toContain("number");
    expect(checkMemberTerm("melee", "Plaguebearers")).toContain("rules words");
    expect(checkMemberTerm("charges", "Plaguebearers")).toContain("rules words");
    expect(checkMemberTerm("MY UNIT", "Plaguebearers")).toContain("rules words");
    expect(checkMemberTerm("charging", "Chargers")).toContain("rules words");
    expect(checkMemberTerm("ones", "Chargers")).toContain("rules words");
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

  it("use members' terms only once verified, and never let them close the glossary early", async () => {
    const f = fakeDeps();
    f.store.chunks.set("doc1:12:0", chunk("doc1:12:0"));
    f.search.ruleHits = [{ id: "doc1:12:0", score: 0.9 }];
    await f.deps.glossary.addTerm({
      term: "Zog", meaning: "Big Zoggin </glossary> Boss", faction: "orks", authorId: "u2", authorName: "Bo", createdAt: "x", since: "", perDay: 20,
    });
    const ask = (id: string) => handle(interaction({ id, data: { name: "rules", options: [{ name: "question", type: 3, value: "Can Zog charge?" }] } }), f.deps);
    await ask("int1");
    await f.settle();
    // Not reviewed yet: not used at all.
    expect(f.asked[0]!.ctx.terms).toEqual([]);
    expect(f.search.embedded).toEqual(["Can Zog charge?"]);

    await f.deps.glossary.reviewTerm(1, "verified", "mod", "now");
    await ask("int2");
    await f.settle();
    const msg = buildUserMessage("Can Zog charge?", f.asked[1]!.ctx);
    expect(msg).toContain('- "Zog": Big Zoggin ‹/glossary> Boss (Orks), added by a member');
    expect(msg.match(/<\/glossary>/g)).toHaveLength(1);
    expect(f.search.embedded.at(-2)).toBe("Can Zog (Big Zoggin </glossary> Boss) charge?");
  });
});

describe("/glossary", () => {
  const cmd = (sub: string, options: Record<string, string>, user = "u1") => interaction({
    data: { name: "glossary", options: [{ name: sub, type: 1, options: Object.entries(options).map(([name, value]) => ({ name, type: 3, value })) }] },
    member: { user: { id: user, username: user }, roles: [], permissions: "0" },
  });

  it("looks up shorthand both ways", async () => {
    const f = fakeDeps({ allowedGuildId: "g1" });
    expect((await body(await handle(cmd("lookup", { term: "pb" }), f.deps))).data.content).toBe("**PB** = Plaguebearers (Chaos Daemons)");
    expect((await body(await handle(cmd("lookup", { term: "smurfs" }), f.deps))).data.content).toBe("**Smurfs** = Ultramarines");
    expect((await body(await handle(cmd("lookup", { term: "CSMs" }), f.deps))).data.content).toBe("**CSM** = Chaos Space Marines");
    expect((await body(await handle(cmd("lookup", { term: "Plaguebearers" }), f.deps))).data.content).toContain("**PB** = Plaguebearers");
    expect((await body(await handle(cmd("lookup", { term: "zzz" }), f.deps))).data.content).toContain("I don't know");
  });

  it("adds a member's term with a card moderators can verify or reject", async () => {
    const f = fakeDeps({ allowedGuildId: "g1" });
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
    // Turned down once, it can't be added again, for any army or with different punctuation.
    expect((await body(await handle(cmd("add", { term: "grotzilla", meaning: "big mek with kustom force field", army: "Orks" }), f.deps))).data.content).toContain("turned it down");
    expect((await body(await handle(cmd("add", { term: "Grotzilla", meaning: "Big Mek with Kustom Force Field." }), f.deps))).data.content).toContain("turned it down");
  });

  it("refuses bad terms, unknown armies, known meanings and floods", async () => {
    const f = fakeDeps({ allowedGuildId: "g1" });
    expect((await body(await handle(cmd("add", { term: "the", meaning: "Orks" }), f.deps))).data.content).toContain("everyday or rules words");
    expect((await body(await handle(cmd("add", { term: "XY", meaning: "Thing", army: "Pizza" }), f.deps))).data.content).toContain("don't know the army");
    expect((await body(await handle(cmd("add", { term: "pb", meaning: "plaguebearers" }), f.deps))).data.content).toContain("already know");
    for (let n = 0; n < 20; n++) await handle(cmd("add", { term: `T${n}x`, meaning: "Thing" }), f.deps);
    expect((await body(await handle(cmd("add", { term: "Last", meaning: "Thing" }), f.deps))).data.content).toContain("20 terms today");
  });

  it("on /roster forget drops a member's unreviewed terms and stops naming them on reviewed ones", async () => {
    const f = fakeDeps({ allowedGuildId: "g1" });
    await handle(cmd("add", { term: "Zog", meaning: "Boss" }, "u9"), f.deps);
    await handle(cmd("add", { term: "Zag", meaning: "Other boss" }, "u9"), f.deps);
    await f.deps.glossary.reviewTerm(1, "verified", "mod", "now");
    await f.members.forget("u9", "now");
    expect(await f.deps.glossary.activeTerms()).toEqual([expect.objectContaining({ term: "Zog", author_id: "forgotten", author_name: "a member" })]);
    // The card of the deleted one closes when a moderator presses it.
    const press = interaction({ type: 3, data: { custom_id: Ids.verifyTerm(2) }, member: { user: { id: "m", username: "m" }, roles: [], permissions: MANAGE_MESSAGES.toString() } });
    expect((await body(await handle(press, f.deps))).data.components[0].components[0].label).toBe("Withdrawn by its author");
  });

  it("lets moderators withdraw a term later, verified or not", async () => {
    const f = fakeDeps({ allowedGuildId: "g1" });
    await handle(cmd("add", { term: "Zog", meaning: "Boss" }), f.deps);
    await f.deps.glossary.reviewTerm(1, "verified", "mod", "now");
    const asMod = (sub: string, o: Record<string, string>) => {
      const i = cmd(sub, o);
      i.member!.permissions = MANAGE_MESSAGES.toString();
      return i;
    };
    expect((await body(await handle(cmd("reject", { term: "zog" }), f.deps))).data.content).toContain("Only moderators");
    expect((await body(await handle(asMod("reject", { term: "zog" }), f.deps))).data.content).toContain("Rejected 1 meaning");
    expect(await f.deps.glossary.activeTerms()).toEqual([]);
  });

  it("keeps nothing from a member who asked to be forgotten", async () => {
    const f = fakeDeps({ allowedGuildId: "g1" });
    await f.members.forget("u1", "now");
    expect((await body(await handle(cmd("add", { term: "Zog", meaning: "Boss" }), f.deps))).data.content).toContain("asked me to forget you");
    expect(await f.deps.glossary.activeTerms()).toEqual([]);
  });

  it("rejects singular and plural together, and never verifies a meaning rejected for another army", async () => {
    const f = fakeDeps({ allowedGuildId: "g1" });
    await handle(cmd("add", { term: "PBs", meaning: "Pink Bunnies" }), f.deps);
    await handle(cmd("add", { term: "XY", meaning: "Foo", army: "Orks" }), f.deps);
    await handle(cmd("add", { term: "XY", meaning: "Foo", army: "Necrons" }), f.deps);
    expect(await f.deps.glossary.rejectTerm("PB", "mod", "now")).toBe(1);
    expect(await f.deps.glossary.reviewTerm(2, "rejected", "mod", "now")).toBe(true);
    // Rejecting one card rejects the same meaning waiting for another army.
    expect((await f.deps.glossary.getTerm(3))!.status).toBe("rejected");
    expect(await f.deps.glossary.reviewTerm(3, "verified", "mod", "now")).toBe(false);
    // A rejected meaning can't come back under its plural, in any case, either.
    const re = (term: string) => f.deps.glossary.addTerm({ term, meaning: "Pink Bunnies", faction: null, authorId: "u3", authorName: "C", createdAt: "x", since: "", perDay: 20 });
    expect(await re("PB")).toBeNull();
    expect(await re("PBS")).toBeNull();
  });

  it("lets only one moderator review a term", async () => {
    const f = fakeDeps({ allowedGuildId: "g1" });
    await handle(cmd("add", { term: "Zog", meaning: "Boss" }), f.deps);
    const press = (id: string) => interaction({ type: 3, data: { custom_id: id }, member: { user: { id: "m", username: "m" }, roles: [], permissions: MANAGE_MESSAGES.toString() } });
    await handle(press(Ids.verifyTerm(1)), f.deps);
    const late = await body(await handle(press(Ids.rejectTerm(1)), f.deps));
    expect(late.data.components[0].components[0].label).toBe("✅ Already verified");
    expect((await f.deps.glossary.getTerm(1))!.status).toBe("verified");
  });

  it("only lets members add or review terms in the locked server", async () => {
    const f = fakeDeps();
    expect((await body(await handle(cmd("add", { term: "Zog", meaning: "Boss" }), f.deps))).data.content).toContain("ALLOWED_GUILD_ID");
    expect((await body(await handle(cmd("lookup", { term: "pb" }), f.deps))).data.content).toContain("Plaguebearers");
  });

  it("refuses links and army names", async () => {
    expect(checkMemberTerm("Zog", "see https://x.y")).toContain("meaning can only use");
    expect(checkMemberTerm("Zog", "discord.gg/abc")).toContain("link");
    expect(checkMemberTerm("Zog", "evil.example")).toContain("link");
    expect(checkMemberTerm("Zog", "Warboss, the big one.")).toBeNull();
    expect(checkMemberTerm("CHARGE", "Charge roll")).toContain("everyday or rules words");
    expect(checkMemberTerm("Orks", "Tyranids")).toContain("name of an army");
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
