import type { DownloadEntry } from "./feed";
import type { StoredDocument } from "./diff";

export function r2KeyFor(entry: DownloadEntry): string {
  return `pdfs/${entry.objectId.replace(/[^A-Za-z0-9_-]/g, "_")}/${entry.file}`;
}

export async function loadDocuments(db: D1Database): Promise<StoredDocument[]> {
  const { results } = await db
    // Only the GW downloads (ids "entry::..."). Other sources (Rapid Ingress, Wahapedia,
    // written by indexing/) share the table but aren't in the feed, so they must never look "removed".
    .prepare("SELECT object_id, title, file, last_updated, removed_at FROM documents WHERE object_id LIKE 'entry::%'")
    .all<{ object_id: string; title: string; file: string; last_updated: string | null; removed_at: string | null }>();
  return results.map((r) => ({
    objectId: r.object_id,
    title: r.title,
    file: r.file,
    lastUpdated: r.last_updated,
    removedAt: r.removed_at,
  }));
}

/**
 * Checks a new PDF version is downloadable (a HEAD request, so no body) and says where
 * it will live. The Worker doesn't download PDFs: hashing a 40 MB faction pack would
 * blow the free plan's 10 ms CPU limit. The indexing workflow (indexing/) downloads
 * each version, archives it in R2 under this key and fills in sha256, which stays
 * empty until then. A failed check keeps the document out of D1, so it is reported
 * and retried next run.
 */
export async function preparePdf(entry: DownloadEntry, fetcher: typeof fetch = fetch): Promise<{ r2Key: string; sha256: string }> {
  const res = await fetcher(entry.url, { method: "HEAD" });
  if (!res.ok) throw new Error(`PDF download returned HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (/html/i.test(type)) throw new Error("Download link serves a web page, not a PDF");
  return { r2Key: r2KeyFor(entry), sha256: "" };
}

export async function saveDocument(
  db: D1Database,
  entry: DownloadEntry,
  stored: { r2Key: string; sha256: string },
  now: string,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO documents (object_id, title, slug, category, file, url, file_size, created_at, last_updated, r2_key, sha256, fetched_at, removed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?12, ?6, ?7, ?8, ?9, ?10, ?11, NULL)
         ON CONFLICT (object_id) DO UPDATE SET
           title = excluded.title, slug = excluded.slug, category = excluded.category, file = excluded.file, url = excluded.url,
           file_size = excluded.file_size, created_at = excluded.created_at, last_updated = excluded.last_updated,
           r2_key = excluded.r2_key, sha256 = excluded.sha256, fetched_at = excluded.fetched_at, removed_at = NULL`,
      )
      .bind(
        entry.objectId, entry.title, entry.slug, entry.category, entry.file, entry.fileSize,
        entry.createdAt, entry.lastUpdated, stored.r2Key, stored.sha256, now, entry.url,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO document_versions (object_id, file, last_updated, r2_key, sha256, fetched_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .bind(entry.objectId, entry.file, entry.lastUpdated, stored.r2Key, stored.sha256, now),
  ]);
}

export async function markRemoved(db: D1Database, objectId: string, now: string): Promise<void> {
  await db.prepare("UPDATE documents SET removed_at = ?1 WHERE object_id = ?2").bind(now, objectId).run();
}

export async function markRestored(db: D1Database, objectId: string): Promise<void> {
  await db.prepare("UPDATE documents SET removed_at = NULL WHERE object_id = ?1").bind(objectId).run();
}

/** Runs from the last week whose Discord messages have not all been delivered. */
export async function pendingRuns(db: D1Database): Promise<{ id: number; messages: string[]; sent: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT id, messages, messages_sent FROM sync_runs
       WHERE notified_at IS NULL AND messages IS NOT NULL AND started_at >= ?1
       ORDER BY id`,
    )
    .bind(new Date(Date.now() - 7 * 86400_000).toISOString())
    .all<{ id: number; messages: string; messages_sent: number }>();
  return results.map((r) => ({ id: r.id, messages: JSON.parse(r.messages) as string[], sent: r.messages_sent }));
}

/** Claims message number `from` of a run; false if another run already took it. */
export async function claimMessage(db: D1Database, runId: number, from: number): Promise<boolean> {
  const r = await db
    .prepare("UPDATE sync_runs SET messages_sent = ?1 WHERE id = ?2 AND messages_sent = ?3 AND notified_at IS NULL")
    .bind(from + 1, runId, from)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/** Gives a claimed message back after a failed post, so the next run sends it. */
export async function releaseMessage(db: D1Database, runId: number, from: number): Promise<void> {
  await db
    .prepare("UPDATE sync_runs SET messages_sent = ?1 WHERE id = ?2 AND messages_sent = ?3")
    .bind(from, runId, from + 1)
    .run();
}

export async function markNotified(db: D1Database, runId: number): Promise<void> {
  await db.prepare("UPDATE sync_runs SET notified_at = ?1 WHERE id = ?2").bind(new Date().toISOString(), runId).run();
}
