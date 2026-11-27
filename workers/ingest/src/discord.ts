import type { DownloadEntry } from "./feed";

export interface SyncReport {
  added: DownloadEntry[];
  changed: { entry: DownloadEntry; previousFile: string }[];
  restored: DownloadEntry[];
  removed: { title: string }[];
  errors: { objectId: string; title: string; error: string }[];
  /** Files waiting for a later run because of the per-run download cap. */
  deferred: number;
}

export const MAX_CONTENT = 2000; // Discord message limit
const MAX_LINE = 300;

/** Stops a title from breaking out of Markdown link text or formatting. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\[\]()*_~`|>#@<]/g, (c) => "\\" + c);
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

function line(e: DownloadEntry): string {
  const date = e.lastUpdated ? ` (updated ${e.lastUpdated})` : "";
  const title = clip(escapeMarkdown(e.title), MAX_LINE);
  const linked = `- [${title}](${e.url})${date}`;
  // A link that would not fit is dropped rather than cut, since a cut URL is wrong.
  return linked.length <= MAX_CONTENT - 100 ? linked : `- ${title}${date}`;
}

/**
 * Builds the Discord messages for a sync. Links point to Games Workshop's own
 * download, we never attach the PDF. Returns [] when there is nothing to say.
 */
export function formatReport(report: SyncReport): string[] {
  const lines: string[] = [];
  if (report.changed.length) lines.push("**Updated**", ...report.changed.map((c) => line(c.entry)));
  if (report.added.length) lines.push("**New**", ...report.added.map(line));
  if (report.restored.length) lines.push("**Back on the downloads page**", ...report.restored.map(line));
  if (report.removed.length) {
    lines.push("**Removed from the downloads page**", ...report.removed.map((r) => `- ${clip(escapeMarkdown(r.title), MAX_LINE)}`));
  }
  if (report.deferred) lines.push(`_${report.deferred} more file(s) will be fetched on the next run._`);
  if (report.errors.length) {
    lines.push(
      `⚠️ **${report.errors.length} file(s) could not be fetched** and will be retried:`,
      ...report.errors.map((e) => `- ${clip(escapeMarkdown(e.title), MAX_LINE)}: ${clip(escapeMarkdown(e.error), 200)}`),
    );
  }
  if (!lines.length) return [];
  return pack("📜 **Warhammer 40,000 rules downloads changed**", lines);
}

export function formatFailure(err: unknown): string[] {
  const msg = err instanceof Error ? err.message : String(err);
  return [`⚠️ **The rules check failed** and will try again on the next run: ${clip(escapeMarkdown(msg), 1500)}`];
}

/** Packs lines into as few messages as fit, never splitting a line. */
function pack(header: string, lines: string[]): string[] {
  const messages: string[] = [];
  let current = header;
  for (const l of lines) {
    const next = current ? current + "\n" + l : l;
    if (next.length > MAX_CONTENT) {
      messages.push(current);
      current = l;
    } else {
      current = next;
    }
  }
  if (current) messages.push(current);
  return messages;
}

export interface PostOptions {
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

/** Posts one message, waiting out Discord's rate limit (HTTP 429) a few times. */
export async function postMessage(webhookUrl: string, content: string, opts: PostOptions = {}): Promise<void> {
  const fetcher = opts.fetcher ?? fetch;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const maxRetries = opts.maxRetries ?? 3;
  for (let attempt = 0; ; attempt++) {
    const res = await fetcher(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Don't let rule text ping anyone.
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    });
    if (res.ok) return;
    if (res.status === 429 && attempt < maxRetries) {
      const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
      const raw = Number(body.retry_after ?? res.headers.get("retry-after"));
      const seconds = Number.isFinite(raw) ? raw : 1;
      await sleep(Math.min(Math.max(seconds, 0.5), 30) * 1000);
      continue;
    }
    throw new Error(`Discord webhook returned HTTP ${res.status}`);
  }
}
