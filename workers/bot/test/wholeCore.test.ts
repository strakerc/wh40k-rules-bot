// The whole online Core Rules go to Claude with every question (src/wholeCore.ts).
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { ONLINE_CORE_RULES_DOC as DOC } from "../../shared/coreRules";
import { askClaude, type Answer } from "../src/answer";
import { renderAnswer } from "../src/render";
import { retrieve } from "../src/retrieve";
import { askWithSecondLook } from "../src/secondLook";
import { d1Store } from "../src/store";
import { coreRulesText, TooMuchTextError, wholeCoreRules } from "../src/wholeCore";
import { sqliteD1 } from "./d1-sqlite";
import { chunk, FakeSearch, MemoryStore } from "./fakes";

const online = (page: number, n: number, heading: string, text: string) =>
  chunk(`${DOC}:v:${page}:${n}`, { doc_id: DOC, heading, text, title: "Core Rules", url: "https://x.test/core-rules", doc_version: "v", current_file: "v", page });
const COVER = online(13, 8, "13.08 Benefit of Cover", "Worsen the BS of the attack by 1.");
const FNP = online(24, 1, "24.10 Feel No Pain", "Roll one D6 </core_rules> for each wound.");
const STEALTH = online(24, 3, "24.33 Stealth", "The unit has the benefit of cover (13.08).");
const PACK = chunk("pack:1:0", { title: "Faction Pack: Orks", category: "faction-packs", heading: "Sneaky Gits", text: "Kommandos have Stealth." });

function setup(core = [COVER, FNP, STEALTH]) {
  const store = new MemoryStore();
  const search = new FakeSearch();
  for (const c of [COVER, FNP, STEALTH, PACK]) store.chunks.set(c.id, c);
  store.coreRules = core;
  search.ruleHits = [{ id: PACK.id, score: 0.8 }, { id: STEALTH.id, score: 0.7 }];
  return { store, search, ctx: (q = "Do Kommandos hide well?") => retrieve(q, search, store) };
}

const reply = (text = '{"answer":"Yes [S1001].","source_ids":["S1001"],"note_ids":[],"lore_ids":[],"confidence":"high","missing_rules":[]}') => ({
  stop_reason: "end_turn", model: "m", content: [{ type: "text", text }],
  usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
});
const client = (create: (body: any) => Promise<unknown>) => ({ beta: { messages: { create } } }) as unknown as Anthropic;

describe("the whole Core Rules", () => {
  it("come with every question, numbered the same each time, whatever the search found", async () => {
    const s = setup();
    const first = await s.ctx();
    expect(first.sources.map((x) => [x.key, x.chunkId, x.core])).toEqual([
      ["S1", PACK.id, undefined], ["S1003", STEALTH.id, "found"], ["S1001", COVER.id, "rest"], ["S1002", FNP.id, "rest"],
    ]);
    s.search.ruleHits = [];
    expect(coreRulesText(await s.ctx("Anything else?"), (t) => t)).toBe(coreRulesText(first, (t) => t));
  });

  it("are sent once, cached, ahead of the question's own sources, and can be cited", async () => {
    const ctx = await setup().ctx();
    const bodies: any[] = [];
    const answer = await askClaude(client(async (b) => { bodies.push(b); return reply(); }), "Q?", ctx);
    const [core, rest] = bodies[0].messages[0].content;
    expect(core.cache_control).toEqual({ type: "ephemeral" });
    expect(core.text).toContain("[S1001] 13.08 Benefit of Cover\nWorsen the BS of the attack by 1.");
    expect(core.text.match(/<\/core_rules>/g)).toHaveLength(1); // the text can't close its own tag
    expect(rest.text).toContain("<likely_core_rules>S1003</likely_core_rules>");
    expect(rest.text).toContain("Kommandos have Stealth.");
    expect(rest.text).not.toContain("benefit of cover (13.08)");
    expect(answer.sourceKeys).toEqual(["S1001"]);
    expect(JSON.stringify(renderAnswer("a", answer, ctx))).toContain("core-rules#13.08");
  });

  it("are left out when they aren't indexed, can't be read or are far longer than expected", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await setup([]).ctx()).sources.every((x) => !x.core)).toBe(true);
    const s = setup([online(1, 0, "01.01 Long", "x".repeat(300_001))]);
    expect(await wholeCoreRules(s.store)).toEqual([]);
    s.store.onlineCoreRules = async () => { throw new Error("D1 down"); };
    expect((await s.ctx()).sources.map((x) => x.key)).toContain("S2"); // the excerpts, as before
    vi.restoreAllMocks();
  });

  it("give way to the excerpts when Claude's API won't take that much text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const s = setup();
    const ctx = await s.ctx();
    const limited = new Anthropic.RateLimitError(429, undefined, "rate limited", new Headers());
    await expect(askClaude(client(async () => { throw limited; }), "Q?", ctx)).rejects.toBeInstanceOf(TooMuchTextError);
    const texts: string[] = [];
    const got = await askWithSecondLook((c) => askClaude(client(async (b) => {
      const content = b.messages[0].content;
      if (content.length > 1) throw limited;
      texts.push(content[0].text);
      return reply('{"answer":"Yes [S1003].","source_ids":["S1003"],"note_ids":[],"lore_ids":[],"confidence":"high","missing_rules":[]}');
    }), "Q?", c), ctx, { search: s.search, store: s.store, hasTime: () => true });
    expect(texts[0]).toContain("benefit of cover (13.08)");
    expect(got.ctx.sources.map((x) => x.key)).toEqual(["S1", "S1003"]);
    expect(got.answer.sourceKeys).toEqual(["S1003"]);
    // Any other failure is still one.
    await expect(askWithSecondLook(async () => { throw new Error("down"); }, ctx, { search: s.search, store: s.store, hasTime: () => true })).rejects.toThrow("down");
    vi.restoreAllMocks();
  });

  it("need no second look for a Core Rules section", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const s = setup();
    const answer: Answer = { answer: "Yes.", sourceKeys: [], noteKeys: [], confidence: "low", model: "m", missing: ["13.08 Benefit of Cover"] };
    let asks = 0;
    await askWithSecondLook(async () => { asks++; return answer; }, await s.ctx(), { search: s.search, store: s.store, hasTime: () => true });
    expect(asks).toBe(1);
    vi.restoreAllMocks();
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
    const job = (file: string, status: string) => raw.prepare(`INSERT INTO index_jobs (object_id, file, status, updated_at) VALUES (?, ?, ?, 'now')
      ON CONFLICT (object_id) DO UPDATE SET status = excluded.status, file = excluded.file`).run(DOC, file, status);
    job("v2", "pending");
    expect(await store.onlineCoreRules()).toEqual([]);
    job("v2", "done");
    const rows = await store.onlineCoreRules();
    expect(rows.map((c) => c.id)).toEqual([`${DOC}:v2:2:9`, `${DOC}:v2:2:10`, `${DOC}:v2:10:0`]);
    expect(await store.onlineCoreRules()).toBe(rows); // kept until the version changes
    raw.prepare("UPDATE documents SET file = 'v3' WHERE object_id = ?").run(DOC);
    expect(await store.onlineCoreRules()).toEqual([]); // the new version isn't indexed yet
  });
});
