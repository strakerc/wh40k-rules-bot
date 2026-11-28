import { describe, expect, it } from "vitest";
import type { PageText, PdfHandle } from "../../workers/ingest/src/extract";
import { purgeFactionPacks } from "../deps";
import { faqPages, keptWhole } from "../factionPacks";

const page = (n: number, ...texts: string[]): PageText => ({ page: n, lines: texts.map((text, i) => ({ text, size: i === 0 ? 18 : 10 })) });

function handle(pages: PageText[]): PdfHandle & { closed: boolean } {
  const h = {
    closed: false,
    numPages: pages.length,
    page: async (n: number) => pages[n - 1]!,
    close: async () => {
      h.closed = true;
    },
  };
  return h;
}

const pack = [
  page(1, "WORLD EATERS FACTION PACK", "CONTENTS", "Rules Updates 7", "FAQs 8"),
  page(2, "BRAZEN ENGINES DETACHMENT", "Old detachment rule"),
  page(7, "WORLD EATERS RULES UPDATES", "Old errata"),
  page(8, "DATASHEETS", "Old datasheet errata", "FAQS", "Q: Can this happen? A: Yes."),
  page(9, "More FAQs", "Q: And this? A: No."),
  page(10, "WA R HA M M E R L E G E N D S", "Legends datasheet"),
  page(11, "FAQS", "Not reached"),
];

describe("faqPages", () => {
  it("keeps the FAQ heading onwards, up to the Legends pages, with real page numbers", async () => {
    const src = handle(pack);
    const faq = await faqPages(src);
    expect(src.closed).toBe(true);
    expect(faq.numPages).toBe(2);
    expect(await faq.page(1)).toEqual({ page: 8, lines: [{ text: "FAQS", size: 10 }, { text: "Q: Can this happen? A: Yes.", size: 10 }] });
    expect((await faq.page(2)).page).toBe(9);
    await expect(faq.page(3)).rejects.toThrow();
  });

  it("has no pages for a pack without FAQs", async () => {
    const faq = await faqPages(handle([page(1, "CONTENTS", "FAQs 2"), page(2, "DETACHMENT", "Rules")]));
    expect(faq.numPages).toBe(0);
  });

  it("doesn't take a sentence that starts with FAQs as the heading", async () => {
    const faq = await faqPages(handle([page(1, "X"), page(2, "DETACHMENT", "FAQs for this detachment are published separately on the website")]));
    expect(faq.numPages).toBe(0);
  });
});

describe("keptWhole", () => {
  it("keeps Chaos Daemons only", () => {
    expect(keptWhole("Faction Pack: Chaos Daemons")).toBe(true);
    expect(keptWhole("Faction Pack: Chaos Space Marines")).toBe(false);
    expect(keptWhole("Faction Pack: World Eaters")).toBe(false);
  });
});

describe("purgeFactionPacks", () => {
  it("deletes vectors, then chunks, then progress, for every pack but Chaos Daemons", async () => {
    const calls: string[] = [];
    const chunks: Record<string, string[]> = { "entry::we": ["we:1", "we:2"], "entry::cd": ["cd:1"] };
    const cf = {
      async query<Row>(sql: string, params: unknown[] = []): Promise<Row[]> {
        calls.push(`${sql.split(" ").slice(0, 3).join(" ")} ${JSON.stringify(params)}`);
        if (sql.startsWith("SELECT object_id")) return [{ object_id: "entry::we", title: "Faction Pack: World Eaters" }, { object_id: "entry::cd", title: "Faction Pack: Chaos Daemons" }] as Row[];
        if (sql.startsWith("SELECT id")) return (chunks[params[0] as string] ?? []).map((id) => ({ id })) as Row[];
        return [];
      },
      async deleteVectors(ids: string[]) {
        calls.push(`vectors ${JSON.stringify(ids)}`);
      },
    };
    expect(await purgeFactionPacks(cf)).toBe(2);
    expect(calls).toEqual([
      'SELECT object_id, title ["faction-packs"]',
      'SELECT id FROM ["entry::we"]',
      'vectors ["we:1","we:2"]',
      'DELETE FROM chunks ["we:1","we:2"]',
      'DELETE FROM index_jobs ["entry::we"]',
    ]);
  });
});
