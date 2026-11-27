import type { DownloadEntry } from "./feed";

export interface SyncReport {
  added: DownloadEntry[];
  changed: { entry: DownloadEntry; previousFile: string }[];
  removed: { title: string }[];
  errors: { title: string; error: string }[];
}

const MAX_CONTENT = 2000; // Discord message limit

function line(e: DownloadEntry): string {
  const date = e.lastUpdated ? ` (updated ${e.lastUpdated})` : "";
  return `- [${e.title}](${e.url})${date}`;
}

/**
 * Builds the Discord messages for a sync. Links point to Games Workshop's own
 * download, we never attach the PDF. Returns [] when nothing changed.
 */
export function formatReport(report: SyncReport): string[] {
  const sections: string[] = [];
  if (report.changed.length) sections.push("**Updated**", ...report.changed.map((c) => line(c.entry)));
  if (report.added.length) sections.push("**New**", ...report.added.map(line));
  if (report.removed.length) sections.push("**Removed from the downloads page**", ...report.removed.map((r) => `- ${r.title}`));
  if (!sections.length) return [];

  const header = "📜 **Warhammer 40,000 rules downloads changed**";
  const messages: string[] = [];
  let current = header;
  for (const s of sections) {
    if (current.length + 1 + s.length > MAX_CONTENT) {
      messages.push(current);
      current = s;
    } else {
      current += "\n" + s;
    }
  }
  messages.push(current);
  return messages;
}

export async function postToDiscord(webhookUrl: string, messages: string[], fetcher: typeof fetch = fetch): Promise<void> {
  for (const content of messages) {
    const res = await fetcher(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Don't let rule text ping anyone.
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    });
    if (!res.ok) throw new Error(`Discord webhook returned HTTP ${res.status}`);
  }
}
