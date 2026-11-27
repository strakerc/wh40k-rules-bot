import { describe, expect, it } from "vitest";
import { requirePdfHeader } from "../src/store";
import { positiveInt } from "../src/index";

function streamOf(...parts: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(enc.encode(p));
      c.close();
    },
  });
}

describe("requirePdfHeader", () => {
  it("passes the whole body through, even when the signature is split across chunks", async () => {
    const out = await requirePdfHeader(streamOf("%P", "DF-1.7\n", "rest of file"));
    expect(await new Response(out).text()).toBe("%PDF-1.7\nrest of file");
  });

  it("rejects an HTML error page before anything is written", async () => {
    await expect(requirePdfHeader(streamOf("<!doctype html>"))).rejects.toThrow(/not a PDF/);
  });

  it("rejects an empty body", async () => {
    await expect(requirePdfHeader(streamOf())).rejects.toThrow(/not a PDF/);
  });
});

describe("positiveInt", () => {
  it("accepts positive integers and falls back otherwise", () => {
    expect(positiveInt("5", 20)).toBe(5);
    expect(positiveInt("0", 20)).toBe(20);
    expect(positiveInt("-1", 20)).toBe(20);
    expect(positiveInt("abc", 20)).toBe(20);
    expect(positiveInt(undefined, 20)).toBe(20);
  });
});
