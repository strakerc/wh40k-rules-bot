import type { Answer, FollowUp } from "../src/answer";
import type { DiscordMessageBody, Interaction } from "../src/discord";
import type { ReplyVerdict } from "../src/classify";
import { answerJob, correctionJob, isCorrectionJob, type AnswerJob, type Deps } from "../src/handlers";
import type { Context, Search } from "../src/retrieve";
import { APP_ONLY_CORE_RULES_DOC, RULES_APPENDIX_DOC, type AnswerRow, type ChunkRow, type CorrectionRow, type Store } from "../src/store";
import { ONLINE_CORE_RULES_DOC } from "../../shared/coreRules";
import { d1MemberStore } from "../src/members";
import { d1GlossaryStore } from "../src/glossaryStore";
import { sqliteD1 } from "./d1-sqlite";

export const APP_ID = "app1";

export function chunk(id: string, over: Partial<ChunkRow> = {}): ChunkRow {
  const [doc_id = "doc1", page = "1"] = id.split(":");
  return {
    id, doc_id, page: Number(page), heading: "Lone Operative", text: `text of ${id}`, doc_version: "core_v1.pdf",
    title: "Core Rules", url: "https://assets.warhammer-community.com/core_v1.pdf", current_file: "core_v1.pdf",
    category: "core-rules-and-key-downloads", last_updated: "2026-06-01", on_update_page: 0, ...over,
  };
}

export class MemoryStore implements Store {
  chunks = new Map<string, ChunkRow>();
  files: Record<string, string> = {};
  answers = new Map<string, AnswerRow & Record<string, unknown>>();
  corrections = new Map<number, CorrectionRow>();
  votes = new Map<string, number>();
  private nextId = 1;

  async getChunks(ids: string[]) { return ids.flatMap((id) => this.chunks.get(id) ?? []); }
  async chunksOnPages(pagePrefixes: string[]) {
    return [...this.chunks.values()].filter((c) => pagePrefixes.some((p) => c.id.startsWith(p)));
  }
  /** Like the SQL: every chunk (callers classify them), newest documents first. */
  async amendmentCandidates() {
    return [...this.chunks.values()].sort((a, b) => (b.last_updated ?? "").localeCompare(a.last_updated ?? ""));
  }
  async coreRuleHeadings() {
    return [...this.chunks.values()]
      // As the SQL: the Core Rules itself (and its app-only section 25 and Rules Appendix), not its updates, FAQs or commentary.
      .filter((c) => c.heading && (c.doc_id === APP_ONLY_CORE_RULES_DOC || c.doc_id === RULES_APPENDIX_DOC
        || (/^core rules/i.test(c.title) && !/update|faq|commentary|errata|dataslate/i.test(c.title)
          && c.category === "core-rules-and-key-downloads")))
      .filter((c) => !(c.doc_id === ONLINE_CORE_RULES_DOC && /: (?:FAQs|Errata)$|^Universal Rules Updates/i.test(c.heading!)))
      .map((c) => ({ id: c.id, heading: c.heading!, doc_id: c.doc_id, doc_version: c.doc_version }));
  }
  /** The online Core Rules, when a test sends them whole; most tests are about what the search finds. */
  coreRules: ChunkRow[] = [];
  async onlineCoreRules() { return this.coreRules; }
  /** Like the SQL: the chunks missionRows picks by category and heading. */
  async missionRows() {
    return [...this.chunks.values()].filter((c) =>
      (c.category === "rapid-ingress" && /primary mission/i.test(c.text))
      || (c.category === "event-companions" && /layout/i.test(c.heading ?? ""))
      || (c.doc_id.startsWith("wp::mission::") && /^Force Disposition Cards:/i.test(c.heading ?? "")));
  }
  /** Like the SQL: the companions' numbered headings and the mission deck's sequence. */
  async battleStepRows() {
    return [...this.chunks.values()].filter((c) =>
      (c.category === "event-companions" && (/^\d/.test(c.heading ?? "") || c.id === [...this.chunks.keys()].filter((id) => this.chunks.get(id)!.doc_id === c.doc_id).sort()[0]))
      || (c.doc_id.startsWith("wp::mission::") && /^Chapter Approved Battles:/i.test(c.heading ?? "")));
  }
  async currentFiles(docIds: string[]) {
    return Object.fromEntries(docIds.filter((d) => d in this.files).map((d) => [d, this.files[d]!]));
  }
  async getCorrections(ids: number[]) {
    return ids.flatMap((id) => { const c = this.corrections.get(id); return c && c.status !== "rejected" ? [c] : []; });
  }
  async getCorrection(id: number) { return this.corrections.get(id) ?? null; }
  async getCorrectionByInteraction(interactionId: string) {
    return [...this.corrections.values()].find((c) => (c as { interaction_id?: string }).interaction_id === interactionId) ?? null;
  }
  async startAnswer(a: { id: string; userId: string; question: string; isPrivate: boolean }) {
    this.answers.set(a.id, { id: a.id, user_id: a.userId, question: a.question, is_private: a.isPrivate ? 1 : 0, answer: null, sources: "[]", message_id: null });
  }
  async finishAnswer(a: { id: string; answer: string; sources: unknown[]; noteIds: number[] }) {
    const row = this.answers.get(a.id)!;
    Object.assign(row, { answer: a.answer, sources: JSON.stringify(a.sources), note_ids: a.noteIds });
  }
  async setAnswerMessage(id: string, messageId: string) { this.answers.get(id)!.message_id = messageId; }
  async getAnswer(id: string) { return this.answers.get(id) ?? null; }
  async getAnswerByMessage(messageId: string) {
    return [...this.answers.values()].find((a) => a.message_id === messageId) ?? null;
  }
  async addCorrection(c: Parameters<Store["addCorrection"]>[0]) {
    const existing = c.interactionId ? await this.getCorrectionByInteraction(c.interactionId) : null;
    if (existing) return existing.id; // as ON CONFLICT (interaction_id) DO NOTHING
    const id = this.nextId++;
    this.corrections.set(id, {
      id, answer_id: c.answerId, question: c.question, correction: c.correction, reference: c.reference,
      author_id: c.authorId, author_name: c.authorName, status: c.heldAs ? "rejected" : "active",
      reviewed_by: c.heldAs ?? null, screen: c.screen ?? null, doc_versions: JSON.stringify(c.docVersions),
      created_at: c.createdAt, ...(c.interactionId ? { interaction_id: c.interactionId } : {}),
    });
    return id;
  }
  async activateCorrection(id: number) {
    const c = this.corrections.get(id);
    if (!c || c.status !== "rejected" || c.reviewed_by !== "pending") return false;
    Object.assign(c, { status: "active", reviewed_by: null });
    return true;
  }
  async reviewCorrection(id: number, status: "verified" | "rejected", reviewerId: string) {
    const c = this.corrections.get(id)!;
    if (c.status === "rejected" && c.reviewed_by === "forgotten") return false; // as the SQL guard
    Object.assign(c, { status, reviewed_by: reviewerId });
    return true;
  }
  async vote(answerId: string, userId: string, vote: 1 | -1) { this.votes.set(`${answerId}/${userId}`, vote); }
}

export class FakeSearch implements Search {
  ruleHits: { id: string; score: number }[] = [];
  noteHits: { id: string; score: number }[] = [];
  upserted: number[] = [];
  embedded: string[] = [];
  deleted: number[] = [];
  async embed(text: string) { this.embedded.push(text); return [0.1, 0.2]; }
  async queryRules() { return this.ruleHits; }
  /** Stored vectors by chunk id, for the Core Rules' own search; ids without one aren't returned, as in Vectorize. */
  vectors = new Map<string, number[]>();
  vectorLookups: string[][] = [];
  async rulesVectors(ids: string[]) {
    this.vectorLookups.push(ids);
    return ids.flatMap((id) => (this.vectors.has(id) ? [{ id, values: this.vectors.get(id)! }] : []));
  }
  async queryNotes() { return this.noteHits; }
  async upsertNote(id: number) { this.upserted.push(id); }
  async deleteNote(id: number) { this.deleted.push(id); }
}

export function fakeDeps(over: Partial<Deps> = {}) {
  const store = new MemoryStore();
  const search = new FakeSearch();
  const edits: DiscordMessageBody[] = [];
  const pending: Promise<unknown>[] = [];
  const asked: { question: string; ctx: Context; followUp?: FollowUp }[] = [];
  let answer: Answer = { answer: "Yes, see [S1].", sourceKeys: ["S1"], noteKeys: [], confidence: "high", model: "claude-opus-5-5" };
  const { d1, raw } = sqliteD1();
  const members = d1MemberStore(d1);
  let verdict: ReplyVerdict = { kind: "correction", correction: "restated", reference: "", quip: "" };
  const classified: string[] = [];
  const deps: Deps = {
    store, search, members, glossary: d1GlossaryStore(d1),
    classify: async (_q, _a, text) => { classified.push(text); return verdict; },
    ask: async (question, ctx, followUp) => { asked.push({ question, ctx, followUp }); return answer; },
    editOriginal: async (_a, _t, body) => { edits.push(body); return { id: `msg-${edits.length}` }; },
    // Stands in for the queue: the job runs after the interaction response, like the real consumer.
    enqueueAnswer: async (job) => void pending.push(Promise.resolve().then(async () => {
      if (isCorrectionJob(job)) await correctionJob(job, deps);
      else await answerJob(job as AnswerJob, deps);
    })),
    defer: (p) => void pending.push(p),
    now: () => "2026-11-27T00:00:00.000Z",
    nowMs: () => 1_000_000,
    ...over,
  };
  return {
    deps, store, search, edits, asked, members, d1, raw, classified,
    setVerdict: (v: ReplyVerdict) => { verdict = v; },
    setAnswer: (a: Partial<Answer>) => { answer = { ...answer, ...a }; },
    settle: async () => { while (pending.length) await pending.shift(); },
  };
}

export function interaction(over: Partial<Interaction>): Interaction {
  return {
    id: "int1", application_id: APP_ID, type: 2, token: "tok", guild_id: "g1", channel_id: "c1",
    member: { user: { id: "u1", username: "alice", global_name: "Alice" }, roles: [], permissions: "0" },
    ...over,
  };
}

export async function body(res: Response): Promise<any> {
  return res.json();
}
