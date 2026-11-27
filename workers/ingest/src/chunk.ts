// Splits extracted pages into searchable chunks, each under one rule or section heading.

import type { Line, PageText } from "./extract";

export interface Chunk {
  id: string; // "<doc_id>:<page>:<n>", also the Vectorize id
  docId: string;
  page: number;
  heading: string | null;
  text: string;
  docVersion: string;
}

export interface ChunkOptions {
  /** Most characters of body text in one chunk; longer sections are split at line breaks. */
  maxChars: number;
  /** Chunks shorter than this (page numbers, stray footers) are dropped. */
  minChars: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { maxChars: 1500, minChars: 40 };

/** Vectorize ids are limited to 64 bytes. */
export const MAX_ID_BYTES = 64;

/**
 * The typical body-text size: the size that covers the most characters.
 * Computed over a sample of pages so a long document is judged consistently.
 */
export function bodySize(pages: PageText[]): number {
  const weight = new Map<number, number>();
  for (const p of pages) for (const l of p.lines) weight.set(l.size, (weight.get(l.size) ?? 0) + l.text.length);
  let best = 0;
  let bestWeight = -1;
  for (const [size, w] of weight) if (w > bestWeight || (w === bestWeight && size < best)) [best, bestWeight] = [size, w];
  return best;
}

const letters = (s: string) => s.replace(/[^A-Za-z]/g, "");

/**
 * A heading is a short line set noticeably larger than body text, or an
 * all-capitals line a little larger than body text (GW sets rule names that way).
 */
export function isHeading(line: Line, body: number): boolean {
  const text = line.text;
  if (text.length > 90 || letters(text).length < 3) return false;
  if (/^[\d\s.,-]+$/.test(text)) return false;
  if (body > 0 && line.size >= body * 1.25) return true;
  const l = letters(text);
  const upper = l.replace(/[^A-Z]/g, "").length;
  return body > 0 && line.size >= body * 1.08 && upper / l.length >= 0.8 && !/[.:]$/.test(text);
}

function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

export function chunkId(docId: string, page: number, n: number): string {
  const id = `${docId}:${page}:${n}`;
  if (utf8Length(id) > MAX_ID_BYTES) throw new Error(`Chunk id too long for Vectorize: ${id}`);
  return id;
}

/** Normalises spacing and caps the length of a heading used in citations. */
export function tidyHeading(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 120 ? clean.slice(0, 119) + "…" : clean;
}

/**
 * Chunks a run of pages. `carryHeading` is the heading in force at the end of
 * the previous page, so a section that continues over a page keeps its name.
 * Returns the chunks and the heading in force at the end of the last page.
 */
export function chunkPages(
  docId: string,
  docVersion: string,
  pages: PageText[],
  body: number,
  carryHeading: string | null,
  opts: ChunkOptions = DEFAULT_CHUNK_OPTIONS,
): { chunks: Chunk[]; lastHeading: string | null } {
  const chunks: Chunk[] = [];
  let heading = carryHeading;

  for (const { page, lines } of pages) {
    let n = 0;
    let buf: string[] = [];
    let bufLen = 0;
    let pendingHeading: string[] = [];

    const emit = () => {
      const text = buf.join("\n").trim();
      if (text.length >= opts.minChars) {
        chunks.push({ id: chunkId(docId, page, n), docId, page, heading, text, docVersion });
        n++;
      }
      buf = [];
      bufLen = 0;
    };

    for (const line of lines) {
      if (isHeading(line, body)) {
        if (!pendingHeading.length) emit();
        pendingHeading.push(line.text);
        continue;
      }
      if (pendingHeading.length) {
        // Consecutive heading lines are one heading set over two lines.
        heading = tidyHeading(pendingHeading.join(" "));
        pendingHeading = [];
      }
      if (bufLen + line.text.length > opts.maxChars && buf.length) emit();
      buf.push(line.text);
      bufLen += line.text.length + 1;
    }
    if (pendingHeading.length) {
      // A heading at the foot of a page introduces the next page's text.
      emit();
      heading = tidyHeading(pendingHeading.join(" "));
    } else {
      emit();
    }
  }
  return { chunks, lastHeading: heading };
}

/** The text we embed: document and heading give the vector its context. */
export function embeddingText(docTitle: string, chunk: Chunk): string {
  return [docTitle, chunk.heading, chunk.text].filter(Boolean).join("\n");
}
