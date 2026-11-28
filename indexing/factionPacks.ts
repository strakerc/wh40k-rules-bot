// Faction packs from the downloads page. Their detachments and datasheets are out of date
// (the army rules now come from elsewhere), but their Rules Updates (errata) and FAQs still
// apply, and are often newer than the other sources, so only those pages are indexed. Chaos Daemons is the exception: its pack is current
// and is indexed whole.

import type { Line, PageText, PdfHandle } from "../workers/ingest/src/extract";

export const CATEGORY = "faction-packs";

/** Packs that are still current and indexed in full. */
export const keptWhole = (title: string) => /\bchaos daemons\b/i.test(title);

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
// "WORLD EATERS RULES UPDATES" (set in capitals), "FAQS" or "FAQs and Errata": a short line,
// so a sentence that mentions FAQs or rules updates doesn't count.
const isStart = (l: Line) => {
  const t = squash(l.text);
  return t.length <= 50 && (/^FAQS?\b/i.test(t) || /\bRULES UPDATES$/.test(t));
};
// Legends pages follow the FAQs; their heading is set letter-spaced ("WA R HA M M E R L E G E N D S").
const isLegends = (p: PageText) => p.lines.some((l) => /^WARHAMMERLEGENDS/i.test(l.text.replace(/\s/g, "")));

/**
 * The Rules Updates and FAQ part of a faction pack: from whichever heading comes first
 * (page 1, the contents, is never the start) up to the first Warhammer Legends page.
 * Pages keep their real page numbers for citations. A pack with neither has no pages.
 */
export async function updatesAndFaqPages(pdf: PdfHandle): Promise<PdfHandle> {
  const kept: PageText[] = [];
  try {
    let started = false;
    for (let n = 2; n <= pdf.numPages; n++) {
      const p = await pdf.page(n);
      if (!started) {
        const at = p.lines.findIndex(isStart);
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
      if (!p) throw new Error(`No Rules Updates or FAQ page ${n}`);
      return p;
    },
    close: async () => {},
  };
}
