import { describe, expect, it } from "vitest";
import { botApi, compareSnowflakes, DiscordHttpError, matchChannel, RateLimitedError, type BotApi, type DiscordMessage } from "../src/botApi";
import type { ReplyVerdict } from "../src/classify";
import { collectFeedback, type FeedbackDeps } from "../src/feedback";
import { NEVER_AGAIN, type FeedbackStore, type NewReply, type ReplyKind, type ReplyToSort, type TrackedAnswer } from "../src/feedbackStore";
import { FakeSearch, MemoryStore } from "./fakes";

const ANSWER: TrackedAnswer = {
  id: "int1", question: "Can I shoot a Lone Operative?", answer: "No [S1].", channel_id: "c1", message_id: "100",
  sources: JSON.stringify([{ chunk_id: "doc1:12:0", doc_id: "doc1", doc_version: "core_v1.pdf", page: 12 }]),
};

class MemoryFeedbackStore implements FeedbackStore {
  answers: TrackedAnswer[] = [ANSWER];
  cursors = new Map<string, string>();
  replies = new Map<string, NewReply & { kind?: ReplyKind; correctionId?: number; attempts?: number }>();
  reactions = new Map<string, { emoji: string; count: number }[]>();
  checked = new Set<string>();
  checkedAt = new Map<string, string>();
  paused = new Map<string, string>();
  async trackedAnswers() { return this.answers; }
  async answersForReactionCheck(_s: string, _g: string | undefined, now: string, limit: number) {
    return this.answers
      .filter((a) => !((this.paused.get(a.channel_id) ?? "") > now) && this.checkedAt.get(a.id) !== NEVER_AGAIN)
      .slice(0, limit);
  }
  async channelStates() {
    const ids = new Set([...this.cursors.keys(), ...this.paused.keys()]);
    return new Map([...ids].map((c) => [c, { cursor: this.cursors.get(c) ?? "0", pausedUntil: this.paused.get(c) ?? null }]));
  }
  async saveReplies(c: string, replies: NewReply[], cursor: string) {
    for (const r of replies) if (!this.replies.has(r.messageId)) this.replies.set(r.messageId, { ...r });
    this.cursors.set(c, cursor);
    this.paused.delete(c);
  }
  async setReactions(id: string, counts: { emoji: string; count: number }[]) { this.reactions.set(id, counts); this.checked.add(id); }
  async markReactionsChecked(id: string, at: string) { this.checked.add(id); this.checkedAt.set(id, at); }
  async pauseChannel(c: string, _from: string, until: string) { this.paused.set(c, until); }
  async markEmptyRepliesUnreadable() { for (const r of this.replies.values()) if (!r.kind && !r.content.trim()) r.kind = "unreadable"; }
  async replySortFailed(id: string) { const r = this.replies.get(id)!; r.attempts = (r.attempts ?? 0) + 1; return r.attempts; }
  notes = new Map<number, { correction: string; reference: string | null; author_name: string }>();
  async unsortedReplies(limit: number, max: number): Promise<ReplyToSort[]> {
    return [...this.replies.values()]
      .filter((r) => !r.kind || (r.kind === "correction_unshown" && (r.attempts ?? 0) < max))
      .slice(0, limit)
      .map((r) => {
        const a = this.answers.find((x) => x.id === r.answerId)!;
        const n = r.correctionId ? this.notes.get(r.correctionId) : undefined;
        return {
          message_id: r.messageId, answer_id: r.answerId, channel_id: r.channelId, author_id: r.authorId, author_name: r.authorName,
          content: r.content, kind: r.kind ?? null, correction_id: r.correctionId ?? null, question: a.question, answer: a.answer,
          sources: a.sources, correction: n?.correction ?? null, reference: n?.reference ?? null, correction_author: n?.author_name ?? null,
          correction_status: n ? "active" : null,
        };
      });
  }
  async markReply(id: string, kind: ReplyKind, _at: string, correctionId?: number) {
    const r = this.replies.get(id);
    if (!r) return false;
    Object.assign(r, { kind, correctionId, attempts: kind === "correction_unshown" ? 0 : r.attempts });
    return true;
  }
  async acquireLock() { return 1; }
  async releaseLock() {}
}

function msg(id: string, over: Partial<DiscordMessage> = {}): DiscordMessage {
  return { id, channel_id: "c1", type: 19, content: "", author: { id: "u2", username: "bob", global_name: "Bob" }, ...over };
}

class FakeApi implements BotApi {
  channel: DiscordMessage[] = [];
  answerMsg: DiscordMessage | null = msg("100", { type: 20, author: { id: "app1", username: "40k Rules", bot: true } });
  posted: { channelId: string; body: any }[] = [];
  afterCalls: string[] = [];
  async getMessage() { return this.answerMsg; }
  async messagesAfter(_c: string, after: string) {
    this.afterCalls.push(after);
    return this.channel.filter((m) => compareSnowflakes(m.id, after) > 0).slice(0, 100);
  }
  async postMessage(channelId: string, body: unknown) { this.posted.push({ channelId, body }); return { id: `p${this.posted.length}` }; }
  async listChannels() { return []; }
  async memberName(_id: string): Promise<string | null> { return null; }
}

function feedbackDeps(verdict: ReplyVerdict = { kind: "other", correction: "", reference: "" }, over: Partial<FeedbackDeps> = {}) {
  const store = new MemoryStore();
  const feedback = new MemoryFeedbackStore();
  const api = new FakeApi();
  const search = new FakeSearch();
  const sorted: string[] = [];
  const d: FeedbackDeps = {
    store, feedback, api, search,
    classify: async (_q, _a, reply) => { sorted.push(reply); return verdict; },
    now: () => "2026-11-28T01:00:00.000Z",
    nowMs: () => Date.parse("2026-11-28T01:00:00.000Z"),
    guildId: "g1",
    budget: { requests: 40, queries: 40 },
    ...over,
  };
  return { d, store, feedback, api, search, sorted };
}

describe("collectFeedback", () => {
  it("saves replies to answers (not other messages or bots) and moves the channel cursor", async () => {
    const f = feedbackDeps();
    f.api.channel = [
      msg("101", { content: "Nope, Lone Operative only works beyond 12\"", message_reference: { message_id: "100" } }),
      msg("102", { content: "unrelated chat", type: 0 }),
      msg("103", { content: "reply to someone else", message_reference: { message_id: "55" } }),
      msg("104", { content: "a bot", message_reference: { message_id: "100" }, author: { id: "b", username: "other-bot", bot: true } }),
    ];
    const s = await collectFeedback(f.d);
    expect(s.replies).toBe(1);
    expect([...f.feedback.replies.keys()]).toEqual(["101"]);
    expect(f.feedback.replies.get("101")).toMatchObject({ answerId: "int1", authorName: "Bob", authorId: "u2" });
    expect(f.feedback.cursors.get("c1")).toBe("104");
    expect(f.api.afterCalls).toEqual(["100"]); // started from the answer itself

    await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } }); // the next run has a new budget
    expect(f.api.afterCalls).toEqual(["100", "104"]);
    expect(f.feedback.replies.size).toBe(1);
  });

  it("saves reaction counts per emoji, including custom emoji", async () => {
    const f = feedbackDeps();
    f.api.answerMsg!.reactions = [
      { count: 3, emoji: { id: null, name: "👍" } },
      { count: 1, emoji: { id: "999", name: "facepalm" } },
    ];
    await collectFeedback(f.d);
    expect(f.feedback.reactions.get("int1")).toEqual([{ emoji: "👍", count: 3 }, { emoji: "facepalm:999", count: 1 }]);
  });

  it("keeps a page it already read when the deadline passes during the call", async () => {
    const f = feedbackDeps();
    let now = Date.parse("2026-11-28T01:00:00.000Z");
    f.d.nowMs = () => now;
    f.api.channel = [msg("101", { content: "thanks", message_reference: { message_id: "100" } })];
    const read = f.api.messagesAfter.bind(f.api);
    f.api.messagesAfter = async (c, a) => { now += 60_000; return read(c, a); };
    await collectFeedback({ ...f.d, deadlineMs: now + 30_000 });
    expect(f.feedback.replies.has("101")).toBe(true);
    expect(f.feedback.cursors.get("c1")).toBe("101");
  });

  it("keeps the last counts of a deleted answer and stops checking it", async () => {
    const f = feedbackDeps();
    f.feedback.reactions.set("int1", [{ emoji: "👍", count: 2 }]);
    f.api.answerMsg = null;
    await collectFeedback(f.d);
    expect(f.feedback.reactions.get("int1")).toEqual([{ emoji: "👍", count: 2 }]);
    expect(f.feedback.checkedAt.get("int1")).toBe("9999-12-31T23:59:59.999Z");
  });

  it("checks reactions in other channels while one is paused", async () => {
    const f = feedbackDeps();
    f.feedback.answers = [
      ...Array.from({ length: 10 }, (_, i) => ({ ...ANSWER, id: `gone${i}`, channel_id: "c9", message_id: `${200 + i}` })),
      ANSWER,
    ];
    f.feedback.paused.set("c9", "2026-11-28T05:00:00.000Z");
    const s = await collectFeedback(f.d);
    expect(s.reactionsChecked).toBe(1);
    expect(f.feedback.checked.has("int1")).toBe(true);
  });

  it("turns a reply sorted as a correction into a community note with a review card under the reply", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only stops shooting from more than 12\" away.", reference: "Core Rules p. 23" });
    f.api.channel = [msg("101", { content: "wrong, it's 12\" — core p23", message_reference: { message_id: "100" } })];
    const s = await collectFeedback(f.d);
    expect(s).toMatchObject({ sorted: 1, corrections: 1 });

    const c = f.store.corrections.get(1)!;
    expect(c).toMatchObject({ answer_id: "int1", author_id: "u2", author_name: "Bob", reference: "Core Rules p. 23" });
    expect(c.correction).toContain("more than 12");
    expect(JSON.parse(c.doc_versions)).toEqual({ doc1: "core_v1.pdf" });
    expect(f.search.upserted).toEqual([1]);
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "correction", correctionId: 1 });

    const card = f.api.posted[0]!;
    expect(card.channelId).toBe("c1");
    expect(card.body.message_reference).toEqual({ message_id: "101", fail_if_not_exists: false });
    expect(card.body.components[0].components.map((b: any) => b.custom_id)).toEqual(["ok:1", "no:1"]);
  });

  it("does not make a note from anything that isn't a correction", async () => {
    const f = feedbackDeps({ kind: "agree", correction: "", reference: "" });
    f.api.channel = [msg("101", { content: "thanks bot", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    expect(f.store.corrections.size).toBe(0);
    expect(f.api.posted).toEqual([]);
    expect(f.feedback.replies.get("101")?.kind).toBe("agree");
  });

  it("laughs along under a joke reply but never makes a note from it", async () => {
    const f = feedbackDeps({ kind: "joke", correction: "", reference: "", quip: "Noted in the comedy ledger, Alex." });
    f.api.channel = [msg("101", { content: "wrong, Custodes get 10 CP a turn because they're the best", message_reference: { message_id: "100" } })];
    const s = await collectFeedback(f.d);
    expect(s).toMatchObject({ sorted: 1, corrections: 0 });
    expect(f.store.corrections.size).toBe(0);
    expect(f.search.upserted).toEqual([]);
    expect(f.feedback.replies.get("101")?.kind).toBe("joke");
    const laugh = f.api.posted[0]!;
    expect(laugh.body.message_reference).toEqual({ message_id: "101", fail_if_not_exists: false });
    expect(laugh.body.content).toContain("Noted in the comedy ledger, Alex.");
    expect(laugh.body.components).toBeUndefined();
  });

  it("a joke reply whose laugh can't be posted is still never a note", async () => {
    const f = feedbackDeps({ kind: "joke", correction: "", reference: "", quip: "Ha." });
    f.api.postMessage = async () => { throw new Error("HTTP 403"); };
    f.api.channel = [msg("101", { content: "Straker is wrong", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    expect(f.store.corrections.size).toBe(0);
    expect(f.feedback.replies.get("101")?.kind).toBe("joke");
  });

  it("marks replies it can't read (Message Content intent off) without asking Claude", async () => {
    const f = feedbackDeps();
    f.api.channel = [msg("101", { content: "", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    expect(f.sorted).toEqual([]);
    expect(f.feedback.replies.get("101")?.kind).toBe("unreadable");
  });

  it("stops early when the request budget runs out, and carries on next run", async () => {
    // Only the shares kept back for sorting and one reaction check: no room to read a page.
    const f = feedbackDeps({ kind: "agree", correction: "", reference: "" }, { budget: { requests: 7, queries: 40 } });
    f.api.channel = [msg("101", { content: "thanks", message_reference: { message_id: "100" } })];
    const s = await collectFeedback(f.d);
    expect(s).toMatchObject({ stoppedEarly: "budget", replies: 0, reactionsChecked: 1 });
    const next = await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } });
    expect(next).toMatchObject({ replies: 1, sorted: 1 });
    expect(next.stoppedEarly).toBeUndefined();
  });

  it("still sorts replies and checks reactions when many channels use up the reading share", async () => {
    const f = feedbackDeps({ kind: "agree", correction: "", reference: "" });
    f.feedback.answers = Array.from({ length: 40 }, (_, i) => ({ ...ANSWER, id: `int${i}`, channel_id: `c${i}`, message_id: `${100 + i}` }));
    f.feedback.replies.set("90", { messageId: "90", answerId: "int0", channelId: "c0", authorId: "u2", authorName: "Bob", content: "thanks", createdAt: "x" });
    const s = await collectFeedback(f.d);
    expect(s.stoppedEarly).toBe("budget");
    expect(f.sorted).toEqual(["thanks"]);
    expect(s.reactionsChecked).toBeGreaterThan(0);
  });

  it("keeps saved reaction counts when Discord fails for a moment", async () => {
    const f = feedbackDeps();
    f.feedback.reactions.set("int1", [{ emoji: "👎", count: 5 }]);
    f.api.getMessage = async () => { throw new DiscordHttpError(503, "busy"); };
    await collectFeedback(f.d);
    expect(f.feedback.reactions.get("int1")).toEqual([{ emoji: "👎", count: 5 }]);
    expect(f.feedback.checked.has("int1")).toBe(true);
  });

  it("skips a channel it can't read for a while instead of spending a request on it every run", async () => {
    const f = feedbackDeps();
    f.api.messagesAfter = async () => { throw new DiscordHttpError(403, "Missing Access"); };
    await collectFeedback(f.d);
    expect(f.feedback.paused.get("c1")).toBe("2026-11-28T07:00:00.000Z");
    const left = f.d.budget.requests;
    await collectFeedback(f.d);
    expect(f.d.budget.requests).toBe(left); // no reply page, no reaction check for that channel
  });

  it("tries a reply again on later runs when Claude fails, and gives up after nine tries (about 45 minutes)", async () => {
    const f = feedbackDeps(undefined, { classify: async () => { throw new Error("overloaded"); } });
    f.api.channel = [msg("101", { content: "it's 12 inches", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    expect(f.feedback.replies.get("101")!.kind).toBeUndefined();
    expect(f.feedback.replies.get("101")!.attempts).toBe(1);
    for (let i = 0; i < 7; i++) await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } });
    expect(f.feedback.replies.get("101")!.kind).toBeUndefined();
    await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } });
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "other", attempts: 9 });
  });

  it("saves only the replies its database budget allows and starts the next run at the first one left", async () => {
    // 5 for reading; 26 are kept back for sorting and a reaction check.
    const f = feedbackDeps(undefined, { budget: { requests: 40, queries: 5 + 26 } });
    f.api.channel = ["101", "102", "103", "104", "105"].map((id) => msg(id, { content: "x", message_reference: { message_id: "100" } }));
    await collectFeedback(f.d);
    expect([...f.feedback.replies.keys()]).toEqual(["101", "102"]); // 2 reads + 2 replies + the cursor
    expect(f.feedback.cursors.get("c1")).toBe("102");
  });

  it("doesn't use a reply correction in answers until its review card is shown, and tries the card again", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" });
    let fail = true;
    const post = f.api.postMessage.bind(f.api);
    f.api.postMessage = async (c, b) => { if (fail) throw new DiscordHttpError(403, "Missing Permissions"); return post(c, b); };
    f.api.channel = [msg("101", { content: "it's 12\"", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    expect(f.store.corrections.size).toBe(1);
    expect(f.search.upserted).toEqual([]);
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "correction_unshown", correctionId: 1 });

    f.feedback.notes.set(1, { correction: "Lone Operative only works beyond 12 inches.", reference: null, author_name: "Bob" });
    fail = false;
    await collectFeedback(f.d);
    expect(f.store.corrections.size).toBe(1); // not made twice
    expect(f.api.posted).toHaveLength(1);
    expect(f.search.upserted).toEqual([1]);
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "correction", correctionId: 1 });
  });

  it("doesn't post a card twice when Discord took it but didn't answer", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" });
    const post = f.api.postMessage.bind(f.api);
    // Discord takes the card (it shows under the reply) but the answer never arrives.
    f.api.postMessage = async (c, b: any) => {
      await post(c, b);
      f.api.channel.push(msg("102", { author: { id: "app1", username: "40k Rules", bot: true }, type: 19, components: b.components }));
      throw new DiscordHttpError(0, "timed out");
    };
    f.api.channel = [msg("101", { content: "it's 12\"", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "correction_unshown", correctionId: 1 });
    expect(f.search.upserted).toEqual([]);

    f.feedback.notes.set(1, { correction: "Lone Operative only works beyond 12 inches.", reference: null, author_name: "Bob" });
    await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } });
    expect(f.api.posted).toHaveLength(1);
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "correction", correctionId: 1 });
    expect(f.search.upserted).toEqual([1]);
  });

  it("rejects the note and shows no card when the author is forgotten while the note is being made", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" });
    f.api.channel = [msg("101", { content: "it's 12\"", message_reference: { message_id: "100" } })];
    f.api.memberName = async () => { f.feedback.replies.delete("101"); return "Dave"; };
    await collectFeedback(f.d);
    expect(f.store.corrections.get(1)?.status).toBe("rejected");
    expect(f.api.posted).toEqual([]);
    expect(f.search.upserted).toEqual([]);
  });

  it("makes no note from a reply whose author asked to be forgotten while it was being sorted", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" });
    f.api.channel = [msg("101", { content: "it's 12\"", message_reference: { message_id: "100" } })];
    f.d.classify = async () => {
      f.feedback.replies.delete("101"); // /roster forget lands mid-sort
      return { kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" };
    };
    await collectFeedback(f.d);
    expect(f.store.corrections.size).toBe(0);
    expect(f.api.posted).toEqual([]);
  });

  it("still checks reactions when sorting fails unexpectedly", async () => {
    const f = feedbackDeps();
    f.feedback.unsortedReplies = async () => { throw new Error("D1 hiccup"); };
    const s = await collectFeedback(f.d);
    expect(s).toMatchObject({ stoppedEarly: "error", reactionsChecked: 1 });
  });

  it("uses a note a moderator verified even though its card's post got no answer", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" });
    f.api.postMessage = async () => { throw new DiscordHttpError(0, "timed out"); };
    f.api.channel = [msg("101", { content: "it's 12\"", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    f.feedback.notes.set(1, { correction: "Lone Operative only works beyond 12 inches.", reference: null, author_name: "Bob" });
    const rows = f.feedback.unsortedReplies.bind(f.feedback);
    f.feedback.unsortedReplies = async (l, m) => (await rows(l, m)).map((r) => ({ ...r, correction_status: "verified" }));
    await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } });
    expect(f.search.upserted).toEqual([1]);
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "correction", correctionId: 1 });
  });

  it("keeps the card waiting when the note can't be indexed, and finishes once it can", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" });
    let fail = true;
    const upsert = f.search.upsertNote.bind(f.search);
    f.search.upsertNote = async (...a: Parameters<typeof upsert>) => { if (fail) throw new Error("AI busy"); return upsert(...a); };
    const post = f.api.postMessage.bind(f.api);
    f.api.postMessage = async (c, b: any) => {
      const res = await post(c, b);
      f.api.channel.push(msg("102", { author: { id: "app1", username: "40k Rules", bot: true }, type: 19, components: b.components }));
      return res;
    };
    f.api.channel = [msg("101", { content: "it's 12\"", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "correction_unshown", attempts: 1 });
    f.feedback.notes.set(1, { correction: "Lone Operative only works beyond 12 inches.", reference: null, author_name: "Bob" });
    fail = false;
    await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } });
    expect(f.api.posted).toHaveLength(1);
    expect(f.search.upserted).toEqual([1]);
    expect(f.feedback.replies.get("101")).toMatchObject({ kind: "correction", correctionId: 1 });
  });

  it("stops trying a review card after nine failures", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" });
    f.api.postMessage = async () => { throw new DiscordHttpError(403, "Missing Permissions"); };
    f.api.channel = [msg("101", { content: "it's 12\"", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    f.feedback.notes.set(1, { correction: "Lone Operative only works beyond 12 inches.", reference: null, author_name: "Bob" });
    for (let i = 0; i < 12; i++) await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } });
    expect(f.feedback.replies.get("101")!.attempts).toBe(9);
  });

  it("credits a reply correction by the member's server nickname", async () => {
    const f = feedbackDeps({ kind: "correction", correction: "Lone Operative only works beyond 12 inches.", reference: "" });
    f.api.memberName = async () => "Grimdark Dave";
    f.api.channel = [msg("101", { content: "it's 12\"", message_reference: { message_id: "100" } })];
    await collectFeedback(f.d);
    expect(f.store.corrections.get(1)!.author_name).toBe("Grimdark Dave");
    expect(f.api.posted[0]!.body.embeds[0].footer.text).toContain("Grimdark Dave");
  });

  it("stops reading replies on a Discord rate limit but still sorts and checks reactions", async () => {
    const f = feedbackDeps({ kind: "agree", correction: "", reference: "" });
    f.api.messagesAfter = async () => { throw new RateLimitedError("slow down"); };
    f.feedback.replies.set("90", { messageId: "90", answerId: "int1", channelId: "c1", authorId: "u2", authorName: "Bob", content: "thanks", createdAt: "x" });
    const s = await collectFeedback(f.d);
    expect(s).toMatchObject({ stoppedEarly: "rate_limited", sorted: 1, reactionsChecked: 1 });
  });

  it("starts no new step after its deadline", async () => {
    const f = feedbackDeps();
    f.api.channel = [msg("101", { content: "thanks", message_reference: { message_id: "100" } })];
    const s = await collectFeedback({ ...f.d, deadlineMs: f.d.nowMs() - 1 });
    expect(s).toMatchObject({ stoppedEarly: "budget", replies: 0, sorted: 0, reactionsChecked: 0 });
  });

  it("doesn't fetch a deleted answer again", async () => {
    const f = feedbackDeps();
    f.api.answerMsg = null;
    let fetched = 0;
    f.api.getMessage = async () => { fetched++; return null; };
    await collectFeedback(f.d);
    await collectFeedback({ ...f.d, budget: { requests: 40, queries: 40 } });
    expect(fetched).toBe(1);
  });
});

describe("botApi", () => {
  it("sends the bot token, never pings, and turns 429 into RateLimitedError", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    let status = 200;
    const fetcher = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (status === 429) return new Response("{}", { status });
      return Response.json(url.includes("?after=") ? [{ id: "12" }, { id: "11" }] : { id: "m1" });
    }) as unknown as typeof fetch;
    const api = botApi("tok", "g1", fetcher);
    expect((await api.messagesAfter("c1", "10")).map((m) => m.id)).toEqual(["11", "12"]);
    await api.postMessage("c1", { content: "hi @everyone" });
    expect((calls[1]!.init!.headers as Record<string, string>).authorization).toBe("Bot tok");
    expect(JSON.parse(calls[1]!.init!.body as string).allowed_mentions).toEqual({ parse: [] });
    status = 429;
    await expect(api.getMessage("c1", "1")).rejects.toBeInstanceOf(RateLimitedError);
    const silent = botApi("tok", "g1", (async () => { throw new DOMException("timed out", "TimeoutError"); }) as unknown as typeof fetch);
    await expect(silent.getMessage("c1", "1")).rejects.toMatchObject({ status: 0 });
  });

  it("matches channels by id or name, refusing voice channels and ambiguous names", () => {
    const chans = [{ id: "1", name: "Rulez-Chat", type: 0 }, { id: "2", name: "voice", type: 2 }, { id: "3", name: "dup", type: 0 }, { id: "4", name: "dup", type: 5 }];
    expect(matchChannel(chans, "#rulez-chat")).toEqual({ channel: chans[0] });
    expect(matchChannel(chans, "2")).toMatchObject({ status: 404 });
    expect(matchChannel(chans, "dup")).toMatchObject({ status: 409 });
  });
});
