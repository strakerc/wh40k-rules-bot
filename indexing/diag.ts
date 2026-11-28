// Temporary probe: chunk counts and page range per faction pack (titles and counts only).
import { Cloudflare } from "./cloudflare";
const cf = new Cloudflare({ apiToken: process.env.CLOUDFLARE_API_TOKEN!, accountId: process.env.CLOUDFLARE_ACCOUNT_ID!, databaseId: process.env.D1_DATABASE_ID!, vectorizeIndex: "", bucket: "" });
const rows = await cf.query<{ title: string; n: number; lo: number | null; hi: number | null; stale: number }>(
  `SELECT d.title, COUNT(c.id) n, MIN(c.page) lo, MAX(c.page) hi, SUM(CASE WHEN c.doc_version != d.file THEN 1 ELSE 0 END) stale
   FROM documents d LEFT JOIN chunks c ON c.doc_id = d.object_id WHERE d.category = 'faction-packs' AND d.removed_at IS NULL GROUP BY d.object_id ORDER BY d.title`);
for (const r of rows) console.log(`fp | ${r.title} | ${r.n} chunks | pages ${r.lo}-${r.hi} | stale ${r.stale}`);
