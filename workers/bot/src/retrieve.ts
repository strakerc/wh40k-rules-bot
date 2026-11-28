// Finds the rules text and community notes relevant to a question.

import { Glossary, type TermHit } from "./glossary";
import type { CorrectionRow, Store } from "./store";

export const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";

export interface Search {
  embed(text: string): Promise<number[]>;
  queryRules(vector: number[], topK: number): Promise<{ id: string; score: number }[]>;
  queryNotes(vector: number[], topK: number): Promise<{ id: string; score: number }[]>;
  upsertNote(id: number, vector: number[]): Promise<void>;
  deleteNote(id: number): Promise<void>;
}

export interface Source {
  key: string; // "S1"
  chunkId: string;
  docId: string;
  docTitle: string;
  docVersion: string;
  page: number;
  heading: string | null;
  text: string;
  url: string; // official PDF link opened at the page, or the summary's web page
  /** A community summary (Rapid Ingress), not Games Workshop text: it has no pages and official text beats it. */
  unofficial?: boolean;
}

export interface Note {
  key: string; // "N1"
  id: number;
  question: string;
  correction: string;
  reference: string | null;
  verified: boolean;
  authorName: string;
  /** A rules document this note was based on has been updated since. */
  outdated: boolean;
}

export interface Context {
  sources: Source[];
  notes: Note[];
  /** Shorthand in the question and what the bot read it as. */
  terms?: TermHit[];
}

export const RULES_TOP_K = 10;
/** Notes used per answer. We fetch more hits than this so stale vectors can't crowd out good notes. */
export const NOTES_TOP_K = 5;
const NOTES_QUERY_K = 15;
/** Below this cosine score a note is about something else. Tuned for bge-base; revisit with real data. */
export const NOTE_MIN_SCORE = 0.72;

export function noteEmbeddingText(question: string, correction: string): string {
  return `Question: ${question}\nRuling: ${correction}`;
}

/** Document categories that are community summaries rather than official Games Workshop downloads. */
export const UNOFFICIAL_CATEGORIES = new Set(["rapid-ingress"]);

export function pageUrl(url: string, page: number): string {
  return `${url.split("#")[0]}#page=${page}`;
}

/** `current` holds live documents only, so a cited document that was removed also counts as outdated. */
export function isOutdated(c: Pick<CorrectionRow, "doc_versions">, current: Record<string, string>): boolean {
  const then = JSON.parse(c.doc_versions || "{}") as Record<string, string>;
  return Object.entries(then).some(([docId, file]) => current[docId] !== file);
}

export async function retrieve(question: string, search: Search, store: Store, glossary: Glossary = Glossary.builtin): Promise<Context> {
  // "Can PBs..." is searched as "Can PBs (Plaguebearers)...", so slang finds the right datasheets and notes.
  const { text, hits: terms } = glossary.expand(question);
  // Notes are embedded from the question as members wrote it, so they are searched the same way.
  const [vector, noteVector] = text === question
    ? await search.embed(text).then((v) => [v, v] as const)
    : await Promise.all([search.embed(text), search.embed(question)]);
  const [ruleHits, noteHits] = await Promise.all([
    search.queryRules(vector, RULES_TOP_K),
    search.queryNotes(noteVector, NOTES_QUERY_K),
  ]);

  const order = new Map(ruleHits.map((h, i) => [h.id, i]));
  const chunks = (await store.getChunks(ruleHits.map((h) => h.id))).sort(
    (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
  );
  const sources: Source[] = chunks.map((c, i) => {
    const unofficial = UNOFFICIAL_CATEGORIES.has(c.category);
    return {
      key: `S${i + 1}`,
      chunkId: c.id,
      docId: c.doc_id,
      docTitle: c.title,
      docVersion: c.doc_version,
      page: c.page,
      heading: c.heading,
      text: c.text,
      // Summaries are web pages: link the page itself, not a PDF page anchor.
      url: unofficial ? c.url : pageUrl(c.url, c.page),
      ...(unofficial ? { unofficial: true } : {}),
    };
  });

  const noteIds = noteHits.filter((h) => h.score >= NOTE_MIN_SCORE).map((h) => Number(h.id.replace(/^c:/, "")));
  const rows = await store.getCorrections(noteIds.filter(Number.isFinite));
  const docIds = [...new Set(rows.flatMap((r) => Object.keys(JSON.parse(r.doc_versions || "{}"))))];
  const current = await store.currentFiles(docIds);
  const noteOrder = new Map(noteIds.map((id, i) => [id, i]));
  const notes: Note[] = rows
    .sort((a, b) => (noteOrder.get(a.id) ?? 0) - (noteOrder.get(b.id) ?? 0))
    .slice(0, NOTES_TOP_K)
    .map((r, i) => ({
      key: `N${i + 1}`,
      id: r.id,
      question: r.question,
      correction: r.correction,
      reference: r.reference,
      verified: r.status === "verified",
      authorName: r.author_name,
      outdated: isOutdated(r, current),
    }));

  return { sources, notes, terms };
}

/** Bindings-backed search: Workers AI for embeddings, Vectorize for both indexes. */
export function cloudflareSearch(env: { AI: Ai; VECTORIZE: VectorizeIndex; NOTES_INDEX: VectorizeIndex }): Search {
  return {
    async embed(text) {
      const out = (await env.AI.run(EMBEDDING_MODEL, { text: [text] })) as { data: number[][] };
      const v = out.data[0];
      if (!v) throw new Error("embedding model returned no vector");
      return v;
    },
    async queryRules(vector, topK) {
      const res = await env.VECTORIZE.query(vector, { topK });
      return res.matches.map((m) => ({ id: m.id, score: m.score }));
    },
    async queryNotes(vector, topK) {
      const res = await env.NOTES_INDEX.query(vector, { topK });
      return res.matches.map((m) => ({ id: m.id, score: m.score }));
    },
    async upsertNote(id, vector) {
      await env.NOTES_INDEX.upsert([{ id: `c:${id}`, values: vector }]);
    },
    async deleteNote(id) {
      await env.NOTES_INDEX.deleteByIds([`c:${id}`]);
    },
  };
}
