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

const PDF_MAGIC = "%PDF-";

/**
 * Streams one PDF into R2 while hashing it. Faction packs reach ~40 MB, so when
 * the size is known the file passes through in chunks and is never held whole.
 * The first bytes are checked before anything is written, so an error page
 * served with HTTP 200 can never overwrite a good copy.
 */
export async function storePdf(
  bucket: R2Bucket,
  entry: DownloadEntry,
  fetcher: typeof fetch = fetch,
): Promise<{ r2Key: string; sha256: string; bytes: number }> {
  const res = await fetcher(entry.url);
  if (!res.ok) throw new Error(`PDF download returned HTTP ${res.status}`);
  if (!res.body) throw new Error("PDF download had no body");
  const r2Key = r2KeyFor(entry);
  const options: R2PutOptions = {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { objectId: entry.objectId, title: entry.title, lastUpdated: entry.lastUpdated ?? "" },
  };

  const body = await requirePdfHeader(res.body);
  // Content-Length only matches the bytes we read when the body is not compressed.
  const encoding = (res.headers.get("content-encoding") ?? "identity").toLowerCase();
  const length = Number(res.headers.get("content-length"));
  const streamable = encoding === "identity" && Number.isSafeInteger(length) && length > 0;

  if (!streamable) {
    const data = await new Response(body).arrayBuffer();
    await bucket.put(r2Key, data, options);
    return { r2Key, sha256: await sha256Hex(data), bytes: data.byteLength };
  }

  // One stream with natural backpressure: each chunk is hashed, then handed to R2.
  const digest = new crypto.DigestStream("SHA-256");
  const digestWriter = digest.getWriter();
  const hashing = new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      await digestWriter.write(chunk);
      controller.enqueue(chunk);
    },
    async flush() {
      await digestWriter.close();
    },
  });
  const fixed = new FixedLengthStream(length);
  await Promise.all([body.pipeThrough(hashing).pipeTo(fixed.writable), bucket.put(r2Key, fixed.readable, options)]);
  return { r2Key, sha256: toHex(await digest.digest), bytes: length };
}

/** Reads just enough to check the PDF signature, then returns a stream of the whole body. */
export async function requirePdfHeader(source: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
  const reader = source.getReader();
  const head: Uint8Array[] = [];
  let size = 0;
  while (size < PDF_MAGIC.length) {
    const { done, value } = await reader.read();
    if (done) break;
    head.push(value);
    size += value.byteLength;
  }
  const first = new Uint8Array(Math.min(size, PDF_MAGIC.length));
  let offset = 0;
  for (const chunk of head) {
    if (offset >= first.length) break;
    first.set(chunk.subarray(0, first.length - offset), offset);
    offset += Math.min(chunk.byteLength, first.length - offset);
  }
  if (String.fromCharCode(...first) !== PDF_MAGIC) {
    await reader.cancel();
    throw new Error("Downloaded file is not a PDF");
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of head) controller.enqueue(chunk);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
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
