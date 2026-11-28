// Temporary probe: per faction-pack document, how many chunks sit under FAQ/errata-like headings. Counts only.
import { Cloudflare } from "./cloudflare";
const cf = new Cloudflare({ apiToken: process.env.CLOUDFLARE_API_TOKEN!, accountId: process.env.CLOUDFLARE_ACCOUNT_ID!, databaseId: process.env.D1_DATABASE_ID!, vectorizeIndex: "", bucket: "" });
const rows = await cf.query<{ title: string; category: string; n: number; faq: number; errata: number; updates: number; pages: number }>(
  `SELECT d.title, d.category, COUNT(c.id) n,
     SUM(CASE WHEN c.heading LIKE '%FAQ%' OR c.heading LIKE '%question%' OR c.text LIKE 'Q:%' OR c.text LIKE '%' || char(10) || 'Q:%' THEN 1 ELSE 0 END) faq,
     SUM(CASE WHEN c.heading LIKE '%errata%' OR c.text LIKE '%errata%' THEN 1 ELSE 0 END) errata,
     SUM(CASE WHEN c.heading LIKE '%update%' OR c.heading LIKE '%change%' OR c.heading LIKE '%amend%' THEN 1 ELSE 0 END) updates,
     MAX(c.page) pages
   FROM documents d JOIN chunks c ON c.doc_id = d.object_id AND c.doc_version = d.file
   WHERE d.removed_at IS NULL AND d.category != 'rapid-ingress' GROUP BY d.object_id ORDER BY d.category, d.title`);
for (const r of rows) console.log(`row | ${r.category} | ${r.title} | chunks ${r.n} | pages ${r.pages} | faq ${r.faq} | errata ${r.errata} | update-headings ${r.updates}`);
const fs = await cf.query<{ title: string; file_size: string; last_updated: string }>("SELECT title, file_size, last_updated FROM documents WHERE removed_at IS NULL AND category = 'faction-packs' ORDER BY title");
for (const r of fs) console.log(`meta | ${r.title} | ${r.file_size} | ${r.last_updated}`);
