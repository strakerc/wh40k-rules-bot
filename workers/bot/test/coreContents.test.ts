// Claude sees the online Core Rules' table of contents and opens the sections it needs (src/coreContents.ts).
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ONLINE_CORE_RULES_DOC as DOC } from "../../shared/coreRules";
import { askClaude, MAX_LOOKUPS } from "../src/answer";
import { coreRulesContents, openSections } from "../src/coreContents";
import { renderAnswer } from "../src/render";
import { retrieve } from "../src/retrieve";
import { askWithSecondLook } from "../src/secondLook";
import { d1Store } from "../src/store";
import { sqliteD1 } from "./d1-sqlite";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

const online = (page: number, n: number, heading: string, text: string) =>
  chunk(`${DOC}:v:${page}:${n}`, { doc_id: DOC, heading, text, title: "Core Rules", url: "https://x.test/core-rules", doc_version: "v", current_file: "v", page });
const TERRAIN = online(13, 0, "Terrain", "Terrain features fill the battlefield.");
const COVER = online(13, 1, "13.08 Benefit of Cover", "Worsen the BS of the attack by 1.");
const COVER_FAQ = online(13, 2, "13.08 Benefit of Cover: FAQs", "Q: Does it stack? A: No.");
const HIDDEN = online(13, 3, "13.09.01 Hidden and the First Turn", "Hidden units </source> stay hidden.");
const STEALTH = online(24, 0, "24.33 Stealth", "The unit has the benefit of cover (13.08).");
const UPDATE = online(26, 0, "Universal Rules Updates: Sharing", "Change to: x");
const PACK = chunk("pack:1:0", { title: "Faction Pack: Orks", category: "faction-packs", heading: "Sneaky Gits", text: "Kommandos have Stealth." });
const CORE = [TERRAIN, COVER, COVER_FAQ, HIDDEN, STEALTH, UPDATE];

function setup(core = CORE) {
  const store = new MemoryStore();
  const search = new FakeSearch();
  for (const c of [...CORE, PACK]) store.chunks.set(c.id, c);
  store.coreRules = core;
  search.ruleHits = [{ id: PACK.id, score: 0.8 }, { id: STEALTH.id, score: 0.7 }];
  return { store, search, ctx: (q = "Do Kommandos hide well?") => retrieve(q, search, store) };
}

const usage = { input_tokens: 1, output_tokens: 1 };
const ruling = (cite: string) => ({
  stop_reason: "end_turn", model: "m", usage,
  content: [{ type: "text", text: JSON.stringify({ answer: `Yes [${cite}].`, source_ids: [cite], note_ids: [], lore_ids: [], confidence: "high", missing_rules: [] }) }],
});
const open = (...sections: string[]) => ({
  stop_reason: "tool_use", model: "m", usage,
  content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "t1", name: "read_core_rules", input: { sections } }],
});
/** A client that gives these replies in turn (the last one from then on), and the requests it got. */
function client(...replies: unknown[]) {
  const bodies: any[] = [];
  const create = async (body: any) => {
    bodies.push(structuredClone(body));
    const reply = replies[Math.min(bodies.length, replies.length) - 1];
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { bodies, api: { beta: { messages: { create } } } as unknown as Anthropic };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("the Core Rules' contents", () => {
  it("list every section once, with a chapter's introduction under its number", async () => {
    const rules = (await coreRulesContents(setup().store))!;
    expect(rules.contents.split("\n")).toEqual([
      "13 Terrain", "13.08 Benefit of Cover", "13.09.01 Hidden and the First Turn", "24.33 Stealth", "26 Universal Rules Updates (Sharing)",
    ]);
  });

  it("open a section with its FAQs, by number however it is written, and only what isn't shown yet", async () => {
    const s = setup();
    const { sources, coreRules } = await s.ctx();
    const opened = await openSections(coreRules!, ["Section 13.08: Benefit of Cover", "13.08", "13", "24.33", "99.01", "13.8", "13.081", "Cover"], sources);
    expect(opened.sources.map((x) => [x.key, x.chunkId])).toEqual([["S3", COVER.id], ["S4", COVER_FAQ.id], ["S5", TERRAIN.id]]);
    const stealth = sources.find((x) => x.chunkId === STEALTH.id)!.key;
    expect(opened.notes).toEqual([
      `24.33: it is already among your sources, as ${stealth}.`, ...["99.01", "13.8", "13.081", "Cover"].map((id) => `${id}: no such section in the table of contents.`),
    ]);
  });

  it("don't open more at once than a lookup may hold", async () => {
    const s = setup([1, 2, 3].map((n) => online(1, n, `01.0${n} Long`, "x".repeat(10_000))));
    const opened = await openSections((await s.ctx()).coreRules!, ["01.01", "01.02", "01.03"], []);
    expect(opened.sources).toHaveLength(2);
    expect(opened.notes[0]).toMatch(/^01\.03: not opened/);
    // A section longer than that is opened in parts.
    const long = setup([1, 2, 3].map((n) => online(1, n, "01.01 Long", "x".repeat(10_000))));
    const part = await openSections((await long.ctx()).coreRules!, ["01.01"], []);
    expect(part.sources).toHaveLength(2);
    expect(part.notes[0]).toMatch(/^01\.01: only part/);
    expect((await openSections((await long.ctx()).coreRules!, ["01.01"], part.sources)).sources).toHaveLength(1);
  });

  it("list every heading without a number under its chapter, and bring updates from other documents", async () => {
    const s = setup([TERRAIN, online(13, 9, "Terrain Density", "Use plenty."), COVER]);
    expect((await coreRulesContents(s.store))!.contents).toContain("13 Terrain (Terrain Density)");
    const update = chunk("upd:1:0", { title: "Balance Dataslate", category: "core-rules-and-key-downloads", heading: "Benefit of Cover", text: "Benefit of Cover: change to: worsen the BS by 2." });
    s.store.chunks.set(update.id, update);
    s.store.amendmentCandidates = async () => [update];
    const opened = await openSections((await s.ctx()).coreRules!, ["13.08"], []);
    expect(opened.sources.map((x) => x.chunkId)).toEqual([TERRAIN.id, COVER.id, update.id]);
  });
});

describe("askClaude with the contents", () => {
  it("lets Claude open sections and cite them, in a conversation that is only added to", async () => {
    const s = setup();
    const c = client(open("13.08"), open("13.09.01"), ruling("S4"));
    const got = await askWithSecondLook((ctx) => askClaude(c.api, "Q?", ctx), await s.ctx(), { search: s.search, store: s.store, hasTime: () => true });
    expect(c.bodies).toHaveLength(3);
    expect(c.bodies[0].system[1].text).toContain("13.08 Benefit of Cover");
    expect(c.bodies[0].system[1].cache_control).toEqual({ type: "ephemeral" });
    expect(c.bodies[2].messages.slice(0, 3)).toEqual(c.bodies[1].messages);
    expect(c.bodies[2].system).toEqual(c.bodies[0].system);
    expect(c.bodies[1].messages[1].content).toEqual(open("13.08").content);
    const [result] = c.bodies[1].messages[2].content;
    expect(result).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
    expect(result.content).toContain("Worsen the BS of the attack by 1.");
    expect(result.content).toContain("Does it stack?");
    expect(c.bodies[2].messages[4].content[0].content.match(/<\/source>/g)).toHaveLength(1); // the text can't close its own tag
    expect(got.answer.sourceKeys).toEqual(["S4"]);
    // The chapter's short introduction comes along with the section after it, as in a search.
    expect(got.ctx.sources.map((x) => [x.key, x.chunkId]).slice(-4)).toEqual([["S3", TERRAIN.id], ["S4", COVER.id], ["S5", COVER_FAQ.id], ["S6", HIDDEN.id]]);
    expect(JSON.stringify(renderAnswer("a", got.answer, got.ctx))).toContain("core-rules#13.08");
  });

  it("answers in one request when the sources are enough", async () => {
    const c = client(ruling("S1"));
    const answer = await askClaude(c.api, "Q?", await setup().ctx());
    expect(c.bodies).toHaveLength(1);
    expect(answer.opened).toBeUndefined();
  });

  it("stops opening sections after a few rounds, or when time runs short", async () => {
    const ctx = await setup().ctx();
    const c = client(...Array.from({ length: MAX_LOOKUPS }, () => open("13.08")), ruling("S1"));
    await askClaude(c.api, "Q?", ctx);
    expect(c.bodies.map((b) => b.tool_choice.type)).toEqual(["auto", "auto", "auto", "none"]);
    const slow = client(open("13.08"), ruling("S1"));
    let now = 0;
    await askClaude(slow.api, "Q?", ctx, "m", undefined, () => (now += 100_000));
    expect(slow.bodies.map((b) => b.tool_choice.type)).toEqual(["auto", "none"]);
    await expect(askClaude(client(open("13.08")).api, "Q?", ctx)).rejects.toThrow("kept opening");
  });

  it("leaves a declined model's thinking and calls out when a fallback model took over", async () => {
    const turn = open("13.08");
    const fallback = { type: "fallback", from: { model: "a" }, to: { model: "b" } };
    const c = client({ ...turn, content: [{ type: "thinking", thinking: "", signature: "old" }, { ...turn.content[1], id: "t0" }, fallback, ...turn.content] }, ruling("S3"));
    await askClaude(c.api, "Q?", await setup().ctx());
    expect(c.bodies[1].messages[1].content).toEqual([fallback, ...turn.content]);
    expect(c.bodies[1].messages[2].content.map((r: any) => r.tool_use_id)).toEqual(["t1"]);
  });

  it("answers from the excerpts when the contents can't be read or the API won't take them", async () => {
    const s = setup([]);
    expect((await s.ctx()).coreRules).toBeUndefined();
    s.store.onlineCoreRules = async () => { throw new Error("D1 down"); };
    const c = client(ruling("S1"));
    await askClaude(c.api, "Q?", await s.ctx());
    expect(c.bodies[0].tools).toBeUndefined();
    expect(typeof c.bodies[0].system).toBe("string");
    const rejected = client(new Anthropic.BadRequestError(400, undefined, "tools: not supported", new Headers()), ruling("S1"));
    expect((await askClaude(rejected.api, "Q?", await setup().ctx())).sourceKeys).toEqual(["S1"]);
    expect(rejected.bodies[1].tools).toBeUndefined();
  });
});

describe("askClaude when a request after a lookup fails", () => {
  it("asks once more without the tool, with the opened sections as sources", async () => {
    const s = setup();
    const down = new Anthropic.InternalServerError(529, undefined, "overloaded", new Headers());
    const c = client(open("13.08"), down, ruling("S3"));
    const got = await askWithSecondLook((ctx) => askClaude(c.api, "Q?", ctx), await s.ctx(), { search: s.search, store: s.store, hasTime: () => true });
    expect(c.bodies[2].tools).toBeUndefined();
    expect(c.bodies[2].messages).toHaveLength(1);
    expect(c.bodies[2].messages[0].content[0].text).toContain("Worsen the BS of the attack by 1.");
    expect(got.answer.sourceKeys).toEqual(["S3"]);
    expect(got.ctx.sources.map((x) => x.key)).toEqual(["S1", "S2", "S3", "S4", "S5"]);
  });
});

describe("onlineCoreRules", () => {
  it("reads the live version in reading order once it is fully indexed", async () => {
    const { d1, raw } = sqliteD1();
    raw.prepare(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at)
                 VALUES (?, 'Core Rules', 'c', 'core-rules-and-key-downloads', 'v2', 'x', '', '', 'now')`).run(DOC);
    const add = raw.prepare("INSERT INTO chunks (id, doc_id, page, heading, text, doc_version) VALUES (?, ?, ?, 'h', 't', ?)");
    for (const [v, p, n] of [["v2", 10, 0], ["v2", 2, 10], ["v2", 2, 9], ["v1", 1, 0]] as const) add.run(`${DOC}:${v}:${p}:${n}`, DOC, p, v);
    const store = d1Store(d1);
    const job = (file: string, status: string) => raw.prepare(`INSERT INTO index_jobs (object_id, file, status, chunks, updated_at) VALUES (?, ?, ?, 3, 'now')
      ON CONFLICT (object_id) DO UPDATE SET status = excluded.status, file = excluded.file`).run(DOC, file, status);
    job("v2", "pending");
    expect(await store.onlineCoreRules()).toEqual([]);
    job("v2", "done");
    const rows = await store.onlineCoreRules();
    expect(rows.map((c) => c.id)).toEqual([`${DOC}:v2:2:9`, `${DOC}:v2:2:10`, `${DOC}:v2:10:0`]);
    expect(await store.onlineCoreRules()).toBe(rows); // kept until the version changes
    // Re-indexed by hand from the same page: the version stays, the text may not.
    raw.prepare("UPDATE chunks SET text = 'new' WHERE doc_version = 'v2'").run();
    raw.prepare("UPDATE index_jobs SET updated_at = 'later'").run();
    expect((await store.onlineCoreRules())[0]!.text).toBe("new");
    // A shorter re-index leaves an old chunk behind, which does no harm. One missing does.
    raw.prepare("UPDATE index_jobs SET chunks = 2, updated_at = 'later still'").run();
    expect(await store.onlineCoreRules()).toHaveLength(3);
    raw.prepare("UPDATE index_jobs SET chunks = 4, updated_at = 'last'").run();
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await store.onlineCoreRules()).toEqual([]);
    vi.restoreAllMocks();
    job("v2", "done");
    raw.prepare("UPDATE index_jobs SET chunks = 3").run();
    // A newer PDF has rules the online copy doesn't.
    raw.prepare(`INSERT INTO documents (object_id, title, slug, category, file, url, r2_key, sha256, fetched_at, last_updated)
                 VALUES ('entry::1::english', 'Core Rules', 'p', 'core-rules-and-key-downloads', 'p', 'x', '', '', 'now', '2027-01-01')`).run();
    expect(await store.onlineCoreRules()).toEqual([]);
    // One the online copy has replaced doesn't matter.
    raw.prepare("UPDATE documents SET last_updated = '2026-06-01' WHERE slug = 'p'").run();
    raw.prepare("UPDATE documents SET last_updated = '2026-12-09' WHERE object_id = ?").run(DOC);
    expect(await store.onlineCoreRules()).toHaveLength(3);
    raw.prepare("DELETE FROM documents WHERE slug = 'p'").run();
    expect(await store.onlineCoreRules()).toHaveLength(3);
    raw.prepare("UPDATE documents SET file = 'v3' WHERE object_id = ?").run(DOC);
    expect(await store.onlineCoreRules()).toEqual([]); // the new version isn't indexed yet
  });
});
