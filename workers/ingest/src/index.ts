import { fetchFeed } from "./feed";
import { formatReport, postToDiscord } from "./discord";
import { loadDocuments, markRemoved, saveDocument, storePdf } from "./store";
import { runSync } from "./sync";

export interface Env {
  DB: D1Database;
  PDFS: R2Bucket;
  GAME_SYSTEM: string;
  LOCALE: string;
  LANGUAGE: string;
  ADMIN_TOKEN?: string;
  DISCORD_WEBHOOK_URL?: string;
}

function feedOptions(env: Env) {
  return { gameSystem: env.GAME_SYSTEM, locale: env.LOCALE, language: env.LANGUAGE };
}

async function sync(env: Env) {
  const startedAt = new Date().toISOString();
  const run = await env.DB.prepare("INSERT INTO sync_runs (started_at) VALUES (?1) RETURNING id")
    .bind(startedAt)
    .first<{ id: number }>();
  const now = () => new Date().toISOString();

  const report = await runSync({
    fetchFeed: () => fetchFeed(feedOptions(env)),
    loadDocuments: () => loadDocuments(env.DB),
    storePdf: (entry) => storePdf(env.PDFS, entry),
    saveDocument: (entry, stored) => saveDocument(env.DB, entry, stored, now()),
    markRemoved: (objectId) => markRemoved(env.DB, objectId, now()),
  });

  await env.DB.prepare(
    "UPDATE sync_runs SET finished_at = ?1, feed_count = ?2, added = ?3, changed = ?4, removed = ?5, errors = ?6 WHERE id = ?7",
  )
    .bind(now(), report.feedCount, report.added.length, report.changed.length, report.removed.length,
      JSON.stringify(report.errors), run?.id ?? null)
    .run();

  if (env.DISCORD_WEBHOOK_URL) {
    const messages = formatReport(report);
    if (messages.length) await postToDiscord(env.DISCORD_WEBHOOK_URL, messages);
  }
  console.log(JSON.stringify({ event: "sync", feedCount: report.feedCount, added: report.added.length,
    changed: report.changed.length, removed: report.removed.length, errors: report.errors }));
  return report;
}

/** Read-only probe: can this Worker reach the feed and a PDF from Cloudflare's network? */
async function check(env: Env) {
  const feed = await fetchFeed(feedOptions(env));
  const smallest = [...feed].sort((a, b) => sizeInBytes(a.fileSize) - sizeInBytes(b.fileSize))[0];
  let pdf: Record<string, unknown> | null = null;
  if (smallest) {
    const res = await fetch(smallest.url, { method: "HEAD" });
    pdf = { title: smallest.title, status: res.status, contentType: res.headers.get("content-type"),
      lastModified: res.headers.get("last-modified") };
  }
  return { feedCount: feed.length, categories: countBy(feed.map((e) => e.category)), pdf };
}

function sizeInBytes(size: string | null): number {
  const m = size && /^([\d,.]+)\s*(KB|MB|GB)$/i.exec(size);
  if (!m) return Number.MAX_SAFE_INTEGER;
  const n = Number(m[1]!.replace(/,/g, ""));
  return n * ({ KB: 1e3, MB: 1e6, GB: 1e9 } as Record<string, number>)[m[2]!.toUpperCase()]!;
}

function countBy(values: string[]): Record<string, number> {
  return values.reduce<Record<string, number>>((acc, v) => ((acc[v] = (acc[v] ?? 0) + 1), acc), {});
}

function authorised(req: Request, env: Env): boolean {
  return !!env.ADMIN_TOKEN && req.headers.get("authorization") === `Bearer ${env.ADMIN_TOKEN}`;
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(sync(env));
  },

  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === "/health") return Response.json({ ok: true });
    if (pathname !== "/check" && pathname !== "/sync") return new Response("Not found", { status: 404 });
    if (!authorised(req, env)) return new Response("Unauthorised", { status: 401 });
    if (pathname === "/sync" && req.method !== "POST") return new Response("Use POST", { status: 405 });
    try {
      return Response.json(pathname === "/check" ? await check(env) : await sync(env));
    } catch (err) {
      return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
    }
  },
} satisfies ExportedHandler<Env>;
