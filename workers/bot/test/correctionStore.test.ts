import { describe, expect, it } from "vitest";
import { d1Store } from "../src/store";
import { sqliteD1 } from "./d1-sqlite";

const base = {
  answerId: null, question: "q", correction: "Only within 12 inches.", reference: null, authorId: "u1", authorName: "A",
  docVersions: {}, createdAt: "2026-12-08T00:00:00.000Z",
};

describe("bot_corrections screening (real SQL)", () => {
  it("saves one correction per Correct this form, however often it is saved", async () => {
    const { d1 } = sqliteD1();
    const store = d1Store(d1);
    const a = await store.addCorrection({ ...base, interactionId: "i1", heldAs: "pending", screen: "correction" });
    const b = await store.addCorrection({ ...base, interactionId: "i1", heldAs: "pending", screen: "correction" });
    expect(b).toBe(a);
    // Corrections without a form (replies) never clash.
    const c = await store.addCorrection(base);
    const d = await store.addCorrection(base);
    expect(new Set([a, c, d]).size).toBe(3);
    expect(await store.getCorrectionByInteraction("i1")).toMatchObject({ id: a, status: "rejected", reviewed_by: "pending", screen: "correction" });
  });

  it("a pending correction counts only once activated, and never after a moderator or the screen got there", async () => {
    const { d1 } = sqliteD1();
    const store = d1Store(d1);
    const id = await store.addCorrection({ ...base, interactionId: "i1", heldAs: "pending" });
    expect(await store.getCorrections([id])).toEqual([]);
    expect(await store.activateCorrection(id)).toBe(true);
    expect((await store.getCorrections([id]))[0]).toMatchObject({ status: "active", reviewed_by: null });
    expect(await store.activateCorrection(id)).toBe(false);

    const joke = await store.addCorrection({ ...base, interactionId: "i2", heldAs: "screen", screen: "joke" });
    expect(await store.activateCorrection(joke)).toBe(false);
    expect(await store.getCorrections([joke])).toEqual([]);
  });
});
