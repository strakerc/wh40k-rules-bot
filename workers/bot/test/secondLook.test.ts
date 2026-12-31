// "Does ignoring BS modifiers ignore Stealth?" found Stealth ("has the benefit of cover (13.08)") but not 13.08, and
// the answer sent the member off to check a rule that was indexed all along.
import { describe, expect, it } from "vitest";
import { ONLINE_CORE_RULES_DOC as DOC } from "../../shared/coreRules";
import type { Answer } from "../src/answer";
import { MAX_NAMED_REFS, retrieve, RULES_TOP_K, type Context } from "../src/retrieve";
import { askWithSecondLook, findMissing } from "../src/secondLook";
import { clearCoreVectors } from "../src/coreSearch";
import { chunk, fakeDeps, FakeSearch, MemoryStore } from "./fakes";
import { handle } from "../src/handlers";

const core = (page: number, n: number, heading: string, text = `text of ${heading}`) =>
  chunk(`${DOC}:v:${page}:${n}`, { doc_id: DOC, page, heading, text, title: "Core Rules", doc_version: "v", current_file: "v" });

const cover = core(13, 14, "13.08 Benefit Of Cover", "Worsen the BS characteristic of that attack by 1. " + "x".repeat(500));
const stealth = core(24, 49, "24.33 Stealth", "That unit has the benefit of cover against that attack (13.08).");
const sequencing = core(1, 19, "01.03.02 Rules Sequencing", "x".repeat(500));
const filler = Array.from({ length: RULES_TOP_K }, (_, i) => core(30 + i, 0, `Filler ${i}`, "x".repeat(500)));

function setup(hits = filler) {
  clearCoreVectors();
  const store = new MemoryStore();
  const search = new FakeSearch();
  for (const c of [cover, stealth, sequencing, ...filler]) store.chunks.set(c.id, c);
  search.ruleHits = hits.map((c, i) => ({ id: c.id, score: 0.8 - i * 0.01 }));
  return { store, search };
}
const ids = (ctx: Pick<Context, "sources">) => ctx.sources.map((s) => s.chunkId);

describe("cover questions", () => {
  it("bring 13.08 when they say cover", async () => {
    const { store, search } = setup();
    expect(ids(await retrieve("does ignoring modifiers to hit rolls include ignoring cover?", search, store))).toContain(cover.id);
    expect(ids(await retrieve("can I recover a model?", search, store))).not.toContain(cover.id);
  });

  it("bring 13.08 when they name a short rule that points at it, found by the search or by name", async () => {
    const q = "If my model ignores modifiers to my bs, does that include ignoring stealth?";
    for (const hits of [filler, [stealth, ...filler.slice(1)]]) {
      const { store, search } = setup(hits);
      expect(ids(await retrieve(q, search, store))).toEqual(expect.arrayContaining([stealth.id, cover.id]));
    }
  });

  it("don't follow a long rule's references, nor more than a few of a short one's", async () => {
    const { store, search } = setup();
    store.chunks.set(stealth.id, { ...stealth, text: stealth.text + "x".repeat(500) });
    expect(ids(await retrieve("stealth?", search, store))).not.toContain(cover.id);
    const refs = [1, 2, 3].map((n) => core(40 + n, 0, `4${n}.01 Rule`, "x".repeat(500)));
    refs.push(...[0, 1].map((n) => core(44, n, "44.01 Two Parts", "x".repeat(500))));
    for (const c of refs) store.chunks.set(c.id, c);
    // The first two, not half of 44.01, then the next that fits whole.
    store.chunks.set(stealth.id, { ...stealth, text: "See (41.01), (42.01), (44.01) and (43.01)." });
    const got = ids(await retrieve("stealth?", search, store));
    expect(refs.filter((c) => got.includes(c.id))).toEqual(refs.slice(0, MAX_NAMED_REFS));
  });
});

describe("findMissing", () => {
  const ctx = async (s: ReturnType<typeof setup>) => retrieve("something else", s.search, s.store);

  it("finds a rule by its section number, numbered on from the sources, and nothing already there", async () => {
    const s = setup();
    const c = await ctx(s);
    const found = await findMissing(["13.08 Benefit of Cover", "Core Rules 01.03.02"], c, s);
    expect(found.map((x) => x.chunkId)).toEqual([cover.id, sequencing.id]);
    expect(found.map((x) => x.key)).toEqual([`S${c.sources.length + 1}`, `S${c.sources.length + 2}`]);
    expect(await findMissing(["13.08"], { ...c, sources: [...c.sources, ...found] }, s)).toEqual([]);
  });

  it("finds one without a number by name, and the closest text by meaning", async () => {
    const s = setup();
    const c = await ctx(s);
    const datasheet = chunk("wp::unit::1:v:1:2", { doc_id: "wp::unit::1", title: "Wahapedia: Callidus Assassin", heading: "Abilities", category: "wahapedia" });
    s.store.chunks.set(datasheet.id, datasheet);
    s.search.ruleHits = [{ id: datasheet.id, score: 0.8 }];
    expect((await findMissing(["Rules Sequencing"], c, s)).map((x) => x.chunkId)).toEqual([sequencing.id, datasheet.id]);
    expect((await findMissing(["Callidus Assassin: Reign of Confusion"], c, s)).map((x) => x.chunkId)).toEqual([datasheet.id]);
  });
});

describe("findMissing, when the lookup is awkward", () => {
  const empty: Context = { sources: [], notes: [] };
  const sheet = (n: number, i: number) => chunk(`wp::unit::${n}:v:1:${i}`, { doc_id: `wp::unit::${n}`, title: `Wahapedia: Unit ${n}`, heading: "Abilities", category: "wahapedia", text: "x".repeat(500) });

  it("keeps every rule's chunks, however many rules are missing", async () => {
    const s = setup([]);
    const sheets = [1, 2, 3, 4].flatMap((n) => [0, 1, 2].map((i) => sheet(n, i)));
    for (const c of sheets) s.store.chunks.set(c.id, c);
    let last = "";
    s.search.embed = async (text) => { last = text; return [Number(last.at(-1)), 1]; };
    s.search.queryRules = (async (v: number[]) => sheets.filter((c) => c.doc_id.endsWith(String(v[0]))).map((c) => ({ id: c.id, score: 0.8 }))) as never;
    expect(ids({ sources: await findMissing(["Unit 1", "Unit 2", "Unit 3", "Unit 4"], empty, s) })).toEqual(sheets.slice(0, 9).map((c) => c.id));
  });

  it("gives the rest of a section the sources hold the start of, and searches by name when the number is wrong", async () => {
    const s = setup([]);
    const parts = [0, 1, 2, 3, 4, 5, 6].map((n) => core(50, n, "50.01 Long Rule", "x".repeat(500)));
    const other = core(51, 0, "51.01 Another Rule", "x".repeat(500));
    for (const c of [...parts, other]) s.store.chunks.set(c.id, c);
    const have = { ...empty, sources: (await findMissing(["50.01"], empty, s)) };
    expect(ids(have)).toEqual(parts.slice(0, 6).map((c) => c.id));
    expect(ids({ sources: await findMissing(["50.01 Long Rule"], have, s) })).toEqual([parts[6]!.id]);
    expect(ids({ sources: await findMissing(["51.01 Benefit of Cover"], empty, s) })).toEqual([other.id, cover.id]);
  });

  it("keeps what it found by number and name when the search is down", async () => {
    const s = setup([]);
    s.search.embed = async () => { throw new Error("AI down"); };
    expect(ids({ sources: await findMissing(["Some Datasheet", "13.08", "Rules Sequencing"], empty, s) })).toEqual([cover.id, sequencing.id]);
  });

  it("searches for nothing when the rule is only a number, or is there already", async () => {
    const s = setup(filler);
    for (const rule of ["Core Rules (13.08)", "(13.08)", "see section 13.08"]) expect(ids({ sources: await findMissing([rule], empty, s) })).toEqual([cover.id]);
    const have = { ...empty, sources: await findMissing(["13.08"], empty, s) };
    expect(await findMissing(["13.08 Benefit of Cover"], have, s)).toEqual([]);
    expect(s.search.embedded).toEqual([]);
  });

  it("brings the section 25 table a looked-up section 25 rule points at", async () => {
    const s = setup([]);
    const table = core(25, 3, "25.03 Select Battle Size", "x".repeat(500));
    const fill = core(25, 4, "25.04 Fill Your Army Roster", "Never exceed the Select Battle Size table (25.03). " + "x".repeat(500));
    for (const c of [table, fill]) s.store.chunks.set(c.id, c);
    expect(ids({ sources: await findMissing(["25.04"], empty, s) })).toEqual([fill.id, table.id]);
  });

  it("looks up the whole of a chunk the sources only hold a line of", async () => {
    const s = setup([]);
    const [source] = await findMissing(["13.08"], empty, s);
    expect(ids({ sources: await findMissing(["13.08"], { ...empty, sources: [{ ...source!, excerpt: true }] }, s) })).toEqual([cover.id]);
  });

  it("doesn't let updates the sources have already take the places of the rule's others", async () => {
    const s = setup([]);
    const faqs = [15, 16, 17].map((n) => core(13, n, "13.08 Benefit Of Cover: FAQs", "Q: Benefit of cover? " + "x".repeat(500)));
    for (const c of faqs) s.store.chunks.set(c.id, c);
    const first = await findMissing(["13.08"], empty, s);
    expect(ids({ sources: first })).toEqual([cover.id, faqs[0]!.id, faqs[1]!.id]);
    expect(ids({ sources: await findMissing(["13.08"], { ...empty, sources: first.slice(1) }, s) })).toEqual([cover.id, faqs[2]!.id]);
  });
});

describe("retrieve with a named rule whose reference can't be read", () => {
  it("keeps the named rule", async () => {
    const { store, search } = setup();
    const get = store.getChunks.bind(store);
    store.getChunks = async (list) => { if (list.includes(cover.id)) throw new Error("D1 hiccup"); return get(list); };
    expect(ids(await retrieve("does it ignore stealth?", search, store))).toContain(stealth.id);
  });
});

describe("askWithSecondLook", () => {
  const says = (answer: string, missing?: string[]): Answer => ({ answer, sourceKeys: [], noteKeys: [], confidence: "medium", model: "m", missing });
  const run = async (replies: (Answer | Error)[], hasTime = true) => {
    const s = setup();
    const asked: Context[] = [];
    const ctx = await retrieve("something else", s.search, s.store);
    const out = await askWithSecondLook(async (c) => {
      asked.push(c);
      const r = replies[asked.length - 1]!;
      if (r instanceof Error) throw r;
      return r;
    }, ctx, { ...s, hasTime: () => hasTime });
    return { out, asked, ctx };
  };

  it("asks once more with the missing rule, and never a third time", async () => {
    const { out, asked } = await run([says("Check 13.08.", ["13.08"]), says("It worsens BS.", ["19.01"])]);
    expect(asked).toHaveLength(2);
    expect(ids(asked[0]!)).not.toContain(cover.id);
    expect(ids(asked[1]!)).toContain(cover.id);
    expect(out.answer.answer).toBe("It worsens BS.");
    expect(out.ctx).toBe(asked[1]);
  });

  it("keeps the first answer when nothing is missing, there is no time, or the second look fails", async () => {
    expect((await run([says("Yes.", [])])).asked).toHaveLength(1);
    expect((await run([says("Yes.", ["13.08"])], false)).asked).toHaveLength(1);
    const failed = await run([says("Check 13.08.", ["13.08"]), new Error("overloaded")]);
    expect(failed.out).toEqual({ answer: says("Check 13.08.", ["13.08"]), ctx: failed.ctx });
  });

  it("gives the first answer when the second takes too long", async () => {
    const s = setup();
    const ctx = await retrieve("something else", s.search, s.store);
    let n = 0;
    const out = await askWithSecondLook(() => (n++ ? new Promise(() => {}) : Promise.resolve(says("Check 13.08.", ["13.08"]))), ctx, { ...s, hasTime: () => true, limitMs: 5 });
    expect(n).toBe(2);
    expect(out.answer.answer).toBe("Check 13.08.");
  });

  it("still fails when the first ask does", async () => {
    await expect(run([new Error("boom")])).rejects.toThrow("boom");
  });
});

describe("/rules", () => {
  it("posts and saves the second answer with the looked-up rule cited", async () => {
    const f = fakeDeps();
    for (const c of [cover, ...filler]) f.store.chunks.set(c.id, c);
    f.search.ruleHits = filler.map((c, i) => ({ id: c.id, score: 0.8 - i * 0.01 }));
    let n = 0;
    f.deps.ask = async (_q, ctx) => {
      const key = ctx.sources.find((s) => s.chunkId === cover.id)?.key;
      n++;
      return key
        ? { answer: `It worsens BS [${key}].`, sourceKeys: [key], noteKeys: [], confidence: "high", model: "m" }
        : { answer: "Check 13.08.", sourceKeys: [], noteKeys: [], confidence: "medium", model: "m", missing: ["13.08"] };
    };
    await handle({
      id: "int1", type: 2, application_id: "app1", token: "tok", guild_id: "g1", channel_id: "c1", member: { user: { id: "u1", username: "u" }, roles: [] },
      data: { name: "rules", options: [{ name: "question", type: 3, value: "does it ignore the penalty?" }] },
    } as never, f.deps);
    await f.settle();
    expect(n).toBe(2);
    expect(f.store.answers.get("int1")!.answer).toMatch(/^It worsens BS/);
    expect(f.store.answers.get("int1")!.sources).toContain(cover.id);
    expect(JSON.stringify(f.edits.at(-1))).toContain("13.08");
  });
});
