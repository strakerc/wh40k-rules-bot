// Temporary read-only diagnostic: which feed entries are in D1, and their index status. Titles only.
import { Cloudflare } from "./cloudflare";
import { fetchFeed } from "../workers/ingest/src/feed";
const cf = new Cloudflare({ apiToken: process.env.CLOUDFLARE_API_TOKEN!, accountId: process.env.CLOUDFLARE_ACCOUNT_ID!, databaseId: process.env.D1_DATABASE_ID!, vectorizeIndex: "", bucket: "" });
const feed = await fetchFeed({ gameSystem: "warhammer-40000", locale: "en-gb", language: "english" });
const rows = await cf.query<{ object_id: string; title: string; removed_at: string | null; sha: number; status: string | null; chunks: number | null; error: string | null }>(
  `SELECT d.object_id, d.title, d.removed_at, length(d.sha256) AS sha, j.status, j.chunks, j.next_page, j.error FROM documents d LEFT JOIN index_jobs j ON j.object_id = d.object_id AND j.file = d.file`);
const byId = new Map(rows.map((r) => [r.object_id, r]));
console.log(`feed ${feed.length}, documents ${rows.length}`);
for (const e of feed) { const r = byId.get(e.objectId); console.log([e.category, e.title, r ? `in D1 status=${r.status} chunks=${r.chunks} removed=${r.removed_at ?? "-"} ${r.error ?? ""}` : "NOT IN D1"].join(" | ")); }
const runs = await cf.query<Record<string, unknown>>("SELECT id, started_at, finished_at, feed_count, added, changed, removed, error, length(errors) AS errlen FROM sync_runs ORDER BY id DESC LIMIT 8");
for (const r of runs) console.log(JSON.stringify(r));
const errs = await cf.query<{ errors: string }>("SELECT errors FROM sync_runs WHERE errors IS NOT NULL AND errors != '[]' ORDER BY id DESC LIMIT 2");
for (const e of errs) console.log("errors:", e.errors.slice(0, 1500));
const ri = await cf.query<Record<string, unknown>>("SELECT d.category, j.status, COUNT(*) n, SUM(j.chunks) c FROM documents d LEFT JOIN index_jobs j ON j.object_id = d.object_id AND j.file = d.file WHERE d.removed_at IS NULL GROUP BY d.category, j.status");
for (const r of ri) console.log("agg", JSON.stringify(r));
