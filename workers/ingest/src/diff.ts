import type { DownloadEntry } from "./feed";

/** What we already have stored for a document. */
export interface StoredDocument {
  objectId: string;
  title: string;
  file: string;
  lastUpdated: string | null;
  removedAt: string | null;
}

export interface FeedChanges {
  added: DownloadEntry[];
  changed: { entry: DownloadEntry; previous: StoredDocument }[];
  removed: StoredDocument[];
  unchanged: number;
}

/**
 * A document has changed when the feed lists a different PDF filename for it.
 * Games Workshop gives every new upload a new filename, so this is reliable,
 * and a bumped "last updated" date with the same file is not a new version.
 */
export function diffFeed(feed: DownloadEntry[], stored: StoredDocument[]): FeedChanges {
  const byId = new Map(stored.map((d) => [d.objectId, d]));
  const inFeed = new Set<string>();
  const out: FeedChanges = { added: [], changed: [], removed: [], unchanged: 0 };

  for (const entry of feed) {
    inFeed.add(entry.objectId);
    const prev = byId.get(entry.objectId);
    if (!prev) out.added.push(entry);
    else if (prev.file !== entry.file || prev.removedAt) out.changed.push({ entry, previous: prev });
    else out.unchanged++;
  }
  for (const doc of stored) {
    if (!inFeed.has(doc.objectId) && !doc.removedAt) out.removed.push(doc);
  }
  return out;
}
