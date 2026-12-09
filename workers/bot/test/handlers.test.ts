import { describe, expect, it } from "vitest";
import { RefusedError } from "../src/answer";
import { Ids } from "../src/commands";
import { MANAGE_MESSAGES, ResponseType } from "../src/discord";
import { handle } from "../src/handlers";
import { APP_ID, body, chunk, fakeDeps, interaction } from "./fakes";

function ask(question: string, extra: { name: string; type: number; value: string | boolean }[] = [], id = "int1") {
  return interaction({ id, data: { name: "rules", options: [{ name: "question", type: 3, value: question }, ...extra] } });
}

describe("PING", () => {
  it("answers PONG", async () => {
    const { deps } = fakeDeps();
    expect(await body(await handle(interaction({ type: 1 }), deps))).toEqual({ type: ResponseType.PONG });
  });
});

describe("/rules", () => {
  it("defers, then edits in an answer with references and buttons", async () => {
    const f = fakeDeps();
    f.store.chunks.set("doc1:12:0", chunk("doc1:12:0"));
    f.search.ruleHits = [{ id: "doc1:12:0", score: 0.9 }];

    const res = await body(await handle(ask("Can I shoot a Lone Operative?"), f.deps));
    expect(res.type).toBe(ResponseType.DEFERRED_CHANNEL_MESSAGE);
    expect(res.data.flags).toBeUndefined();
    await f.settle();

    expect(f.asked[0]!.ctx.sources[0]!.key).toBe("S1");
    const msg = f.edits[0] as any;
    expect(msg.content).toBe("**<@u1> asked:**\n> Can I shoot a Lone Operative?");
    const refs = msg.embeds[0].fields[0];
    expect(refs.name).toBe("References");
    expect(refs.value).toContain("Core Rules, p. 12, Lone Operative");
    expect(msg.embeds[0].description).toBe("Yes, see ([Core Rules, p. 12, Lone Operative](https://assets.warhammer-community.com/core_v1.pdf#page=12)).");
    expect(refs.value).toContain("https://assets.warhammer-community.com/core_v1.pdf#page=12");
    expect(msg.components[0].components.map((c: any) => c.custom_id)).toEqual(["up:int1", "down:int1", "fix:int1", "more:int1"]);

    const saved = f.store.answers.get("int1")!;
    expect(saved.message_id).toBe("msg-1");
    expect(JSON.parse(saved.sources)).toEqual([{ chunk_id: "doc1:12:0", doc_id: "doc1", doc_version: "core_v1.pdf", page: 12 }]);
  });

  it("links a Rapid Ingress summary as its web page and marks it unofficial", async () => {
    const f = fakeDeps();
    f.store.chunks.set("ri::bd:1:0", chunk("ri::bd:1:0", {
      doc_id: "ri::bd", page: 1,
      title: "Rapid Ingress summary: Battlefield Dominance", heading: "How to play it: Game plan",
      url: "https://rapidingress.com/40k-missions/bd", category: "rapid-ingress",
    }));
    f.search.ruleHits = [{ id: "ri::bd:1:0", score: 0.9 }];
    await handle(ask("How do I play Battlefield Dominance?"), f.deps);
    await f.settle();
    const src = f.asked[0]!.ctx.sources[0]!;
    expect(src.unofficial).toBe(true);
    expect(src.url).toBe("https://rapidingress.com/40k-missions/bd");
    const refs = (f.edits[0] as any).embeds[0].fields[0].value as string;
    expect(refs).toContain("[Rapid Ingress summary: Battlefield Dominance, How to play it: Game plan](https://rapidingress.com/40k-missions/bd)");
    expect(refs).not.toContain("p. 1");
  });

  it("cites Wahapedia by faction and section, linked to its page with no page number", async () => {
    const f = fakeDeps();
    f.store.chunks.set("wp::det::D1:abc:1:2", chunk("wp::det::D1:abc:1:2", {
      doc_id: "wp::det::D1", page: 1,
      title: "Wahapedia: Space Marines - Gladius Task Force", heading: "Stratagem: ARMOUR OF CONTEMPT (1CP)",
      url: "https://wahapedia.ru/wh40k11ed/factions/space-marines", category: "wahapedia",
    }));
    f.search.ruleHits = [{ id: "wp::det::D1:abc:1:2", score: 0.9 }];
    await handle(ask("What does Armour of Contempt do?"), f.deps);
    await f.settle();
    const src = f.asked[0]!.ctx.sources[0]!;
    expect(src.kind).toBe("community-reference");
    expect(src.unofficial).toBeUndefined();
    expect(src.url).toBe("https://wahapedia.ru/wh40k11ed/factions/space-marines");
    const refs = (f.edits[0] as any).embeds[0].fields[0].value as string;
    expect(refs).toContain("[Wahapedia: Space Marines - Gladius Task Force, Stratagem: ARMOUR OF CONTEMPT 1CP](https://wahapedia.ru/wh40k11ed/factions/space-marines)");
    expect(refs).not.toContain("p. 1");
  });

  it("is ephemeral when private is set", async () => {
    const f = fakeDeps();
    const res = await body(await handle(ask("q?", [{ name: "private", type: 5, value: true }]), f.deps));
    expect(res.data.flags).toBe(64);
  });

  it("says the index is empty instead of asking Claude with nothing", async () => {
    const f = fakeDeps();
    await handle(ask("anything"), f.deps);
    await f.settle();
    expect(f.asked).toHaveLength(0);
    expect(f.edits[0]!.content).toContain("couldn't find any rules text");
    expect(f.edits[0]!.content!.startsWith("**<@u1> asked:**\n> anything")).toBe(true);
  });

  it("posts an apology rather than leaving Discord stuck on 'thinking' when Claude fails", async () => {
    const f = fakeDeps({ ask: async () => { throw new Error("boom"); } });
    f.store.chunks.set("doc1:1:0", chunk("doc1:1:0"));
    f.search.ruleHits = [{ id: "doc1:1:0", score: 0.9 }];
    await handle(ask("q"), f.deps);
    await f.settle();
    expect(f.edits[0]!.content).toContain("something went wrong");
    expect(f.edits[0]!.content).not.toContain("boom");
  });

  it("doesn't repeat a question Claude refused", async () => {
    const f = fakeDeps({ ask: async () => { throw new RefusedError("refused"); } });
    f.store.chunks.set("doc1:1:0", chunk("doc1:1:0"));
    f.search.ruleHits = [{ id: "doc1:1:0", score: 0.9 }];
    await handle(ask("something nasty"), f.deps);
    await f.settle();
    expect(f.edits[0]!.content).toBe("I can't answer that one. Try rephrasing it as a rules question.");
  });

  it("falls back to a plain message when Discord rejects the answer", async () => {
    let calls = 0;
    const f = fakeDeps({
      editOriginal: async () => { if (calls++ === 0) throw new Error("HTTP 400"); return { id: "m" }; },
    });
    f.store.chunks.set("doc1:1:0", chunk("doc1:1:0"));
    f.search.ruleHits = [{ id: "doc1:1:0", score: 0.9 }];
    await handle(ask("q"), f.deps);
    await f.settle();
    expect(calls).toBe(2);
  });

  it("only lists sources the answer cited", async () => {
    const f = fakeDeps();
    f.store.chunks.set("doc1:1:0", chunk("doc1:1:0"));
    f.store.chunks.set("doc1:2:0", chunk("doc1:2:0", { heading: "Other" }));
    f.search.ruleHits = [{ id: "doc1:1:0", score: 0.9 }, { id: "doc1:2:0", score: 0.8 }];
    f.setAnswer({ sourceKeys: ["S2"] });
    await handle(ask("q"), f.deps);
    await f.settle();
    const refs = (f.edits[0] as any).embeds[0].fields[0].value as string;
    expect(refs).toContain("p. 2, Other");
    expect(refs).not.toContain("p. 1,");
  });
});

describe("corrections", () => {
  async function answered() {
    const f = fakeDeps();
    f.store.chunks.set("doc1:12:0", chunk("doc1:12:0"));
    f.search.ruleHits = [{ id: "doc1:12:0", score: 0.9 }];
    await handle(ask("Can I shoot a Lone Operative?"), f.deps);
    await f.settle();
    return f;
  }

  it("the Correct this button opens a modal", async () => {
    const f = await answered();
    const res = await body(await handle(interaction({ type: 3, data: { custom_id: Ids.correct("int1") } }), f.deps));
    expect(res.type).toBe(ResponseType.MODAL);
    expect(res.data.custom_id).toBe("fixm:int1");
  });

  it("submitting the modal stores and indexes the correction, tied to the cited document versions", async () => {
    const f = await answered();
    const submit = interaction({
      id: "int2", type: 5,
      data: {
        custom_id: Ids.correctModal("int1"),
        components: [
          { type: 1, components: [{ type: 4, custom_id: "correction", value: "Only within 12 inches." }] },
          { type: 1, components: [{ type: 4, custom_id: "reference", value: "Core Rules p. 12" }] },
        ],
      },
    });
    const res = await body(await handle(submit, f.deps));
    expect(res.type).toBe(ResponseType.DEFERRED_CHANNEL_MESSAGE);
    expect(res.data.flags).toBeUndefined();
    await f.settle();
    expect(f.classified).toEqual(["Only within 12 inches.\n\nWhere it says so: Core Rules p. 12"]);
    const c = f.store.corrections.get(1)!;
    expect(c).toMatchObject({
      answer_id: "int1", correction: "Only within 12 inches.", reference: "Core Rules p. 12", author_name: "Alice", status: "active", screen: "correction",
    });
    expect(JSON.parse(c.doc_versions)).toEqual({ doc1: "core_v1.pdf" });
    expect((f.edits.at(-1)!.embeds as { title?: string }[])[0]!.title).toBe("📝 Rules correction");
    expect(f.search.upserted).toEqual([1]);
  });

  it("a pointed question that challenges the answer is saved as the ruling it implies", async () => {
    const f = await answered();
    f.setVerdict({ kind: "correction", correction: "Fire Overwatch can't be used in your own Movement phase, so this can't happen.", reference: "", quip: "" });
    await handle(submitCorrection("Can you overwatch a unit in your own movement phase?"), f.deps);
    await f.settle();
    const c = f.store.corrections.get(1)!;
    expect(c).toMatchObject({ status: "active", screen: "correction" });
    expect(c.correction).toBe(
      "Fire Overwatch can't be used in your own Movement phase, so this can't happen.\n(Put as a question: \"Can you overwatch a unit in your own movement phase?\")",
    );
  });

  it("a pointed question followed by a reference is restated too", async () => {
    const f = await answered();
    f.setVerdict({ kind: "correction", correction: "Fire Overwatch is only used in the opponent's turn.", reference: "15.08", quip: "" });
    await handle(submitCorrection("Can you really overwatch in your own Movement phase? 15.08 says opponent's."), f.deps);
    await f.settle();
    expect(f.store.corrections.get(1)!.correction).toMatch(/^Fire Overwatch is only used in the opponent's turn\.\n\(Put as a question:/);
  });

  it("a correction stated outright keeps the member's own words", async () => {
    const f = await answered();
    f.setVerdict({ kind: "correction", correction: "Lone Operative only protects the unit beyond 12 inches.", reference: "", quip: "" });
    await handle(submitCorrection("Only within 12 inches, see Lone Operative."), f.deps);
    await f.settle();
    expect(f.store.corrections.get(1)!.correction).toBe("Only within 12 inches, see Lone Operative.");
  });

  function submitCorrection(value: string, id = "int2") {
    return interaction({
      id, type: 5,
      member: { user: { id: "u9", username: "alex", global_name: "Alex" }, roles: [], permissions: "0" },
      data: { custom_id: Ids.correctModal("int1"), components: [{ type: 1, components: [{ type: 4, custom_id: "correction", value }] }] },
    });
  }

  it("a joke sent as a correction gets a laugh, is saved as rejected and is never used or indexed", async () => {
    const f = await answered();
    f.setVerdict({ kind: "joke", correction: "", reference: "", quip: "Filed under *comedy*, Alex." });
    await handle(submitCorrection("Straker is wrong"), f.deps);
    await f.settle();
    const c = f.store.corrections.get(1)!;
    expect(c).toMatchObject({ status: "rejected", reviewed_by: "screen", screen: "joke", author_name: "Alex" });
    expect(await f.store.getCorrections([1])).toEqual([]);
    expect(f.search.upserted).toEqual([]);
    const posted = f.edits.at(-1)!;
    expect(posted.components).toBeUndefined();
    expect(posted.content).toContain("Filed under \\*comedy\\*, Alex.");
    expect(posted.content).toContain("changes no ruling");
  });

  it("a form with no ruling in it (thanks) isn't learned", async () => {
    const f = await answered();
    f.setVerdict({ kind: "agree", correction: "", reference: "", quip: "" });
    await handle(submitCorrection("thanks, that was right"), f.deps);
    await f.settle();
    expect(f.store.corrections.get(1)).toMatchObject({ status: "rejected", reviewed_by: "screen", screen: "agree" });
    expect(f.edits.at(-1)!.content).toContain("agrees with the answer");
    expect(f.search.upserted).toEqual([]);
  });

  it("a follow-up question sent with Correct this is answered as a follow-up, and never learned", async () => {
    const f = await answered();
    f.setVerdict({ kind: "question", correction: "", reference: "", quip: "" });
    const submit = submitCorrection("I think this was right, but what about tournament play?");
    submit.guild_id = "1472109229916684288";
    submit.channel_id = "1542623067904278589";
    f.store.answers.get("int1")!.message_id = "1580259651419906208";
    await handle(submit, f.deps);
    await f.settle();
    expect(f.store.corrections.get(1)).toMatchObject({ status: "rejected", reviewed_by: "screen", screen: "question" });
    expect(f.search.upserted).toEqual([]);
    // Claude gets the earlier question and answer, and the member's own words as the question.
    const asked = f.asked.at(-1)!;
    expect(asked.question).toBe("I think this was right, but what about tournament play?");
    expect(asked.followUp).toEqual({ previousQuestion: "Can I shoot a Lone Operative?", previousAnswer: "Yes, see." });
    // Saved with the question it follows, so it stands on its own (and can be corrected or followed up in turn).
    expect(f.store.answers.get("int2")).toMatchObject({
      user_id: "u9",
      question: "I think this was right, but what about tournament play?\n(Follow-up to: Can I shoot a Lone Operative?)",
      message_id: `msg-${f.edits.length}`,
    });
    const msg = f.edits.at(-1)! as any;
    expect(msg.content).toContain(
      "**<@u9> asked a follow-up to [this answer](https://discord.com/channels/1472109229916684288/1542623067904278589/1580259651419906208):**",
    );
    expect(msg.content).toContain("> I think this was right, but what about tournament play?");
    expect(msg.content).toContain("follow-up question, not a correction");
    expect(msg.embeds[0].title).toBe("Ruling");
    expect(msg.components[0].components.map((c: any) => c.custom_id)).toEqual(["up:int2", "down:int2", "fix:int2", "more:int2"]);

    // Delivered again: nothing is asked or posted twice.
    const before = { edits: f.edits.length, asked: f.asked.length };
    const { correctionJob } = await import("../src/handlers");
    await correctionJob({
      kind: "correction", interactionId: "int2", applicationId: APP_ID, token: "tok", answerId: "int1",
      correction: "I think this was right, but what about tournament play?", reference: null, authorId: "u9", authorName: "Alex", enqueuedAt: 1_000_000,
    }, f.deps);
    expect({ edits: f.edits.length, asked: f.asked.length }).toEqual(before);
  });

  it("when Claude can't screen it, nothing is saved and the member is asked to try again", async () => {
    const f = await answered();
    f.deps.classify = async () => { throw new Error("overloaded"); };
    await handle(submitCorrection("Only within 12 inches."), f.deps);
    await f.settle();
    expect(f.store.corrections.size).toBe(0);
    expect(f.edits.at(-1)!.content).toContain("couldn't check");
  });

  it("a correction job delivered twice saves one correction and screens it once", async () => {
    const f = await answered();
    await handle(submitCorrection("Only within 12 inches."), f.deps);
    await f.settle();
    const { correctionJob } = await import("../src/handlers");
    await correctionJob({
      kind: "correction", interactionId: "int2", applicationId: APP_ID, token: "tok", answerId: "int1",
      correction: "Only within 12 inches.", reference: null, authorId: "u9", authorName: "Alex", enqueuedAt: 1_000_000,
    }, f.deps);
    expect(f.store.corrections.size).toBe(1);
    expect(f.classified).toHaveLength(1);
    expect((f.edits.at(-1)!.embeds as { title?: string }[])[0]!.title).toBe("📝 Rules correction");
  });

  it("a refused correction is kept on record but never used, and the member isn't told to retry", async () => {
    const f = await answered();
    f.deps.classify = async () => { throw new RefusedError("no"); };
    await handle(submitCorrection("Only within 12 inches."), f.deps);
    await f.settle();
    expect(f.store.corrections.get(1)).toMatchObject({ status: "rejected", reviewed_by: "screen", screen: "refused" });
    expect(f.edits.at(-1)!.content).toContain("couldn't check that correction, so it won't change");
  });

  it("an accepted correction whose card can't be posted stays pending: never used, indexed or followed up", async () => {
    const f = await answered();
    const ok = f.deps.editOriginal;
    f.deps.editOriginal = async () => { throw new Error("HTTP 500"); };
    await handle(submitCorrection("Only within 12 inches."), f.deps);
    await f.settle();
    expect(f.store.corrections.get(1)).toMatchObject({ status: "rejected", reviewed_by: "pending", screen: "correction" });
    expect(await f.store.getCorrections([1])).toEqual([]);
    expect(f.search.upserted).toEqual([]);

    // Delivered again: the card goes up, then the note counts.
    f.deps.editOriginal = ok;
    const { correctionJob } = await import("../src/handlers");
    await correctionJob({
      kind: "correction", interactionId: "int2", applicationId: APP_ID, token: "tok", answerId: "int1",
      correction: "Only within 12 inches.", reference: null, authorId: "u9", authorName: "Alex", enqueuedAt: 1_000_000,
    }, f.deps);
    expect(f.store.corrections.get(1)).toMatchObject({ status: "active", reviewed_by: null });
    expect(f.search.upserted).toEqual([1]);
    expect(f.classified).toHaveLength(1);
  });

  it("indexes a correction a moderator verified the moment its card went up", async () => {
    const f = await answered();
    f.store.activateCorrection = async (id) => {
      Object.assign(f.store.corrections.get(id)!, { status: "verified", reviewed_by: "mod" });
      return false;
    };
    await handle(submitCorrection("Only within 12 inches."), f.deps);
    await f.settle();
    expect(f.search.upserted).toEqual([1]);
  });

  it("if the card is up but making it count fails, the card stays and the job asks to be delivered again", async () => {
    const f = await answered();
    f.store.activateCorrection = async () => { throw new Error("D1 busy"); };
    const { correctionJob } = await import("../src/handlers");
    const job = {
      kind: "correction" as const, interactionId: "int2", applicationId: APP_ID, token: "tok", answerId: "int1",
      correction: "Only within 12 inches.", reference: null, authorId: "u9", authorName: "Alex", enqueuedAt: 1_000_000,
    };
    expect(await correctionJob(job, f.deps)).toBe("retry");
    expect((f.edits.at(-1)!.embeds as { title?: string }[])[0]!.title).toBe("📝 Rules correction");
    expect(f.store.corrections.get(1)).toMatchObject({ reviewed_by: "pending" });
  });

  it("a redelivered job leaves a verified correction's card alone", async () => {
    const f = await answered();
    await handle(submitCorrection("Only within 12 inches."), f.deps);
    await f.settle();
    Object.assign(f.store.corrections.get(1)!, { status: "verified", reviewed_by: "mod" });
    const before = f.edits.length;
    const { correctionJob } = await import("../src/handlers");
    await correctionJob({
      kind: "correction", interactionId: "int2", applicationId: APP_ID, token: "tok", answerId: "int1",
      correction: "Only within 12 inches.", reference: null, authorId: "u9", authorName: "Alex", enqueuedAt: 1_000_000,
    }, f.deps);
    expect(f.edits.length).toBe(before);
  });

  it("an expired correction job is kept on record unused, posts nothing and spends no Claude call", async () => {
    const f = await answered();
    const before = f.edits.length;
    const { correctionJob } = await import("../src/handlers");
    await correctionJob({
      kind: "correction", interactionId: "int3", applicationId: APP_ID, token: "tok", answerId: "int1",
      correction: "Only within 12 inches.", reference: null, authorId: "u9", authorName: "Alex", enqueuedAt: 1_000_000 - 15 * 60 * 1000,
    }, f.deps);
    expect(f.classified).toEqual([]);
    expect(f.edits.length).toBe(before);
    expect(f.store.corrections.get(1)).toMatchObject({ status: "rejected", reviewed_by: "expired" });
  });

  it("a moderator can't verify their own correction, but another moderator can", async () => {
    const f = await answered();
    const id = await f.store.addCorrection({
      answerId: "int1", question: "q", correction: "fix", reference: null, authorId: "mod", authorName: "Mod",
      docVersions: {}, createdAt: "x",
    });
    const press = (userId: string) => interaction({
      type: 3, data: { custom_id: Ids.verify(id) },
      member: { user: { id: userId, username: userId }, roles: [], permissions: MANAGE_MESSAGES.toString() },
    });
    const own = await body(await handle(press("mod"), f.deps));
    expect(own.data.content).toContain("can't verify your own correction");
    expect(f.store.corrections.get(id)!.status).toBe("active");
    await handle(press("mod2"), f.deps);
    expect(f.store.corrections.get(id)!.status).toBe("verified");
  });

  it("later answers see the correction as a note, marked outdated once the document changes", async () => {
    const f = await answered();
    await f.store.addCorrection({
      answerId: "int1", question: "q", correction: "fix", reference: null, authorId: "u1", authorName: "Alice",
      docVersions: { doc1: "core_v1.pdf" }, createdAt: "x",
    });
    f.search.noteHits = [{ id: "c:1", score: 0.9 }];
    f.store.files = { doc1: "core_v2.pdf" };
    await handle(ask("Lone Operative again", [], "int3"), f.deps);
    await f.settle();
    expect(f.asked).toHaveLength(2);
    const note = f.asked.at(-1)!.ctx.notes[0]!;
    expect(note).toMatchObject({ key: "N1", id: 1, verified: false, outdated: true });
  });

  it("ignores weak note matches", async () => {
    const f = await answered();
    await f.store.addCorrection({
      answerId: "int1", question: "q", correction: "fix", reference: null, authorId: "u1", authorName: "Alice",
      docVersions: {}, createdAt: "x",
    });
    f.search.noteHits = [{ id: "c:1", score: 0.3 }];
    await handle(ask("unrelated", [], "int3"), f.deps);
    await f.settle();
    expect(f.asked).toHaveLength(2);
    expect(f.asked.at(-1)!.ctx.notes).toEqual([]);
  });

  it("a correction to a private answer is saved but not posted in the channel", async () => {
    const f = fakeDeps();
    f.store.chunks.set("doc1:1:0", chunk("doc1:1:0"));
    f.search.ruleHits = [{ id: "doc1:1:0", score: 0.9 }];
    await handle(ask("secret question", [{ name: "private", type: 5, value: true }]), f.deps);
    await f.settle();
    const res = await body(await handle(interaction({
      type: 5,
      data: { custom_id: Ids.correctModal("int1"), components: [{ type: 1, components: [{ type: 4, custom_id: "correction", value: "Right ruling here" }] }] },
    }), f.deps));
    expect(res.data.flags).toBe(64);
    expect(JSON.stringify(res)).not.toContain("secret question");
    expect(f.store.corrections.size).toBe(1);
    await f.settle();
    expect(f.search.upserted).toEqual([]); // not used in other members' answers
  });

  it("a redelivered queue job doesn't overwrite the answer", async () => {
    const f = await answered();
    const { answerJob } = await import("../src/handlers");
    await answerJob({ interactionId: "int1", applicationId: APP_ID, token: "tok", userId: "u1", question: "q", isPrivate: false, enqueuedAt: 1_000_000 }, f.deps);
    expect(f.asked).toHaveLength(1);
    expect(f.edits).toHaveLength(1);
  });

  it("skips jobs whose interaction token has expired", async () => {
    const f = fakeDeps();
    const { answerJob } = await import("../src/handlers");
    await answerJob({ interactionId: "x", applicationId: APP_ID, token: "tok", userId: "u1", question: "q", isPrivate: false, enqueuedAt: 1_000_000 - 15 * 60 * 1000 }, f.deps);
    expect(f.edits).toHaveLength(0);
  });

  it("refuses to work outside the allowed server", async () => {
    const f = fakeDeps({ allowedGuildId: "home" });
    const res = await body(await handle(interaction({ guild_id: "elsewhere", type: 3, data: { custom_id: Ids.verify(1) } }), f.deps));
    expect(res.data.content).toContain("isn't set up for this server");
    expect((await body(await handle(interaction({ type: 1, guild_id: "elsewhere" }), f.deps))).type).toBe(ResponseType.PONG);
  });

  it("error messages can't be corrected", async () => {
    const f = fakeDeps({ ask: async () => { throw new Error("boom"); } });
    f.store.chunks.set("doc1:1:0", chunk("doc1:1:0"));
    f.search.ruleHits = [{ id: "doc1:1:0", score: 0.9 }];
    await handle(ask("q"), f.deps);
    await f.settle();
    const res = await body(await handle(interaction({ type: 3, data: { custom_id: Ids.correct("int1") } }), f.deps));
    expect(res.type).toBe(ResponseType.CHANNEL_MESSAGE);
    expect(f.store.answers.get("int1")!.message_id).toBeNull();
  });

  it("the message menu command only works on this bot's answers", async () => {
    const f = await answered();
    const onOther = interaction({
      data: { name: "Correct this answer", type: 3, target_id: "m9",
        resolved: { messages: { m9: { id: "m9", author: { id: "someone-else", username: "x" } } } } },
    });
    expect((await body(await handle(onOther, f.deps))).data.content).toContain("only correct this bot's answers");

    const onOurs = interaction({
      data: { name: "Correct this answer", type: 3, target_id: "msg-1",
        resolved: { messages: { "msg-1": { id: "msg-1", author: { id: APP_ID, username: "bot" } } } } },
    });
    expect((await body(await handle(onOurs, f.deps))).type).toBe(ResponseType.MODAL);
  });

  it("only moderators can verify, and rejected notes stop being used", async () => {
    const f = await answered();
    const id = await f.store.addCorrection({
      answerId: "int1", question: "q", correction: "fix", reference: null, authorId: "u1", authorName: "Alice",
      docVersions: {}, createdAt: "x",
    });
    const press = (perms: string, kind: "verify" | "reject") => interaction({
      type: 3, data: { custom_id: Ids[kind](id) },
      member: { user: { id: "mod", username: "mod" }, roles: [], permissions: perms },
    });

    const denied = await body(await handle(press("0", "verify"), f.deps));
    expect(denied.data.content).toContain("Only moderators");
    expect(f.store.corrections.get(id)!.status).toBe("active");

    const res = await body(await handle(press(MANAGE_MESSAGES.toString(), "reject"), f.deps));
    expect(res.type).toBe(ResponseType.UPDATE_MESSAGE);
    expect(f.store.corrections.get(id)!.status).toBe("rejected");
    expect(await f.store.getCorrections([id])).toEqual([]);
    await f.settle();
    expect(f.search.deleted).toEqual([id]);
  });

  it("a judge role can verify without Manage Messages", async () => {
    const f = fakeDeps({ judgeRoleId: "judges" });
    const id = await f.store.addCorrection({
      answerId: null, question: "q", correction: "fix", reference: null, authorId: "u1", authorName: "A",
      docVersions: {}, createdAt: "x",
    });
    await handle(interaction({ type: 3, data: { custom_id: Ids.verify(id) },
      member: { user: { id: "j", username: "j" }, roles: ["judges"], permissions: "0" } }), f.deps);
    expect(f.store.corrections.get(id)!.status).toBe("verified");
  });

  it("keeps a note withdrawn by its forgotten author rejected, and retires its buttons", async () => {
    const f = fakeDeps({ judgeRoleId: "judges" });
    const id = await f.store.addCorrection({
      answerId: null, question: "q", correction: "fix", reference: null, authorId: "u1", authorName: "A",
      docVersions: {}, createdAt: "x",
    });
    Object.assign(f.store.corrections.get(id)!, { status: "rejected", reviewed_by: "forgotten" });
    const res = await body(await handle(interaction({ type: 3, data: { custom_id: Ids.verify(id) },
      member: { user: { id: "j", username: "j" }, roles: ["judges"], permissions: "0" } }), f.deps));
    expect(res.type).toBe(ResponseType.UPDATE_MESSAGE);
    expect(res.data.components[0].components[0]).toMatchObject({ label: "Withdrawn: its author was wiped", disabled: true });
    expect(f.store.corrections.get(id)!.status).toBe("rejected");

    // Withdrawn between reading the note and writing the verdict: the write refuses, and the card says so.
    Object.assign(f.store.corrections.get(id)!, { status: "active", reviewed_by: null });
    f.store.reviewCorrection = async () => false;
    const raced = await body(await handle(interaction({ type: 3, data: { custom_id: Ids.verify(id) },
      member: { user: { id: "j", username: "j" }, roles: ["judges"], permissions: "0" } }), f.deps));
    expect(raced.data.components[0].components[0].label).toBe("Withdrawn: its author was wiped");
  });

  it("records votes, one per member", async () => {
    const f = await answered();
    await handle(interaction({ type: 3, data: { custom_id: Ids.voteUp("int1") } }), f.deps);
    await handle(interaction({ type: 3, data: { custom_id: Ids.voteDown("int1") } }), f.deps);
    expect([...f.store.votes.entries()]).toEqual([["int1/u1", -1]]);
  });
});

describe("follow-up questions", () => {
  async function answered(isPrivate = false) {
    const f = fakeDeps();
    f.store.chunks.set("doc1:12:0", chunk("doc1:12:0"));
    f.search.ruleHits = [{ id: "doc1:12:0", score: 0.9 }];
    await handle(ask("Can I shoot a Lone Operative?", isPrivate ? [{ name: "private", type: 5, value: true }] : []), f.deps);
    await f.settle();
    return f;
  }

  function submitFollowUp(value: string, userId = "u9", id = "int5") {
    return interaction({
      id, type: 5,
      member: { user: { id: userId, username: "alex", global_name: "Alex" }, roles: [], permissions: "0" },
      data: { custom_id: Ids.followUpModal("int1"), components: [{ type: 1, components: [{ type: 4, custom_id: "question", value }] }] },
    });
  }

  it("the Ask a follow-up button opens a form for the next question", async () => {
    const f = await answered();
    const res = await body(await handle(interaction({ type: 3, data: { custom_id: Ids.followUp("int1") } }), f.deps));
    expect(res.type).toBe(ResponseType.MODAL);
    expect(res.data.custom_id).toBe("morem:int1");
    expect(res.data.components[0].components[0].custom_id).toBe("question");
  });

  it("answers the follow-up with the earlier question and answer as context, searching with both", async () => {
    const f = await answered();
    const res = await body(await handle(submitFollowUp("What about at a tournament?"), f.deps));
    expect(res.type).toBe(ResponseType.DEFERRED_CHANNEL_MESSAGE);
    expect(res.data.flags).toBeUndefined();
    await f.settle();
    const asked = f.asked.at(-1)!;
    expect(asked.question).toBe("What about at a tournament?");
    expect(asked.followUp).toEqual({ previousQuestion: "Can I shoot a Lone Operative?", previousAnswer: "Yes, see." });
    expect(f.search.embedded.at(-1)).toContain("What about at a tournament?\n(Follow-up to: Can I shoot a Lone Operative?)");
    const msg = f.edits.at(-1)! as any;
    // No server and channel ids in this interaction, so no link; still marked as a follow-up.
    expect(msg.content).toBe("**<@u9> asked a follow-up:**\n> What about at a tournament?");
    expect(f.store.answers.get("int5")!.message_id).toBe(`msg-${f.edits.length}`);
  });

  it("a follow-up to a follow-up keeps the chain short enough to save", async () => {
    const f = await answered();
    await handle(submitFollowUp("x".repeat(1000)), f.deps);
    await f.settle();
    const second = interaction({
      id: "int6", type: 5,
      data: { custom_id: Ids.followUpModal("int5"), components: [{ type: 1, components: [{ type: 4, custom_id: "question", value: "And in a Doubles game?" }] }] },
    });
    await handle(second, f.deps);
    await f.settle();
    const saved = f.store.answers.get("int6")!.question;
    expect(saved.startsWith("And in a Doubles game?\n(Follow-up to: ")).toBe(true);
    expect(saved.length).toBeLessThan(600);
    expect(f.asked.at(-1)!.followUp).toMatchObject({ previousQuestion: f.store.answers.get("int5")!.question });
  });

  it("a follow-up to a private answer stays private, and only its asker can send one", async () => {
    const f = await answered(true);
    const other = await body(await handle(submitFollowUp("And then?", "someone-else"), f.deps));
    expect(other.data.flags).toBe(64);
    expect(other.data.content).toContain("private");
    await f.settle();
    expect(f.asked).toHaveLength(1);

    f.store.answers.get("int1")!.message_id = "1580259651419906208";
    const submit = submitFollowUp("And then?", "u1");
    submit.guild_id = "1472109229916684288";
    submit.channel_id = "1542623067904278589";
    const own = await body(await handle(submit, f.deps));
    expect(own.type).toBe(ResponseType.DEFERRED_CHANNEL_MESSAGE);
    expect(own.data.flags).toBe(64);
    await f.settle();
    // An ephemeral answer can't be opened by a link.
    expect(f.edits.at(-1)!.content).toBe("**<@u1> asked a follow-up:**\n> And then?");
    expect(f.store.answers.get("int5")!.is_private).toBe(1);
    expect(f.asked.at(-1)!.followUp).toMatchObject({ previousQuestion: "Can I shoot a Lone Operative?" });
  });

  it("a private answer's text never reaches a public follow-up", async () => {
    const f = await answered(true);
    const { answerJob } = await import("../src/handlers");
    await answerJob({
      interactionId: "int7", applicationId: APP_ID, token: "tok", userId: "u1", question: "And then?", isPrivate: false,
      enqueuedAt: 1_000_000, followUpTo: "int1",
    }, f.deps);
    expect(f.asked.at(-1)!.followUp).toBeUndefined();
    expect(f.store.answers.get("int7")!.question).toBe("And then?");
  });

  it("a Correct this question whose answer fails gets the apology without the follow-up notice", async () => {
    const f = await answered();
    f.setVerdict({ kind: "question", correction: "", reference: "", quip: "" });
    f.deps.ask = async () => { throw new Error("overloaded"); };
    await handle(interaction({
      id: "int9", type: 5,
      data: { custom_id: Ids.correctModal("int1"), components: [{ type: 1, components: [{ type: 4, custom_id: "correction", value: "right, but what about tournaments?" }] }] },
    }), f.deps);
    await f.settle();
    const content = f.edits.at(-1)!.content!;
    expect(content).toContain("something went wrong");
    expect(content).not.toContain("not a correction");
  });

  it("an answer that is gone can't be followed up", async () => {
    const f = await answered();
    const res = await body(await handle(interaction({
      id: "int8", type: 5,
      data: { custom_id: Ids.followUpModal("nope"), components: [{ type: 1, components: [{ type: 4, custom_id: "question", value: "And then?" }] }] },
    }), f.deps));
    expect(res.data.content).toContain("no longer on record");
  });
});
