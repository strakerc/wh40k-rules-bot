import Anthropic from "@anthropic-ai/sdk";
import { askClaude, DEFAULT_MODEL } from "./answer";
import { handleAnnounce } from "./announce";
import { editOriginal, verifySignature, type Interaction } from "./discord";
import { answerJob, handle, type AnswerJob, type Deps } from "./handlers";
import { cloudflareSearch } from "./retrieve";
import { d1Store } from "./store";
import { d1MemberStore } from "./members";
import { scheduledSync, syncMembers, type SyncDeps } from "./sync";

export interface Env {
  DB: D1Database;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  NOTES_INDEX: VectorizeIndex;
  ANSWERS: Queue<AnswerJob>;
  DISCORD_PUBLIC_KEY: string;
  ANTHROPIC_API_KEY: string;
  CLAUDE_MODEL?: string;
  JUDGE_ROLE_ID?: string;
  ALLOWED_GUILD_ID?: string;
  /** Optional: lets maintainers post as the bot via POST /admin/announce. */
  ADMIN_TOKEN?: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_APPLICATION_ID?: string;
}

const MAX_BODY_BYTES = 64 * 1024;
/**
 * Discord's interaction token lasts 15 minutes. Worst case the SDK spends timeout × (retries + 1) = 8 minutes
 * plus retry backoff (up to a minute), which leaves room for queue delay, retrieval and posting an error.
 */
const CLAUDE_TIMEOUT_MS = 4 * 60 * 1000;
const CLAUDE_MAX_RETRIES = 1;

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
  const model = env.CLAUDE_MODEL || DEFAULT_MODEL;
  return {
    store: d1Store(env.DB),
    search: cloudflareSearch(env),
    ask: (question, context) => askClaude(client, question, context, model),
    editOriginal: (appId, token, msg) => editOriginal(appId, token, msg),
    enqueueAnswer: async (job) => void (await env.ANSWERS.send(job)),
    defer: (work) => ctx.waitUntil(work),
    now: () => new Date().toISOString(),
    nowMs: () => Date.now(),
    judgeRoleId: env.JUDGE_ROLE_ID || undefined,
    allowedGuildId: env.ALLOWED_GUILD_ID || undefined,
    members: d1MemberStore(env.DB),
    syncMembers: env.DISCORD_BOT_TOKEN?.trim() && env.ALLOWED_GUILD_ID ? () => syncMembers(syncDeps(env)) : undefined,
  };
}

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") return new Response("wh40k rules bot is running");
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

  // Answers /rules questions. One message per batch so nobody waits on someone else's question.
  async queue(batch, env, ctx): Promise<void> {
    const d = deps(env, ctx);
    for (const msg of batch.messages) {
      await answerJob(msg.body, d); // never throws; failures are posted to Discord
      msg.ack();
    }
  },
  // Keeps the slash commands registered and the roster in step with the server's member list.
  async scheduled(_event, env, ctx): Promise<void> {
    ctx.waitUntil(scheduledSync(syncDeps(env)));
  },
} satisfies ExportedHandler<Env, AnswerJob>;
