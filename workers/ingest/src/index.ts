import { fetchFeed } from "./feed";
import { formatFailure, formatReport } from "./discord";
import { deliverPending } from "./notify";
import {
  claimMessage, loadDocuments, markNotified, markRemoved, markRestored, pendingRuns, releaseMessage, saveDocument, storePdf,
} from "./store";
import { runSync } from "./sync";
import { indexRange, type IndexMessage } from "./indexer";
import { indexDeps, markFailed, scheduleIndexing } from "./indexStore";

export interface Env {
  DB: D1Database;
  PDFS: R2Bucket;
  GAME_SYSTEM: string;
  LOCALE: string;
  LANGUAGE: string;
  MAX_DOWNLOADS_PER_RUN?: string;
  ADMIN_TOKEN?: string;
  DISCORD_WEBHOOK_URL?: string;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  INDEX_QUEUE: Queue<IndexMessage>;
}

function feedOptions(env: Env) {
  return { gameSystem: env.GAME_SYSTEM, locale: env.LOCALE, language: env.LANGUAGE };
}

const now = () => new Date().toISOString();

async function sync(env: Env) {
  const run = await env.DB.prepare("INSERT INTO sync_runs (started_at) VALUES (?1) RETURNING id")
    .bind(now())
    .first<{ id: number }>();
  const runId = run?.id ?? null;
  const maxDownloads = positiveInt(env.MAX_DOWNLOADS_PER_RUN, 20);

  let failure: unknown = null;
  let report: Awaited<ReturnType<typeof runSync>> | null = null;
  try {
    report = await runSync(
      {
        fetchFeed: () => fetchFeed(feedOptions(env)),
        loadDocuments: () => loadDocuments(env.DB),
        storePdf: (entry) => storePdf(env.PDFS, entry),
        saveDocument: (entry, stored) => saveDocument(env.DB, entry, stored, now()),
        markRemoved: (objectId) => markRemoved(env.DB, objectId, now()),
        markRestored: (objectId) => markRestored(env.DB, objectId),
      },
      { maxDownloads },
    );
  } catch (err) {
    failure = err;
  }

  // Only announce a failing file the first time, not on every run until it is fixed.
  const alreadyFailing = await previousErrorIds(env.DB, runId);
  const messages = report
    ? formatReport({ ...report, errors: report.errors.filter((e) => !alreadyFailing.has(e.objectId)) })
    : formatFailure(failure);
  // Save the messages with the run before posting, so a failed post is retried later.
  await env.DB.prepare(
    `UPDATE sync_runs SET finished_at = ?1, feed_count = ?2, added = ?3, changed = ?4, removed = ?5,
       errors = ?6, error = ?7, messages = ?8, notified_at = ?9 WHERE id = ?10`,
  )
    .bind(
      now(),
      report?.feedCount ?? null,
      report?.added.length ?? 0,
      report?.changed.length ?? 0,
      report?.removed.length ?? 0,
      JSON.stringify(report?.errors ?? []),
      failure ? (failure instanceof Error ? failure.message : String(failure)) : null,
      JSON.stringify(messages),
      messages.length ? null : now(),
      runId,
    )
    .run();

  let notifyError: string | null = null;
  if (env.DISCORD_WEBHOOK_URL) {
    try {
      await deliverPending(env.DISCORD_WEBHOOK_URL, {
        pendingRuns: () => pendingRuns(env.DB),
        claim: (id, i) => claimMessage(env.DB, id, i),
        release: (id, i) => releaseMessage(env.DB, id, i),
        markNotified: (id) => markNotified(env.DB, id),
      });
    } catch (err) {
      notifyError = err instanceof Error ? err.message : String(err);
    }
  }

  const summary = {
    event: "sync",
    runId,
    ok: !failure,
    error: failure ? String(failure instanceof Error ? failure.message : failure) : undefined,
    feedCount: report?.feedCount,
    added: report?.added.length,
    changed: report?.changed.length,
    restored: report?.restored.length,
    removed: report?.removed.length,
    deferred: report?.deferred,
    errors: report?.errors,
    notifyError,
  };
  // Index anything new, changed, failed or stalled. Runs even after a failed sync,
  // so documents stored earlier still get indexed.
  let queuedForIndexing: number | string = 0;
  try {
    queuedForIndexing = await scheduleIndexing(env);
  } catch (err) {
    queuedForIndexing = `error: ${err instanceof Error ? err.message : String(err)}`;
  }
  Object.assign(summary, { queuedForIndexing });
  if (failure || notifyError) console.error(JSON.stringify(summary));
  else console.log(JSON.stringify(summary));
  if (failure) throw failure;
  return summary;
}

export function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** Files that already failed in any run of the last week; they are not announced again. */
async function previousErrorIds(db: D1Database, runId: number | null): Promise<Set<string>> {
  const { results } = await db
    .prepare("SELECT errors FROM sync_runs WHERE id < ?1 AND started_at >= ?2 AND errors IS NOT NULL")
    .bind(runId ?? Number.MAX_SAFE_INTEGER, new Date(Date.now() - 7 * 86400_000).toISOString())
    .all<{ errors: string }>();
  const ids = new Set<string>();
  for (const r of results) {
    try {
      for (const e of JSON.parse(r.errors) as { objectId?: string }[]) if (e.objectId) ids.add(e.objectId);
    } catch {
      // ignore a malformed row
    }
  }
  return ids;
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

/** Constant-time check of the bearer token. Endpoints stay closed when no token is set. */
export async function authorised(header: string | null, token: string | undefined): Promise<boolean> {
  if (!token || !header) return false;
  const enc = new TextEncoder();
  // Hash both sides so the comparison is always over equal-length buffers.
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(header)),
    crypto.subtle.digest("SHA-256", enc.encode(`Bearer ${token}`)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

async function indexStatus(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT j.status, COUNT(*) AS documents, SUM(j.chunks) AS chunks FROM documents d
     JOIN index_jobs j ON j.object_id = d.object_id AND j.file = d.file
     WHERE d.removed_at IS NULL GROUP BY j.status`,
  ).all<{ status: string; documents: number; chunks: number }>();
  const failed = await env.DB.prepare(
    `SELECT d.title, j.attempts, j.error FROM index_jobs j JOIN documents d ON d.object_id = j.object_id
     WHERE j.status = 'failed' AND j.file = d.file AND d.removed_at IS NULL ORDER BY d.title`,
  ).all<{ title: string; attempts: number; error: string }>();
  return { byStatus: results, failed: failed.results };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(sync(env));
  },

  async queue(batch: MessageBatch<IndexMessage>, env: Env) {
    for (const msg of batch.messages) {
      const job = msg.body;
      try {
        const outcome = await indexRange(indexDeps(env), job);
        console.log(JSON.stringify({ event: "index", objectId: job.objectId, fromPage: job.fromPage, outcome }));
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        console.error(JSON.stringify({ event: "index", objectId: job.objectId, fromPage: job.fromPage, error }));
        // Our own retry count (index_jobs.attempts) drives retries from the next scheduled run.
        await markFailed(env.DB, job.objectId, job.file, error);
      }
      msg.ack();
    }
  },

  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === "/health") return Response.json({ ok: true });
    if (!["/check", "/sync", "/reindex", "/index-status"].includes(pathname)) return new Response("Not found", { status: 404 });
    if (!(await authorised(req.headers.get("authorization"), env.ADMIN_TOKEN))) {
      return new Response("Unauthorised", { status: 401 });
    }
    if ((pathname === "/sync" || pathname === "/reindex") && req.method !== "POST") return new Response("Use POST", { status: 405 });
    try {
      if (pathname === "/reindex") {
        // ?force=all rebuilds everything; ?force=<object id> rebuilds one document.
        const force = new URL(req.url).searchParams.get("force") ?? undefined;
        return Response.json({ queued: await scheduleIndexing(env, { force }) });
      }
      if (pathname === "/index-status") return Response.json(await indexStatus(env));
      return Response.json(pathname === "/check" ? await check(env) : await sync(env));
    } catch (err) {
      return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
    }
  },
} satisfies ExportedHandler<Env, IndexMessage>;
