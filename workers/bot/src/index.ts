import Anthropic from "@anthropic-ai/sdk";
import { askClaude } from "./answer";
import { handleAnnounce } from "./announce";
import { editOriginal, verifySignature, type Interaction } from "./discord";
import { answerJob, correctionJob, handle, isCorrectionJob, type AnswerJob, type CorrectionJob, type Deps } from "./handlers";
import { classifyReply } from "./classify";
import { botApi } from "./botApi";
import { d1DispatchStore, dispatchWahapediaRefresh } from "./dispatch";
import { d1FollowupStore, followupJob, isFollowupJob, type FollowupJob } from "./followups";
import { isMatchupJob, matchupDeps, matchupJob, type MatchupJob } from "./matchup";
import { checkForNewerModel, d1ModelStore, modelLookup } from "./model";
import { cloudflareSearch } from "./retrieve";
import { cronPlan, runScheduled } from "./scheduled";
import { d1Store } from "./store";
import { d1MemberStore } from "./members";
import { d1GlossaryStore } from "./glossaryStore";
import { scheduledSync, syncMembers, type SyncDeps } from "./sync";

export interface Env {
  DB: D1Database;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  NOTES_INDEX: VectorizeIndex;
  ANSWERS: Queue<QueueJob>;
  DISCORD_PUBLIC_KEY: string;
  ANTHROPIC_API_KEY: string;
  /** Optional: a Claude model id to stay on. Empty: the bot keeps itself on the newest Opus (model.ts). */
  CLAUDE_MODEL?: string;
  JUDGE_ROLE_ID?: string;
  ALLOWED_GUILD_ID?: string;
  /** Optional: lets maintainers post as the bot via POST /admin/announce. */
  ADMIN_TOKEN?: string;
  DISCORD_BOT_TOKEN?: string;
  /** Channel (name or id) where new versions are announced. Empty: announcements are only logged. */
  RELEASE_CHANNEL?: string;
  /** Who built the bot; the announcements tease them by default. */
  BUILDER_NAME?: string;
  DISCORD_APPLICATION_ID?: string;
  /**
   * Optional: a GitHub token that may start workflows in strakerc/wh40k-rules-data (Actions: write). The cron
   * uses it to start the nightly Wahapedia refresh. Without it, the refresh only runs when started by hand.
   */
  GITHUB_DISPATCH_TOKEN?: string;
  CF_VERSION_METADATA?: { id: string; timestamp?: string };
}

/** The answers queue carries /rules and /matchup questions, corrections to screen, and follow-ups to corrected answers. */
export type QueueJob = AnswerJob | FollowupJob | MatchupJob | CorrectionJob;

const MAX_BODY_BYTES = 64 * 1024;
/**
 * Discord's interaction token lasts 15 minutes. Worst case the SDK spends timeout × (retries + 1) = 8 minutes
 * plus retry backoff (up to a minute), which leaves room for queue delay, retrieval and posting an error.
 * A second look (secondLook.ts) has its own limits, so the two together fit as well.
 */
const CLAUDE_TIMEOUT_MS = 4 * 60 * 1000;
const CLAUDE_MAX_RETRIES = 1;
/** The daily check of a newer model asks one short question. */
const MODEL_CHECK_TIMEOUT_MS = 2 * 60 * 1000;

function syncDeps(env: Env): SyncDeps {
  return {
    db: env.DB,
    members: d1MemberStore(env.DB),
    botToken: env.DISCORD_BOT_TOKEN?.trim() || undefined,
    applicationId: env.DISCORD_APPLICATION_ID || undefined,
    guildId: env.ALLOWED_GUILD_ID || undefined,
    now: () => new Date().toISOString(),
  };
}

function deps(env: Env, ctx: ExecutionContext): Deps {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: CLAUDE_TIMEOUT_MS, maxRetries: CLAUDE_MAX_RETRIES });
  const model = modelLookup(env);
  return {
    store: d1Store(env.DB),
    search: cloudflareSearch(env),
    ask: async (question, context, followUp) => askClaude(client, question, context, await model(), followUp),
    classify: async (question, answer, text) => classifyReply(client, await model(), question, answer, text),
    editOriginal: (appId, token, msg) => editOriginal(appId, token, msg),
    enqueueAnswer: async (job) => void (await env.ANSWERS.send(job)),
    defer: (work) => ctx.waitUntil(work),
    now: () => new Date().toISOString(),
    nowMs: () => Date.now(),
    judgeRoleId: env.JUDGE_ROLE_ID || undefined,
    allowedGuildId: env.ALLOWED_GUILD_ID || undefined,
    members: d1MemberStore(env.DB),
    glossary: d1GlossaryStore(env.DB),
    syncMembers: env.DISCORD_BOT_TOKEN?.trim() && env.ALLOWED_GUILD_ID ? () => syncMembers(syncDeps(env)) : undefined,
  };
}

async function health(env: Env): Promise<Response> {
  try {
    // The tables exist (the migrations ran); constant cost, whatever their size.
    await env.DB.prepare("SELECT (SELECT 1 FROM bot_answers LIMIT 1) AS a, (SELECT 1 FROM bot_releases LIMIT 1) AS r, (SELECT 1 FROM bot_followups LIMIT 1) AS f").first();
    return Response.json({ ok: true, version: env.CF_VERSION_METADATA?.id ?? null });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") return new Response("wh40k rules bot is running");
    // Used by the deploy workflow to check a new version can reach its database and tables.
    if (req.method === "GET" && url.pathname === "/health") return health(env);
    if (req.method === "POST" && url.pathname === "/admin/announce") {
      return handleAnnounce(req, { adminToken: env.ADMIN_TOKEN, botToken: env.DISCORD_BOT_TOKEN, guildId: env.ALLOWED_GUILD_ID });
    }
    if (req.method !== "POST" || url.pathname !== "/interactions") return new Response("Not found", { status: 404 });

    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 });
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 });
    const body = new TextDecoder().decode(bytes);
    const ok = await verifySignature(
      env.DISCORD_PUBLIC_KEY,
      req.headers.get("x-signature-ed25519"),
      req.headers.get("x-signature-timestamp"),
      body,
    );
    if (!ok) return new Response("Bad signature", { status: 401 });

    return handle(JSON.parse(body) as Interaction, deps(env, ctx));
  },


  // Answers /rules and /matchup questions and writes follow-ups. One message per batch so nobody waits on someone else's question.
  async queue(batch, env, ctx): Promise<void> {
    const d = deps(env, ctx);
    const model = modelLookup(env);
    for (const msg of batch.messages) {
      const job = msg.body;
      if (isFollowupJob(job)) {
        const botToken = env.DISCORD_BOT_TOKEN?.trim();
        const guildId = env.ALLOWED_GUILD_ID?.trim();
        // Without the bot token nothing can be posted; the cron finds the job dropped and retries it later.
        if (botToken && guildId) {
          const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: CLAUDE_TIMEOUT_MS, maxRetries: CLAUDE_MAX_RETRIES });
          const api = botApi(botToken, guildId);
          await followupJob(job, {
            followups: d1FollowupStore(env.DB),
            store: d.store,
            search: d.search,
            glossary: d.glossary,
            ask: async (question, context, followUp) => askClaude(client, question, context, await model(), followUp),
            post: (channelId, body) => api.postMessage(channelId, body),
            now: d.now,
          }); // never throws; a failure is recorded and retried by the cron
        }
      } else if (isCorrectionJob(job)) {
        // Never throws; the outcome (or an apology) is posted to Discord. A card that couldn't go up is tried again.
        if ((await correctionJob(job, d)) === "retry") {
          msg.retry({ delaySeconds: 30 });
          continue;
        }
      } else if (isMatchupJob(job)) {
        const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: CLAUDE_TIMEOUT_MS, maxRetries: CLAUDE_MAX_RETRIES });
        await matchupJob(job, matchupDeps(env.DB, client, await model(), d.editOriginal)); // never throws
      } else {
        await answerJob(job, d); // never throws; failures are posted to Discord
      }
      msg.ack();
    }
  },
  // Every 5 minutes: queue follow-ups to corrected answers, then read reactions and replies.
  // Every 15 minutes, also: announce changes that just went live; on the runs without the roster sync, pick up
  // callbacks from public chat.
  // Every 30 minutes, first: keep the slash commands registered and the roster in step with the server.
  // Once a day, on the first run at or after 04:20 UTC without the 15-minute jobs (so it fits the invocation's
  // request and query limits): start the Wahapedia refresh in the data repo.
  // Once a day, also on a run without the 15-minute jobs: look for a newer Opus, test it and move to it.
  // Awaited rather than passed to waitUntil, so the run gets a cron trigger's full time limit.
  async scheduled(event, env): Promise<void> {
    const plan = cronPlan(event.scheduledTime);
    const sync = plan.sync ? () => scheduledSync(syncDeps(env)) : undefined;
    // Side by side, so a slow GitHub never holds up the jobs; each logs its own failures and never throws.
    await Promise.all([
      plan.full
        ? undefined
        : dispatchWahapediaRefresh({ token: env.GITHUB_DISPATCH_TOKEN, store: d1DispatchStore(env.DB), scheduledTimeMs: event.scheduledTime })
          .catch((err) => console.error(JSON.stringify({ event: "wahapedia_dispatch_failed", error: String(err) }))),
      plan.full
        ? undefined
        : checkForNewerModel({
          client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: MODEL_CHECK_TIMEOUT_MS, maxRetries: 0 }),
          store: d1ModelStore(env.DB),
          pinned: env.CLAUDE_MODEL,
        }), // never throws
      runScheduled(env, sync, { full: plan.full }).catch((err) => console.error(JSON.stringify({ event: "scheduled_failed", error: String(err) }))),
    ]);
  },
} satisfies ExportedHandler<Env, QueueJob>;
