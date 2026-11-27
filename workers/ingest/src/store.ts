import type { DownloadEntry } from "./feed";
import type { StoredDocument } from "./diff";

export function r2KeyFor(entry: DownloadEntry): string {
  return `pdfs/${entry.objectId.replace(/[^A-Za-z0-9_-]/g, "_")}/${entry.file}`;
}

export async function loadDocuments(db: D1Database): Promise<StoredDocument[]> {
  const { results } = await db
    .prepare("SELECT object_id, title, file, last_updated, removed_at FROM documents")
    .all<{ object_id: string; title: string; file: string; last_updated: string | null; removed_at: string | null }>();
  return results.map((r) => ({
    objectId: r.object_id,
    title: r.title,
    file: r.file,
    lastUpdated: r.last_updated,
    removedAt: r.removed_at,
  }));
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", data));
}

/**
 * Streams one PDF into R2 (faction packs reach ~40 MB, so it is never held in
 * memory when the size is known) while hashing it, then checks it is a PDF.
 */
export async function storePdf(
  bucket: R2Bucket,
  entry: DownloadEntry,
  fetcher: typeof fetch = fetch,
): Promise<{ r2Key: string; sha256: string; bytes: number }> {
  const res = await fetcher(entry.url);
  if (!res.ok) throw new Error(`PDF download returned HTTP ${res.status}`);
  const r2Key = r2KeyFor(entry);
  const options: R2PutOptions = {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { objectId: entry.objectId, lastUpdated: entry.lastUpdated ?? "" },
  };
  const length = Number(res.headers.get("content-length"));

  let sha256: string;
  let bytes: number;
  if (res.body && Number.isSafeInteger(length) && length > 0) {
    const [toR2, toHash] = res.body.tee();
    const digest = new crypto.DigestStream("SHA-256");
    const fixed = new FixedLengthStream(length);
    const [, , digestBytes] = await Promise.all([
      toR2.pipeTo(fixed.writable),
      bucket.put(r2Key, fixed.readable, options),
      toHash.pipeTo(digest).then(() => digest.digest),
    ]);
    sha256 = toHex(digestBytes);
    bytes = length;
  } else {
    const data = await res.arrayBuffer();
    await bucket.put(r2Key, data, options);
    sha256 = await sha256Hex(data);
    bytes = data.byteLength;
  }

  const head = await bucket.get(r2Key, { range: { offset: 0, length: 5 } });
  if (!head || (await head.text()) !== "%PDF-") {
    await bucket.delete(r2Key);
    throw new Error("Downloaded file is not a PDF");
  }
  return { r2Key, sha256, bytes };
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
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

export async function markSent(db: D1Database, runId: number, sent: number, done: boolean): Promise<void> {
  await db
    .prepare("UPDATE sync_runs SET messages_sent = ?1, notified_at = CASE WHEN ?2 THEN ?3 ELSE NULL END WHERE id = ?4")
    .bind(sent, done ? 1 : 0, new Date().toISOString(), runId)
    .run();
}
