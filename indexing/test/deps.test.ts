import { describe, expect, it } from "vitest";
import type { IndexDoc } from "../../workers/ingest/src/indexer";
import { makePdf } from "../../workers/ingest/test/pdf-fixture";
import { pdfLoader, sha256 } from "../deps";

const doc: IndexDoc = {
  objectId: "entry::1::english", title: "Core Rules", category: "core", file: "v1.pdf",
  r2Key: "pdfs/entry__1__english/v1.pdf", url: "https://assets.example/v1.pdf", sha256: "", removedAt: null,
};

async function setup(body: Uint8Array | string, status = 200) {
  const archived: { key: string; hash: string }[] = [];
  let downloads = 0;
  const load = pdfLoader({
    fetch: (async () => {
      downloads++;
      return new Response(typeof body === "string" ? body : body.slice(), { status });
    }) as unknown as typeof fetch,
    archive: async (d, _data, hash) => void archived.push({ key: d.r2Key, hash }),
  });
  return { load, archived, downloads: () => downloads };
}

describe("pdfLoader", () => {
  it("downloads once per version, archives it once and opens it", async () => {
    const pdf = await makePdf([[{ text: "RULE", size: 16 }]]);
    const s = await setup(pdf);
    const first = await s.load(doc);
    expect(first.numPages).toBe(1);
    await first.close();
    await (await s.load(doc)).close();
    expect(s.downloads()).toBe(1);
    expect(s.archived).toEqual([{ key: doc.r2Key, hash: sha256(pdf) }]);
  });

  it("skips archiving when the same bytes are on record, and re-archives changed bytes", async () => {
    const pdf = await makePdf([[{ text: "RULE", size: 16 }]]);
    const s = await setup(pdf);
    await (await s.load({ ...doc, sha256: sha256(pdf) })).close();
    expect(s.archived).toEqual([]);
    const t = await setup(pdf);
    await (await t.load({ ...doc, sha256: "0".repeat(64) })).close();
    expect(t.archived).toEqual([{ key: doc.r2Key, hash: sha256(pdf) }]);
  });

  it("rejects an error page served instead of a PDF", async () => {
    const s = await setup("<!doctype html>");
    await expect(s.load(doc)).rejects.toThrow(/not a PDF/);
    expect(s.archived).toEqual([]);
  });

  it("reports a failed download by status only", async () => {
    const s = await setup("nope", 403);
    await expect(s.load(doc)).rejects.toThrow("PDF download returned HTTP 403");
  });
});
