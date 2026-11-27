import { describe, expect, it } from "vitest";
import { itemsToLines, openPdf, type TextItem } from "../src/extract";
import { makePdf } from "./pdf-fixture";

const item = (str: string, y: number, size = 9, hasEOL = false): TextItem => ({ str, transform: [size, 0, 0, size, 40, y], hasEOL });

describe("itemsToLines", () => {
  it("joins items on the same baseline and splits on a new one", () => {
    const lines = itemsToLines([item("DEADLY", 700, 14), item("DEMISE", 700, 14), item("Each time", 680), item("a model", 680)]);
    expect(lines).toEqual([
      { text: "DEADLY DEMISE", size: 14 },
      { text: "Each time a model", size: 9 },
    ]);
  });

  it("does not put spaces inside words or before punctuation when pdf.js splits a run", () => {
    const at = (str: string, x: number, width: number): TextItem => ({ str, transform: [9, 0, 0, 9, x, 700], width });
    const lines = itemsToLines([at("INFANTRY", 40, 50), at(",", 90, 2), at("Hit", 100, 15), at("s", 115, 5), at("roll", 125, 18)]);
    expect(lines[0]!.text).toBe("INFANTRY, Hits roll");
  });

  it("splits on explicit end of line and drops blank lines", () => {
    const lines = itemsToLines([item("one", 700, 9, true), item("   ", 700), item("two", 700, 9, true)]);
    expect(lines.map((l) => l.text)).toEqual(["one", "two"]);
  });
});

describe("openPdf", () => {
  it("reads each page's lines and font sizes from a real PDF", async () => {
    const data = await makePdf([
      [{ text: "CORE RULES", size: 18 }, { text: "Each time a unit shoots, it must select targets.", size: 9 }],
      [{ text: "Page two text.", size: 9 }],
    ]);
    const pdf = await openPdf(data);
    expect(pdf.numPages).toBe(2);
    const p1 = await pdf.page(1);
    expect(p1.lines).toEqual([
      { text: "CORE RULES", size: 18 },
      { text: "Each time a unit shoots, it must select targets.", size: 9 },
    ]);
    expect((await pdf.page(2)).lines[0]!.text).toBe("Page two text.");
    await pdf.close();
  });
});
