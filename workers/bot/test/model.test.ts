// Keeping the bot on the newest Opus: which model counts as newest, the test answer it must pass, and one check a day,
// through D1 (real SQLite with the real migrations).
/// <reference types="node" />
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODEL, RESEND_WITHIN_MS, sendForSchema } from "../src/answer";
import { candidates, checkForNewerModel, currentModel, d1ModelStore, isNewerOpus, modelLookup, toTest } from "../src/model";
import { sqliteD1 } from "./d1-sqlite";

const NEWER = "claude-opus-5-6";
const GOOD = { answer: "**Yes.** The update gives it a 14\" reach [S2].", source_ids: ["S2"], note_ids: [], lore_ids: [], confidence: "high" };

type Listed = Parameters<typeof candidates>[0][number];
const info = (id: string, lifecycle: Listed["lifecycle"] = "active"): Listed =>
  ({ id, lifecycle, line: id.split("-")[1] as Listed["line"] });

function setup(opts: { models?: string[]; reply?: object; answeredBy?: string; stop?: string; error?: Error; badModel?: string } = {}) {
  const { d1, raw } = sqliteD1();
  const store = d1ModelStore(d1);
  const asked: string[] = [];
  const list = vi.fn(async () => ({ data: (opts.models ?? ["claude-sonnet-9", DEFAULT_MODEL, NEWER]).map((id) => info(id)) }));
  const client = {
    models: { list },
    beta: { messages: { create: async (body: { model: string }) => {
      asked.push(body.model);
      if (opts.error) throw opts.error;
      if (body.model === opts.badModel) throw new Error("400 not available");
      return { model: opts.answeredBy ?? body.model, stop_reason: opts.stop ?? "end_turn", content: [{ type: "text", text: JSON.stringify(opts.reply ?? GOOD) }] };
    } } },
  } as unknown as Anthropic;
  const check = (iso = "2027-01-01T00:05:00.000Z", pinned?: string) => checkForNewerModel({ client, store, pinned, nowMs: () => Date.parse(iso) });
  const row = () => raw.prepare("SELECT * FROM bot_model").get() as Record<string, string | null> | undefined;
  return { d1, store, asked, list, check, row };
}

beforeEach(() => { vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe("candidates", () => {
  it("lists every later released Opus, newest first, whatever the order", () => {
    const listed = ["claude-opus-5-5", "claude-opus-5-6", "claude-opus-6", "claude-opus-5-10", "claude-fable-9", "claude-opus-4-8", "claude-opus-7-preview", "claude-opus-7-fast"];
    expect(candidates(listed.map((id) => info(id)), "claude-opus-5-5")).toEqual(["claude-opus-6", "claude-opus-5-10", "claude-opus-5-6"]);
  });

  it("leaves out models on their way out", () => {
    expect(candidates([info(DEFAULT_MODEL), info(NEWER, "deprecated")], DEFAULT_MODEL)).toEqual([]);
  });

  it("goes back, but never past the default, when the model in use is retired", () => {
    expect(candidates([info("claude-opus-4-8"), info(DEFAULT_MODEL)], NEWER)).toEqual([DEFAULT_MODEL]);
  });

  it("reads a date in an id as a date, not a version", () => {
    expect(isNewerOpus("claude-opus-4-20250514", "claude-opus-4-1-20250805")).toBe(false);
    expect(isNewerOpus("claude-opus-5-5", "claude-opus-5-5")).toBe(false);
  });
});

describe("toTest", () => {
  it("always tests the newest, and works through the others turn by turn", () => {
    expect([0, 1, 2].map((turn) => toTest(["a", "b", "c"], turn))).toEqual([["a", "b"], ["a", "c"], ["a", "b"]]);
    expect(toTest(["a"], 5)).toEqual(["a"]);
    expect(toTest([], 5)).toEqual([]);
  });
});

describe("sendForSchema", () => {
  const missed = { stop_reason: "schema_enforcement_failed" };
  it("sends once more when the reply missed its schema, unless that took too long", async () => {
    const quick = vi.fn().mockResolvedValueOnce(missed).mockResolvedValueOnce({ stop_reason: "end_turn" });
    expect(await sendForSchema(quick)).toEqual({ stop_reason: "end_turn" });
    expect(quick.mock.calls).toEqual([[], [{ timeout: 180_000, maxRetries: 0 }]]);
    const times = [0, RESEND_WITHIN_MS];
    const slow = vi.fn(async () => missed);
    expect(await sendForSchema(slow, () => times.shift()!)).toBe(missed);
    expect(slow).toHaveBeenCalledTimes(1);
  });
});

describe("checkForNewerModel", () => {
  it("moves to a newer Opus that passes the test, and the bot then uses it", async () => {
    const t = setup();
    expect(await currentModel(t.store)).toBe(DEFAULT_MODEL);
    expect(await t.check()).toBe("switched");
    expect(t.asked).toEqual([NEWER]);
    expect(await modelLookup({ DB: t.d1, CLAUDE_MODEL: "" })()).toBe(NEWER);
    expect(t.row()).toMatchObject({ model: NEWER, switched_at: "2027-01-01T00:05:00.000Z", result: `moved from ${DEFAULT_MODEL} to ${NEWER}` });
  });

  it("checks once a day, and doesn't test the model it already uses", async () => {
    const t = setup();
    await t.check("2027-01-01T00:05:00.000Z");
    expect(await t.check("2027-01-01T12:05:00.000Z")).toBe("not_due");
    expect(await t.check("2027-01-02T00:05:00.000Z")).toBe("up_to_date");
    expect(t.list).toHaveBeenCalledTimes(2);
    expect(t.asked).toHaveLength(1);
    expect(t.row()).toMatchObject({ model: NEWER, switched_at: "2027-01-01T00:05:00.000Z" });
  });

  it.each([
    ["the wrong ruling", { reply: { ...GOOD, answer: "No, it reaches 6\" [S1]. The update's 14\" [S2] doesn't apply." } }],
    ["no citation of the update", { reply: { ...GOOD, answer: "Yes [S1].", source_ids: ["S1"] } }],
    ["another model answering for it", { answeredBy: "claude-opus-4-8" }],
    ["a refusal", { stop: "refusal" }],
    ["a reply that missed the output format", { stop: "schema_enforcement_failed" }],
    ["an API error", { error: new Error("400 not available to this account") }],
  ])("stays on the model it has after %s, and tests again the next day", async (_, opts) => {
    const t = setup(opts);
    expect(await t.check()).toBe("failed");
    expect(await currentModel(t.store)).toBe(DEFAULT_MODEL);
    expect(t.row()!.result).toMatch(new RegExp(`${NEWER} failed: `));
    expect(await t.check("2027-01-02T00:05:00.000Z")).toBe("failed");
    expect(new Set(t.asked)).toEqual(new Set([NEWER]));
  });

  it("keeps the model it moved to when a later one fails", async () => {
    const t = setup({ models: [NEWER, "claude-opus-6"], stop: "refusal" });
    await t.store.claimCheck("2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    await t.store.finishCheck("moved", { moveTo: { model: NEWER, at: "2026-12-01T00:00:00.000Z" } });
    expect(await t.check()).toBe("failed");
    expect(await currentModel(t.store)).toBe(NEWER);
  });

  it("takes the next newest when the newest fails", async () => {
    const t = setup({ models: [DEFAULT_MODEL, NEWER, "claude-opus-6"], badModel: "claude-opus-6" });
    expect(await t.check()).toBe("switched");
    expect(t.asked).toEqual(["claude-opus-6", NEWER]);
    expect(await currentModel(t.store)).toBe(NEWER);
    expect(t.row()!.result).toContain("claude-opus-6 failed: ");
  });

  it("returns to the default when the model in use is retired", async () => {
    const t = setup({ models: ["claude-opus-4-8", DEFAULT_MODEL] });
    await t.store.claimCheck("2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    await t.store.finishCheck("moved", { moveTo: { model: NEWER, at: "2026-12-01T00:00:00.000Z" } });
    expect(await t.check()).toBe("switched");
    expect(await currentModel(t.store)).toBe(DEFAULT_MODEL);
  });

  it("tries again within the hour when Anthropic is down", async () => {
    const t = setup({ error: new Anthropic.APIError(529, undefined, "overloaded", undefined) });
    expect(await t.check("2027-01-01T00:05:00.000Z")).toBe("failed");
    expect(await t.check("2027-01-01T00:55:00.000Z")).toBe("not_due");
    expect(await t.check("2027-01-01T01:05:00.000Z")).toBe("failed");
  });

  it("tests nothing when it can't read which model is in use, and tries again within the hour", async () => {
    const t = setup();
    const current = vi.spyOn(t.store, "current").mockRejectedValueOnce(new Error("D1 hiccup"));
    expect(await t.check("2027-01-01T00:05:00.000Z")).toBe("failed");
    expect(t.asked).toEqual([]);
    expect(await t.check("2027-01-01T01:05:00.000Z")).toBe("switched");
    expect(current).toHaveBeenCalledTimes(2);
  });

  it("does nothing when a model is pinned, and the bot uses that one", async () => {
    const t = setup();
    expect(await t.check(undefined, "claude-sonnet-5-6")).toBe("pinned");
    expect(t.list).not.toHaveBeenCalled();
    expect(await currentModel(t.store, "claude-sonnet-5-6")).toBe("claude-sonnet-5-6");
  });
});

describe("currentModel", () => {
  it("falls back to the default when D1 can't be read or holds something older", async () => {
    expect(await currentModel({ current: async () => { throw new Error("D1 down"); } })).toBe(DEFAULT_MODEL);
    expect(await currentModel({ current: async () => "claude-opus-4-8" })).toBe(DEFAULT_MODEL);
  });
});
