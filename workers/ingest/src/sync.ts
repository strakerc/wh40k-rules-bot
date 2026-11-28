import { diffFeed } from "./diff";
import type { DownloadEntry } from "./feed";
import type { StoredDocument } from "./diff";
import type { SyncReport } from "./discord";

/** Storage and network operations the sync needs; swapped for fakes in tests. */
export interface SyncDeps {
  fetchFeed(): Promise<DownloadEntry[]>;
  loadDocuments(): Promise<StoredDocument[]>;
  /** Where this version's PDF is (or will be) kept. */
  preparePdf(entry: DownloadEntry): Promise<{ r2Key: string; sha256: string }>;
  saveDocument(entry: DownloadEntry, stored: { r2Key: string; sha256: string }): Promise<void>;
  markRemoved(objectId: string): Promise<void>;
  markRestored(objectId: string): Promise<void>;
}

export interface SyncOptions {
  /** Most new or changed documents to record in one run; the rest are picked up by the next run. */
  maxDownloads: number;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * One check of the downloads feed. A document that fails or is deferred is not
 * saved to D1, so the next run picks it up again.
 * Per-document failures are collected in report.errors and never abort the run.
 */
export async function runSync(deps: SyncDeps, opts: SyncOptions): Promise<SyncReport & { feedCount: number }> {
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
    restored: [],
    removed: [],
    errors: [],
    deferred: 0,
  };

  // Updates first: they matter more to players than brand-new files.
  const work: { entry: DownloadEntry; previousFile: string | null }[] = [
    ...changes.changed.map((c) => ({ entry: c.entry, previousFile: c.previous.file })),
    ...changes.added.map((entry) => ({ entry, previousFile: null })),
  ];
  const limit = Math.max(0, opts.maxDownloads);
  report.deferred = Math.max(0, work.length - limit);

  for (const { entry, previousFile } of work.slice(0, limit)) {
    try {
      const stored = await deps.preparePdf(entry);
      await deps.saveDocument(entry, stored);
      if (previousFile === null) report.added.push(entry);
      else report.changed.push({ entry, previousFile });
    } catch (err) {
      report.errors.push({ objectId: entry.objectId, title: entry.title, error: message(err) });
    }
  }
  for (const entry of changes.restored) {
    try {
      await deps.markRestored(entry.objectId);
      report.restored.push(entry);
    } catch (err) {
      report.errors.push({ objectId: entry.objectId, title: entry.title, error: message(err) });
    }
  }
  for (const doc of changes.removed) {
    try {
      await deps.markRemoved(doc.objectId);
      report.removed.push({ title: doc.title });
    } catch (err) {
      report.errors.push({ objectId: doc.objectId, title: doc.title, error: message(err) });
    }
  }
  return report;
}
