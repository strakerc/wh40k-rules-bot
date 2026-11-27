import Anthropic from "@anthropic-ai/sdk";
import { askClaude, DEFAULT_MODEL } from "./answer";
import { editOriginal, verifySignature, type Interaction } from "./discord";
import { handle } from "./handlers";
import { cloudflareSearch } from "./retrieve";
import { d1Store } from "./store";

export interface Env {
  DB: D1Database;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  NOTES_INDEX: VectorizeIndex;
  DISCORD_PUBLIC_KEY: string;
  ANTHROPIC_API_KEY: string;
  CLAUDE_MODEL?: string;
  JUDGE_ROLE_ID?: string;
}

const MAX_BODY_BYTES = 64 * 1024;

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") return new Response("wh40k rules bot is running");
    if (req.method !== "POST" || url.pathname !== "/interactions") return new Response("Not found", { status: 404 });

    const body = await req.text();
    if (body.length > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 });
    const ok = await verifySignature(
      env.DISCORD_PUBLIC_KEY,
      req.headers.get("x-signature-ed25519"),
      req.headers.get("x-signature-timestamp"),
      body,
    );
    if (!ok) return new Response("Bad signature", { status: 401 });

    const interaction = JSON.parse(body) as Interaction;
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    const model = env.CLAUDE_MODEL || DEFAULT_MODEL;
    return handle(interaction, {
      store: d1Store(env.DB),
      search: cloudflareSearch(env),
      ask: (question, context) => askClaude(client, question, context, model),
      editOriginal: (appId, token, msg) => editOriginal(appId, token, msg),
      defer: (work) => ctx.waitUntil(work),
      now: () => new Date().toISOString(),
      judgeRoleId: env.JUDGE_ROLE_ID || undefined,
    });
  },
} satisfies ExportedHandler<Env>;
