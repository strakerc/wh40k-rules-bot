import { describe, expect, it } from "vitest";
import { deliverPending, type PendingRun } from "../src/notify";

function setup(runs: PendingRun[], failOn?: string) {
  const posted: string[] = [];
  const marks: [number, number, boolean][] = [];
  const fetcher = (async (_u: string, init: RequestInit) => {
    const { content } = JSON.parse(String(init.body)) as { content: string };
    if (content === failOn) return new Response(null, { status: 500 });
    posted.push(content);
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const deps = {
    pendingRuns: async () => runs,
    markSent: async (id: number, sent: number, done: boolean) => void marks.push([id, sent, done]),
  };
  return { posted, marks, run: () => deliverPending("https://d/h", deps, { fetcher, sleep: async () => {} }) };
}

describe("deliverPending", () => {
  it("posts unsent messages oldest first and records progress", async () => {
    const { posted, marks, run } = setup([
      { id: 1, messages: ["a", "b"], sent: 1 },
      { id: 2, messages: ["c"], sent: 0 },
    ]);
    expect(await run()).toBe(2);
    expect(posted).toEqual(["b", "c"]);
    expect(marks).toEqual([[1, 2, true], [2, 1, true]]);
  });

  it("stops at a failure and keeps what was already sent", async () => {
    const { posted, marks, run } = setup([{ id: 1, messages: ["a", "b", "c"], sent: 0 }], "b");
    await expect(run()).rejects.toThrow(/500/);
    expect(posted).toEqual(["a"]);
    expect(marks).toEqual([[1, 1, false]]);
  });
});
