// Faction packs from the downloads page. Their detachments, datasheets and rules updates
// are out of date (the army rules now come from elsewhere), but their FAQs still apply,
// so only the FAQ pages are indexed. Chaos Daemons is the exception: its pack is current
// and is indexed whole.

import type { Line, PageText, PdfHandle } from "../workers/ingest/src/extract";

export const CATEGORY = "faction-packs";

/** Packs that are still current and indexed in full. */
export const keptWhole = (title: string) => /\bchaos daemons\b/i.test(title);

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
// "FAQS", "FAQs" or "FAQs and Errata": a short line, so a sentence about FAQs doesn't count.
const isFaqHeading = (l: Line) => {
  const t = squash(l.text);
  return t.length <= 30 && /^FAQS?\b/i.test(t);
};
// Legends pages follow the FAQs; their heading is set letter-spaced ("WA R HA M M E R L E G E N D S").
const isLegends = (p: PageText) => p.lines.some((l) => /^WARHAMMERLEGENDS/i.test(l.text.replace(/\s/g, "")));

/**
 * The FAQ part of a faction pack: from the FAQ heading (page 1, the contents, is never
 * the start) up to the first Warhammer Legends page. Pages keep their real page numbers
 * for citations. A pack with no FAQ heading has no pages.
 */
export async function faqPages(pdf: PdfHandle): Promise<PdfHandle> {
  const kept: PageText[] = [];
  try {
    let started = false;
    for (let n = 2; n <= pdf.numPages; n++) {
      const p = await pdf.page(n);
      if (!started) {
        const at = p.lines.findIndex(isFaqHeading);
        if (at < 0) continue;
        started = true;
        kept.push({ page: p.page, lines: p.lines.slice(at) });
        continue;
      }
      if (isLegends(p)) break;
      kept.push(p);
    }
  } finally {
    await pdf.close();
  }
  return {
    numPages: kept.length,
    async page(n) {
      const p = kept[n - 1];
      if (!p) throw new Error(`No FAQ page ${n}`);
      return p;
    },
    close: async () => {},
  };
}
