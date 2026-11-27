// PDF text extraction with pdf.js (via unpdf, which bundles a Workers-friendly build).

import { getDocumentProxy } from "unpdf";

/** One visual line of text, with the font size it was set in. */
export interface Line {
  text: string;
  size: number;
}

export interface PageText {
  page: number; // 1-based
  lines: Line[];
}

/** The subset of a pdf.js text item that we use. */
export interface TextItem {
  str: string;
  transform: number[]; // [a, b, c, d, x, y]
  height?: number;
  hasEOL?: boolean;
}

function fontSize(item: TextItem): number {
  const [, , c = 0, d = 0] = item.transform;
  return Math.round((Math.hypot(c, d) || item.height || 0) * 10) / 10;
}

/**
 * Joins pdf.js text items into lines. Items arrive in content-stream order; a
 * new line starts at an explicit end-of-line or when the baseline moves.
 */
export function itemsToLines(items: TextItem[]): Line[] {
  const lines: Line[] = [];
  let text = "";
  let size = 0;
  let y: number | null = null;

  const flush = () => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean) lines.push({ text: clean, size });
    text = "";
    size = 0;
    y = null;
  };

  for (const item of items) {
    const itemY = item.transform[5] ?? 0;
    const s = fontSize(item);
    if (y !== null && item.str.trim() && Math.abs(itemY - y) > Math.max(s, size, 1) * 0.5) flush();
    if (item.str) {
      if (text && !/\s$/.test(text) && !/^\s/.test(item.str)) text += " ";
      text += item.str;
      if (item.str.trim()) {
        size = Math.max(size, s);
        y ??= itemY;
      }
    }
    if (item.hasEOL) flush();
  }
  flush();
  return lines;
}

export interface PdfHandle {
  numPages: number;
  page(n: number): Promise<PageText>;
  close(): Promise<void>;
}

/** Opens a PDF; pages are read one at a time so a long document can be split across jobs. */
export async function openPdf(data: Uint8Array): Promise<PdfHandle> {
  const pdf = await getDocumentProxy(data);
  return {
    numPages: pdf.numPages,
    async page(n) {
      const p = await pdf.getPage(n);
      const content = await p.getTextContent();
      p.cleanup();
      const items = content.items.filter((i): i is TextItem & typeof i => "str" in i) as unknown as TextItem[];
      return { page: n, lines: itemsToLines(items) };
    },
    async close() {
      await pdf.loadingTask.destroy();
    },
  };
}
