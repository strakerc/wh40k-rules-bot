// Splits extracted pages into searchable chunks, each under one rule or section heading.

import type { Line, PageText } from "./extract";
import { cleanHeading, cleanPdfText, isSubsection, sectionNumber } from "../../shared/heading";

export interface Chunk {
  id: string; // "<doc key>:<version token>:<page>:<n>", also the Vectorize id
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

/** A Core Rules section number, such as 16.01. */
const NUMBERED = /(?<![\d.])\d{2}\.\d{2}(?![\d.])/;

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

/** 32-bit FNV-1a, as 8 hex characters. Not for security; just a short, stable token. */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Feed ids look like "entry::<uuid>::english"; the uuid alone identifies the document. */
export function docKey(docId: string): string {
  const m = /^entry::([0-9a-f-]{36})::[a-z]+$/i.exec(docId);
  if (m) return m[1]!;
  return docId.length <= 36 ? docId : shortHash(docId) + shortHash(docId + "#");
}

/**
 * Chunk ids carry a token of the PDF filename, so two versions of a document
 * never share an id: a late job for an old version can't overwrite the new one.
 */
export function chunkId(docId: string, docVersion: string, page: number, n: number): string {
  const id = `${docKey(docId)}:${shortHash(docVersion)}:${page}:${n}`;
  if (utf8Length(id) > MAX_ID_BYTES) throw new Error(`Chunk id too long for Vectorize: ${id}`);
  return id;
}

/**
 * The heading for a run of heading lines, as citations show it. A chapter title set larger above a numbered
 * section is dropped ("SHOOTING" over "VISIBILITY 06.01"). An unnumbered subsection takes the number of the section
 * it is in, so "STARTING\u0008AN\u0008ACTION" under 16.01 is cited as "16.01 Starting an Action".
 */
export function nextHeading(lines: Line[], section: string | null): string | null {
  const numbered = lines.findIndex((l) => NUMBERED.test(l.text));
  const own = numbered > 0 && lines.slice(0, numbered).every((l) => l.size > lines[numbered]!.size) ? lines.slice(numbered) : lines;
  const raw = own.map((l) => l.text).join(" ");
  const clean = cleanHeading(raw);
  if (!clean || sectionNumber(clean) || !section || !isSubsection(raw, clean)) return clean;
  return cleanHeading(`${section} ${clean}`);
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
  let heading = cleanHeading(carryHeading);
  // The heading in force alone decides the section number a subsection takes, so a document split across jobs
  // gets the same headings as one chunked in a single run.
  const setHeading = (lines: Line[]) => {
    heading = nextHeading(lines, sectionNumber(heading));
  };

  for (const { page, lines } of pages) {
    let n = 0;
    let buf: string[] = [];
    let bufLen = 0;
    let pendingHeading: Line[] = [];

    const emit = () => {
      const text = buf.join("\n").trim();
      // Keep a short body when it sits under a heading (a one-line stratagem), but drop
      // stray fragments such as page numbers and footers.
      const hasWords = letters(text).length >= 3;
      if (hasWords && (text.length >= opts.minChars || heading !== null)) {
        chunks.push({ id: chunkId(docId, docVersion, page, n), docId, page, heading, text, docVersion });
        n++;
      }
      buf = [];
      bufLen = 0;
    };

    for (const line of lines) {
      if (isHeading(line, body)) {
        if (!pendingHeading.length) emit();
        pendingHeading.push(line);
        continue;
      }
      if (pendingHeading.length) {
        // Consecutive heading lines are one heading set over two lines.
        setHeading(pendingHeading);
        pendingHeading = [];
      }
      const text = cleanPdfText(line.text);
      if (!text) continue;
      if (bufLen + text.length > opts.maxChars && buf.length) emit();
      buf.push(text);
      bufLen += text.length + 1;
    }
    if (pendingHeading.length) {
      // A heading at the foot of a page introduces the next page's text.
      emit();
      setHeading(pendingHeading);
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
