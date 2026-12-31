// The cron trigger (every 5 minutes): queue follow-up answers to corrections, then read feedback. Every third run
// (every 15 minutes) also announces changes that just went live and, on the runs without the roster sync, picks up
// callbacks from public chat.

import Anthropic from "@anthropic-ai/sdk";
import { botApi, DiscordHttpError, matchChannel, RateLimitedError, type BotApi } from "./botApi";
import { classifyReply } from "./classify";
import { d1ChatStore, learnFromChat, pickCallbacks } from "./callbacks";
import { collectFeedback, type Budget } from "./feedback";
import { d1FeedbackStore, type ReleaseStore } from "./feedbackStore";
import { d1FollowupStore, queueFollowups } from "./followups";
import { d1MemberStore, type MemberStore } from "./members";
import type { Env } from "./index";
import { modelLookup } from "./model";
import { announceReleases, MAX_ITEMS_PER_POST, NotSentError, writeWithClaude, type CastMember } from "./release";
import notes from "./release-notes.json";
import type { ReleaseNotesFile } from "./releaseNotes";
import { cloudflareSearch } from "./retrieve";
import { d1Store } from "./store";

const LOCK = "scheduled";
/**
 * Longer than a run can take: the feedback job starts nothing new after FEEDBACK_DEADLINE_MS, and every
 * Claude and Discord call has a timeout (the longest run, the roster sync and an announcement written twice, is
 * about 7 minutes). A crashed run's lock frees itself after this, so it holds up only the next run.
 */
const LOCK_TTL_MS = 9 * 60 * 1000;
/**
 * The Workers Free plan allows 50 outbound requests and 50 D1 queries per invocation. Keep a margin, and room
 * for the roster sync that runs first every other time (a few of each). Every statement in a D1 batch is counted.
 */
const REQUEST_BUDGET = 40;
const QUERY_BUDGET = 42;
/** Sorting a reply is a short call. */
const CLAUDE_TIMEOUT_MS = 60 * 1000;
/** Writing an announcement runs at high effort, so it gets longer. */
const RELEASE_TIMEOUT_MS = 3 * 60 * 1000;
/**
 * No new feedback step starts after this long into the run (counted from before the roster sync). The longest
 * step after it (a reply sort: Claude, then two Discord calls of at most 15 seconds each) ends about 4.5 minutes
 * in, so the next run, 5 minutes later, usually finds the lock free. What is left waits for that run.
 */
const FEEDBACK_DEADLINE_MS = 3 * 60 * 1000;
/**
 * Learning callbacks from chat runs on the runs without the roster sync, with its own share of the invocation's
 * limits: the room the sync would otherwise use (REQUEST_BUDGET + CHAT_BUDGET stays under 50, and so do queries).
 * It is skipped when announcing took so long that it could push the feedback job past its deadline.
 */
const CHAT_BUDGET: Budget = { requests: 8, queries: 5 };
const CHAT_START_BY_MS = 2 * 60 * 1000;
const CHAT_CLAUDE_TIMEOUT_MS = 90 * 1000;

/** A callback picked up from chat this recently can earn its member a cameo in an announcement. */
export const CAMEO_DAYS = 14;

function firstName(humanName: string | null, displayName: string | null): string | undefined {
  // The first name reads best in a joke ("Dave", not "Dave Smith").
  return humanName?.trim().split(/\s+/)[0] || displayName?.trim() || undefined;
}

/**
 * Names and tidbits for the members a release note mentions, from the member roster. The roster has every
 * member of the server except those who asked to be forgotten, so anyone missing is left out and called "a member".
 * With `recentCallbacks`, one other member with something funny picked up from chat lately is added as a cameo.
 */
export function rosterCast(
  members: Pick<MemberStore, "getMembers"> & Partial<Pick<MemberStore, "recentCallbacks">>,
  budget: Budget,
  opts: { nowMs?: () => number; builderName?: string } = {},
): (ids: string[]) => Promise<CastMember[]> {
  const nowMs = opts.nowMs ?? Date.now;
  return async (wanted) => {
    const ids = [...new Set(wanted)].slice(0, MAX_ITEMS_PER_POST * 2);
    const cast: CastMember[] = [];
    if (ids.length) {
      budget.queries -= 2; // the members and their tidbits
      for (const m of await members.getMembers(ids)) {
        const name = firstName(m.humanName, m.displayName);
        // The post uses only a few tidbits, so shuffle them: every tidbit gets its turn, not just the oldest.
        if (name) cast.push({ id: m.discordId, name, armies: m.armies, tidbits: shuffled(m.tidbits.map((t) => t.text)) });
      }
    }
    if (members.recentCallbacks) {
      budget.queries -= 1;
      const since = new Date(nowMs() - CAMEO_DAYS * 24 * 60 * 60 * 1000).toISOString();
      // Never someone a note names (even past the cast limit), nor anyone sharing a name with the cast or the builder.
      const named = new Set(wanted);
      const taken = new Set([...cast.map((c) => c.name), opts.builderName ?? ""].map((n) => n.trim().split(/\s+/)[0]!.toLowerCase()));
      try {
        const first = (n: string | null) => n?.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
        // The builder is matched on their server name too, since BUILDER_NAME may not be their roster name.
        const pick = (await members.recentCallbacks(since, 5)).find((c) => {
          const name = firstName(c.humanName, c.displayName);
          return name && !named.has(c.discordId) && !taken.has(first(name)) && !taken.has(first(c.displayName));
        });
        if (pick) {
          cast.push({ id: pick.discordId, name: firstName(pick.humanName, pick.displayName)!, armies: pick.armies, tidbits: [pick.text], cameo: true });
        }
      } catch (err) {
        // A cameo is a bonus: the announcement goes out without one.
        console.error(JSON.stringify({ event: "cameo_lookup_failed", error: String(err) }));
      }
    }
    return cast;
  };
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The release store, taking what each call costs from the run's query budget (one query each). */
export function countedReleaseStore(store: ReleaseStore, budget: Budget): ReleaseStore {
  return {
    releaseStatus: (prs) => { if (prs.length) budget.queries--; return store.releaseStatus(prs); },
    recentReleasePosts: (n) => { budget.queries--; return store.recentReleasePosts(n); },
    markSilent: (prs, at) => { budget.queries--; return store.markSilent(prs, at); },
    markPosting: (prs, at) => { budget.queries--; return store.markPosting(prs, at); },
    recordReleases: (prs, r) => { budget.queries--; return store.recordReleases(prs, r); },
    recordReleaseFailure: (prs, at, max) => { budget.queries--; return store.recordReleaseFailure(prs, at, max); },
  };
}

/**
 * A version is announced only once it has been live this long. The deploy checks the new version's health
 * for at most 4 minutes and rolls it back if it fails, and a rolled-back change must never be announced.
 */
export const ANNOUNCE_AFTER_MS = 10 * 60 * 1000;

export function liveLongEnough(versionTimestamp: string | undefined, nowMs: number): boolean {
  const since = versionTimestamp ? Date.parse(versionTimestamp) : NaN;
  return Number.isNaN(since) || nowMs - since >= ANNOUNCE_AFTER_MS; // no timestamp (local runs): don't wait
}

/** Posts in the channel, telling apart a post Discord certainly refused from one that may have gone out. */
async function postIn(api: BotApi, channelName: string, content: string): Promise<{ id: string }> {
  let channels;
  try {
    channels = await api.listChannels();
  } catch (err) {
    throw new NotSentError(String(err)); // nothing was posted yet
  }
  const found = matchChannel(channels, channelName);
  if ("error" in found) throw new NotSentError(found.error);
  try {
    return await api.postMessage(found.channel.id, { content });
  } catch (err) {
    // A 4xx (or a rate limit) is a refusal; a 5xx or no answer (status 0) may have come after Discord took it.
    if (err instanceof RateLimitedError || (err instanceof DiscordHttpError && err.status >= 400 && err.status < 500)) {
      throw new NotSentError(String(err));
    }
    throw err;
  }
}

/**
 * What a cron run at this minute does. The cron fires every 5 minutes: every run does follow-ups and feedback,
 * the :00/:15/:30/:45 runs also announce, and the :00/:30 ones sync the roster first (the others learn from chat).
 */
export function cronPlan(scheduledTimeMs: number): { full: boolean; sync: boolean } {
  const minute = new Date(scheduledTimeMs).getUTCMinutes();
  return { full: minute % 15 < 5, sync: minute % 30 < 5 };
}

/**
 * `first` (the roster sync) runs before the jobs, lock or no lock; its failures are logged, never thrown.
 * `full` adds the 15-minute jobs (announcements, chat callbacks) to the 5-minute ones (follow-ups, feedback).
 */
export async function runScheduled(env: Env, first?: () => Promise<void>, opts: { full?: boolean } = {}): Promise<void> {
  const full = opts.full ?? true;
  const started = Date.now();
  const botToken = env.DISCORD_BOT_TOKEN?.trim();
  const guildId = env.ALLOWED_GUILD_ID?.trim();
  if (!botToken || !guildId) {
    console.log(JSON.stringify({ event: "scheduled_skipped", reason: "DISCORD_BOT_TOKEN and ALLOWED_GUILD_ID are needed" }));
    return;
  }
  // Before the lock, so a problem in the jobs below (or a run still holding it) never stops the roster sync.
  if (first) await first().catch((err) => console.error(JSON.stringify({ event: "scheduled_sync_failed", error: String(err) })));
  // Taking and releasing the lock are 2 queries and looking up the model 1; follow-ups and announcements take what they use, the feedback job the rest.
  const budget: Budget = { requests: REQUEST_BUDGET, queries: QUERY_BUDGET - 3 };
  const now = () => new Date().toISOString();
  // Corrections whose 5-minute window has closed get a follow-up answer, written by the queue consumer. Before the
  // lock, so a long run before this one never holds them up (a correction is claimed once, so two runs can't queue it twice),
  // and before the announcements can spend the budget; it takes at most FOLLOWUP_BUDGET. Never throws.
  await queueFollowups({
    followups: d1FollowupStore(env.DB),
    send: async (job) => void (await env.ANSWERS.send(job)),
    now,
    nowMs: () => Date.now(),
    budget,
  });
  // A run still going holds the lock and this one does nothing more. If that was a :00/:15/:30/:45 run, its
  // announcements and chat callbacks wait for the next one: accepted, since the steps after the deadlines below
  // end well inside 5 minutes on most runs, and an announcement already waits 10 minutes after a deploy.
  const feedback = d1FeedbackStore(env.DB);
  const lock = await feedback.acquireLock(LOCK, Date.now(), LOCK_TTL_MS);
  if (lock === null) {
    console.log(JSON.stringify({ event: "scheduled_skipped", reason: "previous run still going" }));
    return;
  }
  try {
    const api = botApi(botToken, guildId);
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: CLAUDE_TIMEOUT_MS, maxRetries: 0 });
    const releaseClient = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: RELEASE_TIMEOUT_MS, maxRetries: 0 });
    const model = modelLookup(env);

    const channelName = env.RELEASE_CHANNEL?.trim();
    try {
      if (!full) {
        // Announcements run every 15 minutes only.
      } else if (!liveLongEnough(env.CF_VERSION_METADATA?.timestamp, Date.now())) {
        console.log(JSON.stringify({ event: "release_waiting", reason: "this version has only just gone live" }));
      } else {
        await announceReleases({
          items: (notes as ReleaseNotesFile).items,
          silent: (notes as ReleaseNotesFile).silent,
          store: countedReleaseStore(feedback, budget),
          write: async (system, user) => {
            budget.requests--;
            return writeWithClaude(releaseClient, await model(), system, user);
          },
          lookupCast: rosterCast(d1MemberStore(env.DB), budget, { builderName: env.BUILDER_NAME?.trim() || "Builder" }),
          post: async (content) => {
            if (!channelName) return null; // posting is off: the post is only logged
            budget.requests -= 2;
            return postIn(api, channelName, content);
          },
          builderName: env.BUILDER_NAME?.trim() || "Builder",
          now,
        });
      }
    } catch (err) {
      // Never let an announcement problem stop feedback collection.
      console.error(JSON.stringify({ event: "release_job_failed", error: String(err) }));
    }

    if (full && !first && Date.now() - started < CHAT_START_BY_MS) {
      const chatClient = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: CHAT_CLAUDE_TIMEOUT_MS, maxRetries: 0 });
      // Never throws: its own failures are logged and it carries on next run.
      await learnFromChat({
        api,
        store: d1ChatStore(env.DB),
        classify: async (transcript) => pickCallbacks(chatClient, await model(), transcript),
        now,
        nowMs: () => Date.now(),
        guildId,
        budget: { ...CHAT_BUDGET },
      });
    }

    await collectFeedback({
      store: d1Store(env.DB),
      feedback,
      api,
      search: cloudflareSearch(env),
      classify: async (q, a, r) => classifyReply(client, await model(), q, a, r),
      now,
      nowMs: () => Date.now(),
      guildId,
      budget,
      deadlineMs: started + FEEDBACK_DEADLINE_MS,
    });
  } finally {
    await feedback.releaseLock(LOCK, lock);
  }
}
