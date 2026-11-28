// The cron trigger (every 15 minutes): announce changes that just went live, then read feedback.

import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_MODEL } from "./answer";
import { botApi, matchChannel, type BotApi } from "./botApi";
import { classifyReply } from "./classify";
import { collectFeedback } from "./feedback";
import { d1FeedbackStore } from "./feedbackStore";
import type { Env } from "./index";
import { announceReleases, MAX_ITEMS_PER_POST, writeWithClaude, type CastMember } from "./release";
import notes from "./release-notes.json";
import type { ReleaseNotesFile } from "./releaseNotes";
import { cloudflareSearch } from "./retrieve";
import { d1Store } from "./store";

const LOCK = "scheduled";
/**
 * Longer than a run can take: at most 2 announcement calls and 3 reply sorts, each cut off at
 * CLAUDE_TIMEOUT_MS (1 minute, no retries), plus Discord and D1. A crashed run's lock frees itself after this.
 */
const LOCK_TTL_MS = 14 * 60 * 1000;
/** The Workers Free plan allows 50 outbound requests per invocation; keep a margin for D1/AI bindings and retries. */
const REQUEST_BUDGET = 40;
const CLAUDE_TIMEOUT_MS = 60 * 1000;

/** Names for the members a release note mentions, from the server. Tidbits come from the member roster once it exists. */
export function discordCast(api: BotApi, budget: { left: number }): (ids: string[]) => Promise<CastMember[]> {
  return async (ids) => {
    const out: CastMember[] = [];
    for (const id of ids.slice(0, MAX_ITEMS_PER_POST * 2)) {
      if (budget.left <= 0) break;
      budget.left--;
      const name = await api.memberName(id).catch(() => null);
      if (name) out.push({ id, name, tidbits: [] });
    }
    return out;
  };
}

export async function runScheduled(env: Env): Promise<void> {
  const botToken = env.DISCORD_BOT_TOKEN?.trim();
  const guildId = env.ALLOWED_GUILD_ID?.trim();
  if (!botToken || !guildId) {
    console.log(JSON.stringify({ event: "scheduled_skipped", reason: "DISCORD_BOT_TOKEN and ALLOWED_GUILD_ID are needed" }));
    return;
  }
  const feedback = d1FeedbackStore(env.DB);
  const lock = await feedback.acquireLock(LOCK, Date.now(), LOCK_TTL_MS);
  if (lock === null) {
    console.log(JSON.stringify({ event: "scheduled_skipped", reason: "previous run still going" }));
    return;
  }
  try {
    const api = botApi(botToken, guildId);
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: CLAUDE_TIMEOUT_MS, maxRetries: 0 });
    const model = env.CLAUDE_MODEL || DEFAULT_MODEL;
    const budget = { left: REQUEST_BUDGET };
    const now = () => new Date().toISOString();

    const channelName = env.RELEASE_CHANNEL?.trim();
    try {
      await announceReleases({
        items: (notes as ReleaseNotesFile).items,
        store: feedback,
        write: (system, user) => {
          budget.left--;
          return writeWithClaude(client, model, system, user);
        },
        lookupCast: discordCast(api, budget),
        post: async (content) => {
          if (!channelName) return null; // posting is off: the post is only logged
          budget.left -= 2;
          const found = matchChannel(await api.listChannels(), channelName);
          if ("error" in found) throw new Error(found.error);
          return api.postMessage(found.channel.id, { content });
        },
        builderName: env.BUILDER_NAME?.trim() || "Builder",
        now,
      });
    } catch (err) {
      // Never let an announcement problem stop feedback collection.
      console.error(JSON.stringify({ event: "release_job_failed", error: String(err) }));
    }

    await collectFeedback({
      store: d1Store(env.DB),
      feedback,
      api,
      search: cloudflareSearch(env),
      classify: (q, a, r) => classifyReply(client, model, q, a, r),
      now,
      nowMs: () => Date.now(),
      guildId,
      budget,
    });
  } finally {
    await feedback.releaseLock(LOCK, lock);
  }
}
