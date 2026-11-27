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
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Downloads one PDF into R2 and returns its key and hash. */
export async function storePdf(
  bucket: R2Bucket,
  entry: DownloadEntry,
  fetcher: typeof fetch = fetch,
): Promise<{ r2Key: string; sha256: string; bytes: number }> {
  const res = await fetcher(entry.url);
  if (!res.ok) throw new Error(`PDF download returned HTTP ${res.status}`);
  const data = await res.arrayBuffer();
  const head = new Uint8Array(data.slice(0, 5));
  if (String.fromCharCode(...head) !== "%PDF-") throw new Error("Downloaded file is not a PDF");
  const sha256 = await sha256Hex(data);
  const r2Key = r2KeyFor(entry);
  await bucket.put(r2Key, data, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { objectId: entry.objectId, title: entry.title, lastUpdated: entry.lastUpdated ?? "", sha256 },
  });
  return { r2Key, sha256, bytes: data.byteLength };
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
