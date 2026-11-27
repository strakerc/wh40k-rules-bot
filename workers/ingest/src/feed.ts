// Client for the JSON feed behind https://www.warhammer-community.com/en-gb/downloads/warhammer-40000/

export const FEED_URL = "https://www.warhammer-community.com/api/search/downloads/";
export const ASSET_BASE = "https://assets.warhammer-community.com/";

export interface FeedOptions {
  gameSystem: string;
  locale: string;
  language: string;
}

/** One downloadable file, normalised from the feed. */
export interface DownloadEntry {
  objectId: string;
  title: string;
  slug: string;
  category: string;
  file: string;
  fileSize: string | null;
  createdAt: string | null; // YYYY-MM-DD
  lastUpdated: string | null; // YYYY-MM-DD
  url: string;
}

interface RawHit {
  objectID?: unknown;
  title?: unknown;
  download_categories?: unknown;
  id?: {
    title?: unknown;
    slug?: unknown;
    created_at?: unknown;
    last_updated?: unknown;
    file?: unknown;
    file_size?: unknown;
  };
}

interface RawFeed {
  hits?: RawHit[];
  totalPages?: number;
  totalHits?: number;
}

/** The feed uses DD/MM/YYYY. Returns YYYY-MM-DD, or null if it can't be read. */
export function parseFeedDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function assetUrl(file: string): string {
  // Filenames can contain "&", "," and more. encodeURIComponent leaves !'()* alone,
  // and ")" would end a Markdown link in Discord, so encode those too.
  return ASSET_BASE + encodeURIComponent(file).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

export function parseFeed(raw: RawFeed): DownloadEntry[] {
  if (!raw || !Array.isArray(raw.hits)) {
    throw new Error("Downloads feed returned no hits array");
  }
  if (typeof raw.totalPages === "number" && raw.totalPages > 1) {
    // The site asks for 500 per page; if that is ever exceeded we need paging.
    throw new Error(`Downloads feed has ${raw.totalPages} pages; paging is not implemented`);
  }
  const entries: DownloadEntry[] = [];
  const seen = new Set<string>();
  for (const hit of raw.hits) {
    const objectId = typeof hit.objectID === "string" ? hit.objectID : null;
    const file = typeof hit.id?.file === "string" ? hit.id.file : null;
    if (!objectId || !file || seen.has(objectId)) continue;
    seen.add(objectId);
    const categories = Array.isArray(hit.download_categories) ? hit.download_categories : [];
    entries.push({
      objectId,
      title: String(hit.id?.title ?? hit.title ?? file),
      slug: String(hit.id?.slug ?? ""),
      category: typeof categories[0] === "string" ? categories[0] : "uncategorised",
      file,
      fileSize: typeof hit.id?.file_size === "string" ? hit.id.file_size : null,
      createdAt: parseFeedDate(hit.id?.created_at),
      lastUpdated: parseFeedDate(hit.id?.last_updated),
      url: assetUrl(file),
    });
  }
  return entries;
}

export async function fetchFeed(opts: FeedOptions, fetcher: typeof fetch = fetch): Promise<DownloadEntry[]> {
  const res = await fetcher(FEED_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      index: "downloads_v2",
      searchTerm: "",
      gameSystem: opts.gameSystem,
      language: opts.language,
      locale: opts.locale,
    }),
  });
  if (!res.ok) {
    throw new Error(`Downloads feed returned HTTP ${res.status}`);
  }
  return parseFeed((await res.json()) as RawFeed);
}
