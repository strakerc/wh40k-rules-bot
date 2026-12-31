// Which Claude model the bot uses. It keeps itself on the newest Opus: once a day the cron asks Anthropic's Models API
// what there is, has a newer Opus answer a test question exactly as a member's would be answered, and moves to it only
// if that answer is right. A model that fails stays unused, and is tested again the next day.
// CLAUDE_MODEL turns this off: the bot then uses that model and nothing else.

import Anthropic from "@anthropic-ai/sdk";
import { askClaude, DEFAULT_MODEL } from "./answer";
import type { Context } from "./retrieve";

/** A little under a day, so the check doesn't drift later with every run. */
export const CHECK_EVERY_MS = 23.5 * 60 * 60 * 1000;
/** When Anthropic didn't answer, or the model in use is gone, the next check comes this soon instead. */
export const RETRY_AFTER_MS = 60 * 60 * 1000;

/**
 * [major, minor] of a released Opus ("claude-opus-5-6", "claude-opus-6", or an older id ending in its date), or null
 * for any other id: other families, and variants like a preview or "-fast".
 */
export function opusVersion(id: string): [number, number] | null {
  const m = /^claude-opus-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : null;
}

/** True when `a` is a later Opus than `b`. False when either isn't an Opus. */
export function isNewerOpus(a: string, b: string): boolean {
  const [x, y] = [opusVersion(a), opusVersion(b)];
  return !!x && !!y && (x[0] - y[0] || x[1] - y[1]) > 0;
}

/**
 * The models worth testing, best first: every Opus open to new users that is later than the one in use. If the one in
 * use has been retired (it is no longer listed), the others from the default up count too, since answers fail with it.
 */
export function candidates(listed: Pick<Anthropic.ModelInfo, "id" | "line" | "lifecycle">[], using: string): string[] {
  const gone = !listed.some((m) => m.id === using);
  return listed
    .filter((m) => m.line === "opus" && m.lifecycle === "active" && opusVersion(m.id) !== null)
    .map((m) => m.id)
    .filter((id) => id !== using && (isNewerOpus(id, using) || (gone && !isNewerOpus(DEFAULT_MODEL, id))))
    .sort((x, y) => (isNewerOpus(x, y) ? -1 : isNewerOpus(y, x) ? 1 : 0));
}

/**
 * The models to test in this check: the newest, then one of the others, a different one each `turn`, so two that keep
 * failing never hide a third that would pass. Only two, to keep the cron run inside its request limit.
 */
export function toTest(models: string[], turn: number): string[] {
  const [newest, ...others] = models;
  return newest === undefined ? [] : others.length ? [newest, others[turn % others.length]!] : [newest];
}

export interface ModelStore {
  /** The model the bot last moved to, if any. */
  current(): Promise<string | null>;
  /** Claims a check when the last one started at or before `cutoff`. True only for the run that claimed it. */
  claimCheck(at: string, cutoff: string): Promise<boolean>;
  /**
   * Records how the check ended. `moveTo` moves the bot to a better model; `checkedAt` backdates the check, so the next
   * one comes sooner.
   */
  finishCheck(result: string, then?: { moveTo?: { model: string; at: string }; checkedAt?: string }): Promise<void>;
}

export function d1ModelStore(db: D1Database): ModelStore {
  return {
    async current() {
      return (await db.prepare("SELECT model FROM bot_model WHERE id = 1").first<{ model: string | null }>())?.model ?? null;
    },
    async claimCheck(at, cutoff) {
      const r = await db.prepare(
        "INSERT INTO bot_model (id, checked_at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET checked_at = excluded.checked_at WHERE checked_at <= ?",
      ).bind(at, cutoff).run();
      return (r.meta.changes ?? 0) > 0;
    },
    async finishCheck(result, { moveTo, checkedAt } = {}) {
      await db.prepare(
        "UPDATE bot_model SET result = ?, model = COALESCE(?, model), switched_at = COALESCE(?, switched_at), checked_at = COALESCE(?, checked_at) WHERE id = 1",
      ).bind(result, moveTo?.model ?? null, moveTo?.at ?? null, checkedAt ?? null).run();
    },
  };
}

/** The later of the model the bot moved to and the default. Throws when D1 can't be read. */
async function modelInUse(store: Pick<ModelStore, "current">): Promise<string> {
  const moved = await store.current();
  return moved && isNewerOpus(moved, DEFAULT_MODEL) ? moved : DEFAULT_MODEL;
}

/** The model to answer with now: the pinned one, else the one in use, else (D1 can't be read) the default. Never throws. */
export async function currentModel(store: Pick<ModelStore, "current">, pinned?: string): Promise<string> {
  if (pinned?.trim()) return pinned.trim();
  try {
    return await modelInUse(store);
  } catch (err) {
    console.error(JSON.stringify({ event: "model_lookup_failed", using: DEFAULT_MODEL, error: String(err) }));
    return DEFAULT_MODEL;
  }
}

/** currentModel, looked up at most once per invocation (one D1 query) and only if Claude is needed. */
export function modelLookup(env: { DB: D1Database; CLAUDE_MODEL?: string }): () => Promise<string> {
  let found: Promise<string> | undefined;
  return () => (found ??= currentModel(d1ModelStore(env.DB), env.CLAUDE_MODEL));
}

/**
 * The test question. The rule is made up, so the answer can only come from the sources, and the update changes it, so
 * a right answer needs what every real one does: the output format, a citation, and the update winning over the rule.
 * At 10" the old wording says no and the updated one yes.
 */
const TEST_QUESTION = "My unit is 10\" away from the model with Beacon Relay. Can it re-roll Hit rolls of 1 from that ability? Start your answer with yes or no.";
const testSource = { docVersion: "test", page: 1, url: "https://example.com/" };
const TEST_CONTEXT: Context = {
  sources: [
    {
      ...testSource, key: "S1", chunkId: "test:1", docId: "test-faction", docTitle: "Test Faction", heading: "Beacon Relay",
      text: "Beacon Relay: While a friendly unit is within 6\" of this model, that unit can re-roll Hit rolls of 1.",
      kind: "faction-rules", updated: "2026-06-01",
    },
    {
      ...testSource, key: "S2", chunkId: "test:2", docId: "test-update", docTitle: "Test Faction Rules Updates", heading: "Beacon Relay",
      text: "Beacon Relay ability. Change to: \"While a friendly unit is within 14\" of this model, that unit can re-roll Hit rolls of 1.\"",
      kind: "rules-update", updated: "2026-09-01",
    },
  ],
  notes: [],
};

/** Has the model answer the test question the way members' questions are answered. Throws, saying why, if it won't do. */
export async function testModel(client: Anthropic, model: string): Promise<void> {
  const a = await askClaude(client, TEST_QUESTION, TEST_CONTEXT, model);
  // A refused question is answered by a fallback model, which says nothing about this one.
  if (a.model !== model && !a.model.startsWith(`${model}-20`)) throw new Error(`answered by ${a.model} instead`);
  if (!/^\W*yes\b/i.test(a.answer)) throw new Error("gave the wrong ruling on the test question");
  if (!a.sourceKeys.includes("S2")) throw new Error("didn't cite the rule on the test question");
}

/** Anthropic being busy, down or out of reach passes by itself; a refused request won't. */
function temporary(err: unknown): boolean {
  return err instanceof Anthropic.APIError && (err.status === undefined || err.status === 408 || err.status === 429 || err.status >= 500);
}

export type ModelCheck = "pinned" | "not_due" | "up_to_date" | "switched" | "failed";

export interface ModelCheckDeps {
  client: Anthropic;
  store: ModelStore;
  pinned?: string;
  nowMs?: () => number;
}

/**
 * The daily check. At most 3 D1 queries and 5 requests: the list, and two tests that may each be resent once.
 * Never throws: failures are logged and kept with the result.
 */
export async function checkForNewerModel(d: ModelCheckDeps): Promise<ModelCheck> {
  if (d.pinned?.trim()) return "pinned";
  const nowMs = d.nowMs ?? Date.now;
  const failures: string[] = [];
  let retryAt: string | undefined;
  const retrySoon = () => { retryAt = new Date(nowMs() - CHECK_EVERY_MS + RETRY_AFTER_MS).toISOString(); };
  const failed = (what: string, err: unknown) => {
    console.error(JSON.stringify({ event: "model_check_failed", what, error: String(err) }));
    failures.push(`${what} failed: ${String(err).slice(0, 300)}`);
    if (temporary(err)) retrySoon();
  };
  try {
    const started = nowMs();
    if (!(await d.store.claimCheck(new Date(started).toISOString(), new Date(started - CHECK_EVERY_MS).toISOString()))) return "not_due";
    const using = await modelInUse(d.store); // a guess here could move the bot back to an older model
    // Without a lifecycle filter the list leaves out only retired models. One page holds far more than there are.
    const listed = (await d.client.models.list({ limit: 1000 })).data;
    const gone = !listed.some((m) => m.id === using);
    if (gone) {
      failed(using, "the model in use is no longer offered");
      retrySoon(); // no answer works until the bot has moved
    }
    const turn = Math.floor(started / (gone ? RETRY_AFTER_MS : 24 * 60 * 60 * 1000)); // as often as it checks
    for (const model of toTest(candidates(listed, using), turn)) {
      try {
        await testModel(d.client, model);
      } catch (err) {
        failed(model, err);
        continue;
      }
      await d.store.finishCheck([`moved from ${using} to ${model}`, ...failures].join("; "), { moveTo: { model, at: new Date(nowMs()).toISOString() }, checkedAt: retryAt });
      console.log(JSON.stringify({ event: "model_switched", from: using, to: model }));
      return "switched";
    }
    await d.store.finishCheck([failures.length ? `staying on ${using}` : `up to date: ${using}`, ...failures].join("; "), { checkedAt: retryAt });
    return failures.length ? "failed" : "up_to_date";
  } catch (err) {
    failed("check", err);
    retrySoon(); // no model was tested, so trying again costs nothing
    await d.store.finishCheck(failures.join("; "), { checkedAt: retryAt }).catch(() => undefined); // already logged; the bot stays on the model it has
    return "failed";
  }
}
