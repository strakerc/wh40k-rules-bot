import { diffFeed } from "./diff";
import type { DownloadEntry } from "./feed";
import type { StoredDocument } from "./diff";
import type { SyncReport } from "./discord";

/** Storage and network operations the sync needs; swapped for fakes in tests. */
export interface SyncDeps {
  fetchFeed(): Promise<DownloadEntry[]>;
  loadDocuments(): Promise<StoredDocument[]>;
  storePdf(entry: DownloadEntry): Promise<{ r2Key: string; sha256: string }>;
  saveDocument(entry: DownloadEntry, stored: { r2Key: string; sha256: string }): Promise<void>;
  markRemoved(objectId: string): Promise<void>;
}

/**
 * One daily check. A document is only saved to D1 after its PDF is safely in
 * R2, so a failed download is simply retried on the next run.
 */
export async function runSync(deps: SyncDeps): Promise<SyncReport & { feedCount: number }> {
  const feed = await deps.fetchFeed();
  if (feed.length === 0) {
    // An empty feed almost certainly means the site changed, not that every rule was deleted.
    throw new Error("Downloads feed is empty; refusing to mark everything removed");
  }
  const changes = diffFeed(feed, await deps.loadDocuments());
  const report: SyncReport & { feedCount: number } = {
    feedCount: feed.length,
    added: [],
    changed: [],
    removed: [],
    errors: [],
  };

  const work: { entry: DownloadEntry; previousFile: string | null }[] = [
    ...changes.added.map((entry) => ({ entry, previousFile: null })),
    ...changes.changed.map((c) => ({ entry: c.entry, previousFile: c.previous.file })),
  ];
  for (const { entry, previousFile } of work) {
    try {
      const stored = await deps.storePdf(entry);
      await deps.saveDocument(entry, stored);
      if (previousFile === null) report.added.push(entry);
      else report.changed.push({ entry, previousFile });
    } catch (err) {
      report.errors.push({ title: entry.title, error: err instanceof Error ? err.message : String(err) });
    }
  }
  for (const doc of changes.removed) {
    await deps.markRemoved(doc.objectId);
    report.removed.push({ title: doc.title });
  }
  return report;
}
