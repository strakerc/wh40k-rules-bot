// Temporary probe: GW documents recorded and their index status (titles and counts only).
import { Cloudflare } from "./cloudflare";
const cf = new Cloudflare({ apiToken: process.env.CLOUDFLARE_API_TOKEN!, accountId: process.env.CLOUDFLARE_ACCOUNT_ID!, databaseId: process.env.D1_DATABASE_ID!, vectorizeIndex: "", bucket: "" });
const rows = await cf.query<{ title: string; category: string; fetched_at: string; status: string | null; chunks: number | null }>(
  `SELECT d.title, d.category, d.fetched_at, j.status, j.chunks FROM documents d LEFT JOIN index_jobs j ON j.object_id = d.object_id
   WHERE d.object_id LIKE 'entry::%' AND d.removed_at IS NULL ORDER BY d.fetched_at DESC`);
console.log(`docs | ${rows.length} GW documents`);
for (const r of rows) console.log(`docs | ${r.title} | ${r.category} | recorded ${r.fetched_at} | ${r.status ?? "not started"} | ${r.chunks ?? 0} chunks`);
