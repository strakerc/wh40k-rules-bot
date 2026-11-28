// Temporary probe: parse real Rapid Ingress pages, print titles, headings and counts only.
import { bodySize, chunkPages } from "../workers/ingest/src/chunk";
import { cardSlugs, parseCard, versionFor } from "./rapidIngress";
const get = async (u: string) => (await fetch(u, { headers: { "user-agent": "wh40k-rules-bot (+https://github.com/strakerc/wh40k-rules-bot)" } })).text();
const slugs = cardSlugs(await get("https://rapidingress.com/40k-missions"));
console.log("slugs", slugs.length, slugs.join(","));
for (const slug of ["take-and-hold", "battlefield-dominance", "vital-link", "a-grievous-blow", "secure-no-mans-land"]) {
  await new Promise((r) => setTimeout(r, 1000));
  const c = parseCard(slug, await get(`https://rapidingress.com/40k-missions/${slug}`));
  if (!c) { console.log(slug, "no card"); continue; }
  const page = { page: 1, lines: c.lines };
  const { chunks } = chunkPages(`ri::${slug}`, versionFor(c), [page], bodySize([page]), null);
  console.log(c.title, "| lines", c.lines.length, "| chars", c.text.length, "| chunks", chunks.length, chunks.map((x) => `${x.heading} (${x.text.length})`).join(" ; "));
}
