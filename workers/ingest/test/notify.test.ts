import { describe, expect, it } from "vitest";
import { deliverPending, type NotifyDeps, type PendingRun } from "../src/notify";

function setup(runs: PendingRun[], failOn?: string) {
  const posted: string[] = [];
  const sent = new Map(runs.map((r) => [r.id, r.sent]));
  const notified: number[] = [];
  const fetcher = (async (_u: string, init: RequestInit) => {
    const { content } = JSON.parse(String(init.body)) as { content: string };
    if (content === failOn) return new Response(null, { status: 500 });
    posted.push(content);
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  // Mirrors the D1 compare-and-set in store.ts.
  const deps: NotifyDeps = {
    pendingRuns: async () => runs.map((r) => ({ ...r, sent: sent.get(r.id)! })),
    claim: async (id, i) => (sent.get(id) === i ? (sent.set(id, i + 1), true) : false),
    release: async (id, i) => void (sent.get(id) === i + 1 && sent.set(id, i)),
    markNotified: async (id) => void notified.push(id),
  };
  return { posted, sent, notified, deps, run: () => deliverPending("https://d/h", deps, { fetcher, sleep: async () => {} }) };
}

describe("deliverPending", () => {
  it("posts unsent messages oldest first and marks runs notified", async () => {
    const { posted, notified, run } = setup([
      { id: 1, messages: ["a", "b"], sent: 1 },
      { id: 2, messages: ["c"], sent: 0 },
    ]);
    expect(await run()).toBe(2);
    expect(posted).toEqual(["b", "c"]);
    expect(notified).toEqual([1, 2]);
  });

  it("stops at a failure, keeps what was sent and gives the failed one back", async () => {
    const { posted, sent, notified, run } = setup([{ id: 1, messages: ["a", "b", "c"], sent: 0 }], "b");
    await expect(run()).rejects.toThrow(/500/);
    expect(posted).toEqual(["a"]);
    expect(sent.get(1)).toBe(1);
    expect(notified).toEqual([]);
  });

  it("never posts a message twice when two deliveries overlap", async () => {
    const { posted, deps } = setup([{ id: 1, messages: ["a", "b", "c"], sent: 0 }]);
    const fetcher = (async (_u: string, init: RequestInit) => {
      await new Promise((r) => setTimeout(r, 1));
      posted.push((JSON.parse(String(init.body)) as { content: string }).content);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    await Promise.all([
      deliverPending("https://d/h", deps, { fetcher }),
      deliverPending("https://d/h", deps, { fetcher }),
    ]);
    expect([...posted].sort()).toEqual(["a", "b", "c"]);
  });
});
