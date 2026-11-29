// The feedback and release SQL against real SQLite with the real migrations.
import { describe, expect, it } from "vitest";
import { d1FeedbackStore, NEVER_AGAIN } from "../src/feedbackStore";
import { d1MemberStore } from "../src/members";
import { sqliteD1 } from "./d1-sqlite";

function setup() {
  const { d1, raw } = sqliteD1();
  raw.exec(`INSERT INTO bot_answers (id, guild_id, channel_id, user_id, question, answer, sources, message_id, created_at) VALUES
    ('a1', 'g1', 'c1', 'u1', 'q1', 'ans1', '[]', '100', '2026-11-27T00:00:00.000Z'),
    ('a2', 'g1', 'c2', 'u1', 'q2', 'ans2', '[]', '200', '2026-11-27T01:00:00.000Z')`);
  return { store: d1FeedbackStore(d1), members: d1MemberStore(d1), raw };
}

const reply = (messageId: string, authorId: string, content = "it's 12 inches") => ({
  messageId, answerId: "a1", channelId: "c1", authorId, authorName: "Bob", content, createdAt: `2026-11-28T00:00:0${messageId.at(-1)}.000Z`,
});

describe("d1FeedbackStore", () => {
  it("saves replies once and moves the cursor, but never from a forgotten member", async () => {
    const { store, members, raw } = setup();
    await members.forget("u9", "2026-11-28T00:00:00.000Z");
    await store.saveReplies("c1", [reply("101", "u2"), reply("102", "u9")], "102", "t");
    await store.saveReplies("c1", [reply("101", "u2")], "102", "t");
    expect(raw.prepare("SELECT message_id FROM bot_replies").all().map((r) => r.message_id)).toEqual(["101"]);
    expect((await store.channelStates()).get("c1")).toEqual({ cursor: "102", pausedUntil: null });
  });

  it("deletes a member's saved replies and rejects notes made from them when they ask to be forgotten", async () => {
    const { store, members, raw } = setup();
    await store.saveReplies("c1", [reply("101", "u2")], "101", "t");
    raw.exec(`INSERT INTO bot_corrections (id, answer_id, question, correction, author_id, author_name, created_at, source) VALUES
      (1, 'a1', 'q1', 'from a reply', 'u2', 'Dave', 't', 'reply'), (2, 'a1', 'q1', 'from the button', 'u2', 'Dave', 't', 'button')`);
    await members.forget("u2", "2026-11-28T00:00:00.000Z");
    expect(raw.prepare("SELECT count(*) AS n FROM bot_replies").get()!.n).toBe(0);
    expect(raw.prepare("SELECT id, status FROM bot_corrections ORDER BY id").all().map((r) => ({ ...r }))).toEqual([
      { id: 1, status: "rejected" }, { id: 2, status: "active" },
    ]);
  });

  it("returns unsorted replies, and corrections still waiting for their card with the note's text", async () => {
    const { store, raw } = setup();
    await store.saveReplies("c1", [reply("101", "u2"), reply("102", "u2"), reply("103", "u2", "  ")], "103", "t");
    raw.exec(`INSERT INTO bot_corrections (id, answer_id, question, correction, reference, author_id, author_name, created_at)
      VALUES (7, 'a1', 'q1', 'Only beyond 12 inches.', 'Core p. 23', 'u2', 'Grimdark Dave', 't')`);
    await store.markReply("102", "correction_unshown", "t", 7);
    await store.markEmptyRepliesUnreadable("t");
    const rows = await store.unsortedReplies(10, 3);
    expect(rows.map((r) => [r.message_id, r.kind])).toEqual([["101", null], ["102", "correction_unshown"]]);
    expect(rows[1]).toMatchObject({ correction_id: 7, correction: "Only beyond 12 inches.", reference: "Core p. 23", correction_author: "Grimdark Dave" });

    raw.exec("UPDATE bot_corrections SET status = 'verified' WHERE id = 7");
    expect((await store.unsortedReplies(10, 3))[1]).toMatchObject({ message_id: "102", correction_status: "verified" });
    for (let i = 0; i < 3; i++) await store.replySortFailed("102");
    expect((await store.unsortedReplies(10, 3)).map((r) => r.message_id)).toEqual(["101"]);
  });

  it("lists new replies before review cards waiting for a retry, so stuck cards can't hold up sorting", async () => {
    const { store, raw } = setup();
    await store.saveReplies("c1", [reply("101", "u2"), reply("102", "u2")], "102", "t");
    raw.exec(`INSERT INTO bot_corrections (id, answer_id, question, correction, author_id, author_name, created_at)
      VALUES (7, 'a1', 'q1', 'Only beyond 12 inches.', 'u2', 'Dave', 't')`);
    raw.exec("UPDATE bot_replies SET created_at = '2026-11-01' WHERE message_id = '101'");
    await store.markReply("101", "correction_unshown", "t", 7);
    expect((await store.unsortedReplies(1, 3)).map((r) => r.message_id)).toEqual(["102"]);
    expect((await store.unsortedReplies(2, 3)).map((r) => r.message_id)).toEqual(["102", "101"]);
  });

  it("leaves paused channels and deleted answers out of the reaction checks", async () => {
    const { store } = setup();
    const since = "2026-11-21T00:00:00.000Z";
    expect((await store.answersForReactionCheck(since, "g1", "2026-11-28T00:00:00.000Z", 8)).map((a) => a.id)).toEqual(["a2", "a1"]);
    await store.pauseChannel("c2", "200", "2026-11-28T06:00:00.000Z", "t");
    await store.markReactionsChecked("a1", NEVER_AGAIN);
    expect(await store.answersForReactionCheck(since, "g1", "2026-11-28T00:00:00.000Z", 8)).toEqual([]);
    expect((await store.answersForReactionCheck(since, "g1", "2026-11-28T07:00:00.000Z", 8)).map((a) => a.id)).toEqual(["a2"]);
  });

  it("replaces reaction counts", async () => {
    const { store, raw } = setup();
    await store.setReactions("a1", [{ emoji: "👍", count: 3 }, { emoji: "👎", count: 1 }], "t");
    await store.setReactions("a1", [{ emoji: "👍", count: 4 }], "t2");
    expect(raw.prepare("SELECT emoji, count FROM bot_reactions").all().map((r) => ({ ...r }))).toEqual([{ emoji: "👍", count: 4 }]);
  });

  it("records release attempts, posts and give-ups in one statement each", async () => {
    const { store } = setup();
    await store.recordReleaseFailure([8, 9], "t", 2);
    await store.recordReleaseFailure([8], "t", 2);
    expect(await store.releaseStatus([8, 9])).toEqual(new Map([[8, { status: "given_up", attempts: 2 }], [9, { status: "failed", attempts: 1 }]]));
    await store.markPosting([9, 10], "t");
    await store.recordReleases([9, 10], { status: "announced", title: "Read the Whole Datasheet", opening: "Dave.", messageId: "m1", at: "t" });
    expect((await store.releaseStatus([9, 10])).get(10)).toEqual({ status: "announced", attempts: 0 });
    expect(await store.recentReleasePosts(5)).toEqual([{ title: "Read the Whole Datasheet", opening: "Dave." }]);
    await store.markSilent([10, 11], "t");
    expect(await store.releaseStatus([10, 11])).toEqual(new Map([[10, { status: "announced", attempts: 0 }], [11, { status: "silent", attempts: 0 }]]));
  });

  it("holds the lock until it is released by its holder or expires", async () => {
    const { store } = setup();
    const token = await store.acquireLock("scheduled", 1000, 100);
    expect(token).not.toBeNull();
    expect(await store.acquireLock("scheduled", 1050, 100)).toBeNull();
    await store.releaseLock("scheduled", 12345); // someone else's token: no effect
    expect(await store.acquireLock("scheduled", 1050, 100)).toBeNull();
    expect(await store.acquireLock("scheduled", 1200, 100)).not.toBeNull(); // expired
  });
});
