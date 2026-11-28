import { describe, expect, it } from "vitest";
import { positiveInt } from "../src/index";
import { preparePdf } from "../src/store";
import type { DownloadEntry } from "../src/feed";

describe("positiveInt", () => {
  it("accepts positive integers and falls back otherwise", () => {
    expect(positiveInt("5", 20)).toBe(5);
    expect(positiveInt("0", 20)).toBe(20);
    expect(positiveInt("-1", 20)).toBe(20);
    expect(positiveInt("abc", 20)).toBe(20);
    expect(positiveInt(undefined, 20)).toBe(20);
  });
});

describe("preparePdf", () => {
  const entry = { objectId: "entry::1::english", file: "a b.pdf", url: "https://assets.example/a%20b.pdf" } as DownloadEntry;
  const head = (status: number, type: string) =>
    (async (_u: string, init?: RequestInit) => {
      expect(init?.method).toBe("HEAD");
      return new Response(null, { status, headers: { "content-type": type } });
    }) as unknown as typeof fetch;

  it("returns the R2 key with no hash yet when the PDF is reachable", async () => {
    expect(await preparePdf(entry, head(200, "application/pdf"))).toEqual({ r2Key: "pdfs/entry__1__english/a b.pdf", sha256: "" });
  });

  it("rejects a missing file or an HTML page", async () => {
    await expect(preparePdf(entry, head(403, "application/xml"))).rejects.toThrow("HTTP 403");
    await expect(preparePdf(entry, head(200, "text/html"))).rejects.toThrow(/web page/);
  });
});
