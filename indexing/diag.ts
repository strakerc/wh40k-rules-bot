// Temporary probe: page-level outline (headings only) of two faction packs, to find their FAQ sections.
import { Cloudflare } from "./cloudflare";
const cf = new Cloudflare({ apiToken: process.env.CLOUDFLARE_API_TOKEN!, accountId: process.env.CLOUDFLARE_ACCOUNT_ID!, databaseId: process.env.D1_DATABASE_ID!, vectorizeIndex: "", bucket: "" });
for (const t of ["Faction Pack: World Eaters", "Faction Pack: Death Guard"]) {
  const rows = await cf.query<{ page: number; heading: string | null; n: number; len: number; q: number }>(
    `SELECT c.page, c.heading, COUNT(*) n, SUM(length(c.text)) len, SUM(CASE WHEN c.text LIKE '%Q:%' OR c.text LIKE '%A:%' THEN 1 ELSE 0 END) q FROM chunks c JOIN documents d ON d.object_id = c.doc_id AND c.doc_version = d.file
     WHERE d.title = ?1 GROUP BY c.page, c.heading ORDER BY c.page, MIN(c.id)`, [t]);
  for (const r of rows) console.log(`outline | ${t} | p${r.page} | ${(r.heading ?? "-").slice(0, 60)} | ${r.n} chunks ${r.len} chars | qa ${r.q}`);
}
