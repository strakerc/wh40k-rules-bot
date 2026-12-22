import { describe, expect, it } from "vitest";
import { BudgetError, Cloudflare, CloudflareError } from "../cloudflare";

const config = { apiToken: "tok", accountId: "acct", databaseId: "db", vectorizeIndex: "idx", bucket: "b" };

function client(responses: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const cf = new Cloudflare(config, {
    minIntervalMs: 0,
    retries: 2,
    sleep: async () => {},
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const r = responses.shift();
      if (!r) throw new Error("no more responses");
      if (r instanceof Error) throw r;
      return r;
    }) as typeof fetch,
  });
  return { cf, calls };
}

const ok = (result: unknown) => Response.json({ success: true, errors: [], result });
const fail = (status: number, message: string, code = 1000) => Response.json({ success: false, errors: [{ code, message }] }, { status });

describe("Cloudflare client", () => {
  it("runs a D1 query with bound params and returns its rows", async () => {
    const { cf, calls } = client([ok([{ results: [{ id: "a" }], success: true }])]);
    expect(await cf.query("SELECT id FROM chunks WHERE doc_id = ?1", ["d"])).toEqual([{ id: "a" }]);
    expect(calls[0]!.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/d1/database/db/query");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ sql: "SELECT id FROM chunks WHERE doc_id = ?1", params: ["d"] });
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });

  it("sends vectors to Vectorize v2 as NDJSON", async () => {
    const { cf, calls } = client([ok({ mutationId: "m" })]);
    await cf.upsertVectors([{ id: "a", values: [1], metadata: { page: 1 } }, { id: "b", values: [2], metadata: { page: 2 } }]);
    expect(calls[0]!.url).toMatch(/\/vectorize\/v2\/indexes\/idx\/upsert$/);
    expect(String(calls[0]!.init.body).split("\n").map((l) => JSON.parse(l).id)).toEqual(["a", "b"]);
  });

  it("deletes vectors a hundred at a time, the most Vectorize takes", async () => {
    const { cf, calls } = client([ok({}), ok({}), ok({})]);
    const ids = Array.from({ length: 250 }, (_, i) => `v${i}`);
    await cf.deleteVectors(ids);
    const sent = calls.map((c) => JSON.parse(String(c.init.body)).ids as string[]);
    expect(sent.map((s) => s.length)).toEqual([100, 100, 50]);
    expect(sent.flat()).toEqual(ids);
    await cf.deleteVectors([]);
    expect(calls).toHaveLength(3);
  });

  it("retries server errors and rate limits, then succeeds", async () => {
    const { cf, calls } = client([fail(500, "oops"), new TypeError("socket"), ok([{ results: [] }])]);
    expect(await cf.query("SELECT 1")).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  it("does not retry a client error, and never puts the request body in the error", async () => {
    const { cf, calls } = client([fail(400, "SQLITE_ERROR: no such table")]);
    const err = await cf.query("INSERT INTO chunks VALUES (?1)", ["secret rules text"]).catch((e) => e);
    expect(err).toBeInstanceOf(CloudflareError);
    expect(err.message).toBe("D1 query: HTTP 400 (1000 SQLITE_ERROR: no such table)");
    expect(err.message).not.toContain("secret");
    expect(calls).toHaveLength(1);
  });

  it("reports a spent Workers AI allowance as a BudgetError", async () => {
    const limited = client([fail(429, "rate"), fail(429, "rate"), fail(429, "rate")]);
    await expect(limited.cf.embed("@cf/m", ["x"])).rejects.toBeInstanceOf(BudgetError);
    const daily = client([fail(400, "you have used up your daily free allocation of 10,000 neurons", 3036)]);
    await expect(daily.cf.embed("@cf/m", ["x"])).rejects.toBeInstanceOf(BudgetError);
  });

  it("returns embeddings", async () => {
    const { cf, calls } = client([ok({ shape: [1, 2], data: [[0.1, 0.2]] })]);
    expect(await cf.embed("@cf/baai/bge-base-en-v1.5", ["x"])).toEqual([[0.1, 0.2]]);
    expect(calls[0]!.url).toMatch(/\/ai\/run\/@cf\/baai\/bge-base-en-v1.5$/);
  });

  it("uploads to R2 with each key segment encoded", async () => {
    const { cf, calls } = client([ok({})]);
    await cf.putObject("pdfs/entry__x/a&b.pdf", new Uint8Array([1]), "application/pdf");
    expect(calls[0]!.url).toMatch(/\/r2\/buckets\/b\/objects\/pdfs\/entry__x\/a%26b\.pdf$/);
    expect(calls[0]!.init.method).toBe("PUT");
  });

  it("refuses an R2 key that would walk out of its folder", async () => {
    const { cf, calls } = client([]);
    await expect(cf.putObject("pdfs/x/../../other", new Uint8Array([1]), "application/pdf")).rejects.toThrow(/unsafe/);
    expect(calls).toHaveLength(0);
  });
});
