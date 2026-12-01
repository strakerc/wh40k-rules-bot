// Starting the nightly Wahapedia refresh from the cron: once a UTC day after 04:20, race-safe through D1 (real
// SQLite with the real migrations), retried after a failed start, and skipped without a token.
/// <reference types="node" />
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  d1DispatchStore, dispatchWahapediaRefresh, REFRESH_DISPATCH_URL, REFRESH_JOB,
  type DispatchDeps, type DispatchMemo,
} from "../src/dispatch";
import { cronPlan } from "../src/scheduled";
import { sqliteD1 } from "./d1-sqlite";

const TOKEN = "ghp_test_token_value";
const ms = (iso: string) => Date.parse(iso);

function setup(responses: Array<number | Error> = [204]) {
  const { d1, raw } = sqliteD1();
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const queue = [...responses];
  const fetchFake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = queue.shift() ?? 204;
    if (next instanceof Error) throw next;
    return next === 204
      ? new Response(null, { status: 204 })
      : new Response(JSON.stringify({ message: "Bad credentials" }), { status: next });
  }) as unknown as typeof fetch;
  const memo: DispatchMemo = {};
  const run = (iso: string, over: Partial<DispatchDeps> = {}) =>
    dispatchWahapediaRefresh({
      token: TOKEN, store: d1DispatchStore(d1), scheduledTimeMs: ms(iso), fetch: fetchFake, memo,
      now: () => iso, ...over,
    });
  const rows = () => raw.prepare("SELECT name, day FROM bot_cron_dispatches ORDER BY day").all();
  const claimElsewhere = (day: string) => d1DispatchStore(d1).claim(REFRESH_JOB, day, `${day}T04:20:00.000Z`);
  return { run, calls, memo, rows, d1, claimElsewhere };
}

afterEach(() => vi.restoreAllMocks());

describe("dispatchWahapediaRefresh", () => {
  it("does nothing before 04:20 UTC", async () => {
    const t = setup();
    expect(await t.run("2026-12-02T04:15:00.000Z")).toBe("not_yet");
    expect(await t.run("2026-12-02T00:00:00.000Z")).toBe("not_yet");
    expect(t.calls).toHaveLength(0);
    expect(t.rows()).toHaveLength(0);
  });

  it("starts the workflow once, on the first run at or after 04:20 UTC", async () => {
    const t = setup();
    expect(await t.run("2026-12-02T04:20:00.000Z")).toBe("dispatched");
    expect(t.calls).toHaveLength(1);
    const { url, init } = t.calls[0]!;
    expect(url).toBe(REFRESH_DISPATCH_URL);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ ref: "main" });
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers.Accept).toBe("application/vnd.github+json");
    expect(headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
    expect(headers["User-Agent"]).toBeTruthy();
    expect(t.rows()).toEqual([{ name: REFRESH_JOB, day: "2026-12-02" }]);
  });

  it("does not start it twice the same day, even from another isolate", async () => {
    const t = setup();
    await t.run("2026-12-02T04:20:00.000Z");
    expect(await t.run("2026-12-02T04:25:00.000Z")).toBe("done_already");
    // A new isolate (no memo) asks D1 and finds the day taken.
    expect(await t.run("2026-12-02T23:55:00.000Z", { memo: {} })).toBe("done_already");
    expect(t.calls).toHaveLength(1);
  });

  it("lets only one of two overlapping runs start it", async () => {
    const t = setup();
    const [a, b] = await Promise.all([
      t.run("2026-12-02T04:20:00.000Z", { memo: {} }),
      t.run("2026-12-02T04:20:00.000Z", { memo: {} }),
    ]);
    expect([a, b].sort()).toEqual(["dispatched", "done_already"]);
    expect(t.calls).toHaveLength(1);
  });

  it("starts it again the next day", async () => {
    const t = setup();
    await t.run("2026-12-02T04:20:00.000Z");
    expect(await t.run("2026-12-03T04:10:00.000Z")).toBe("not_yet");
    expect(await t.run("2026-12-03T04:20:00.000Z")).toBe("dispatched");
    expect(t.calls).toHaveLength(2);
  });

  it("retries on a later run after GitHub is busy, and logs the status but never the token", async () => {
    const t = setup([503, 204]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await t.run("2026-12-02T04:20:00.000Z")).toBe("failed");
    expect(t.rows()).toHaveLength(0); // the day is given back
    const logged = errors.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain('"status":503');
    expect(logged).not.toContain(TOKEN);
    expect(await t.run("2026-12-02T04:25:00.000Z")).toBe("dispatched");
    expect(t.calls).toHaveLength(2);
  });

  it("after a refusal that won't pass by itself (a bad token), waits for the next day", async () => {
    const t = setup([401, 204]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await t.run("2026-12-02T04:20:00.000Z")).toBe("failed");
    const logged = errors.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain('"status":401');
    expect(logged).toContain("Bad credentials");
    expect(logged).not.toContain(TOKEN);
    expect(await t.run("2026-12-02T04:25:00.000Z")).toBe("done_already");
    expect(await t.run("2026-12-02T04:35:00.000Z", { memo: {} })).toBe("done_already"); // the day stays claimed
    expect(t.calls).toHaveLength(1);
    expect(await t.run("2026-12-03T04:20:00.000Z")).toBe("dispatched");
  });

  it("treats GitHub's 403 rate limit as busy, and retries", async () => {
    const { d1 } = sqliteD1();
    const answers = [
      new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit." }), { status: 403 }),
      new Response(JSON.stringify({ message: "Forbidden" }), { status: 403, headers: { "retry-after": "60" } }),
      new Response(null, { status: 204 }),
    ];
    const fetchFake = (async () => answers.shift()!) as unknown as typeof fetch;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const memo: DispatchMemo = {};
    const run = (iso: string) => dispatchWahapediaRefresh({ token: TOKEN, store: d1DispatchStore(d1), scheduledTimeMs: ms(iso), fetch: fetchFake, memo });
    expect(await run("2026-12-02T04:20:00.000Z")).toBe("failed");
    expect(await run("2026-12-02T04:25:00.000Z")).toBe("failed");
    expect(await run("2026-12-02T04:35:00.000Z")).toBe("dispatched");
  });

  it("a run that lost the claim checks again, so it can retry when the winner gives the day back", async () => {
    const t = setup();
    await t.claimElsewhere("2026-12-02"); // another run is mid-call...
    expect(await t.run("2026-12-02T04:20:00.000Z")).toBe("done_already");
    await d1DispatchStore(t.d1).release(REFRESH_JOB, "2026-12-02"); // ...and GitHub was busy
    expect(await t.run("2026-12-02T04:25:00.000Z")).toBe("dispatched");
  });

  it("retries after no answer from GitHub", async () => {
    const t = setup([new Error("timed out"), 204]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await t.run("2026-12-02T04:20:00.000Z")).toBe("failed");
    expect(await t.run("2026-12-02T04:25:00.000Z")).toBe("dispatched");
  });

  it("skips without a token, saying so once a day", async () => {
    const t = setup();
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await t.run("2026-12-02T04:20:00.000Z", { token: undefined })).toBe("no_token");
    expect(await t.run("2026-12-02T04:25:00.000Z", { token: "  " })).toBe("no_token");
    expect(logs).toHaveBeenCalledTimes(1);
    expect(t.calls).toHaveLength(0);
    expect(t.rows()).toHaveLength(0);
  });

  it("never throws when D1 fails", async () => {
    const t = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = { claim: async () => { throw new Error("D1 down"); }, release: async () => {} };
    expect(await t.run("2026-12-02T04:20:00.000Z", { store })).toBe("failed");
    expect(t.calls).toHaveLength(0);
  });
});

describe("when the cron starts the refresh", () => {
  it("04:20 and 04:25 are runs without the 15-minute jobs, so the dispatch fits the invocation limits", () => {
    expect(cronPlan(ms("2026-12-02T04:20:00.000Z")).full).toBe(false);
    expect(cronPlan(ms("2026-12-02T04:25:00.000Z")).full).toBe(false);
  });
});
