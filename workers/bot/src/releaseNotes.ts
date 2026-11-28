// What a merged change says members will notice. Shared by the Worker and scripts/release-notes.ts
// (which runs in plain Node, so this file imports nothing).

/** One merged pull request, as bundled into the Worker by the deploy workflow. */
export interface ReleaseItem {
  number: number;
  mergedAt: string;
  /** The PR's "What will members notice?" section: the only text the announcer reads. */
  note: string;
}

export interface ReleaseNotesFile {
  items: ReleaseItem[];
}

export const NOTE_HEADING = "What will members notice?";
const SILENT = new Set(["nothing", "none", "n/a"]);
export const MAX_NOTE_CHARS = 800;

/**
 * The text under the "What will members notice?" heading of a PR body, without HTML comments.
 * null when the section is missing, empty, or says only "Nothing"/"None": those changes are not announced.
 */
export function extractNote(body: string | null | undefined): string | null {
  if (!body) return null;
  const lines = body.replace(/<!--[\s\S]*?(-->|$)/g, "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#+\s*/, "").trim().toLowerCase() === NOTE_HEADING.toLowerCase());
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,6}\s/.test(l) || /^-{3,}\s*$/.test(l));
  const note = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  if (!note || isSilent(note)) return null;
  return note.length > MAX_NOTE_CHARS ? note.slice(0, MAX_NOTE_CHARS) : note;
}

export function isSilent(note: string): boolean {
  return SILENT.has(note.replace(/[*_`~>.!\s]/g, "").toLowerCase());
}
