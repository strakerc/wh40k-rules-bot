// Posts a message in the server as the bot, through the Worker's POST /admin/announce.
// Usage: npm run announce:bot -- <channel name or id> <file with the message text>
// The admin token comes from the ADMIN_TOKEN environment variable, or else from workers/bot/.admin-token
// (gitignored). BOT_URL overrides the Worker's address.
import { readFileSync } from "node:fs";

const [channel, file] = process.argv.slice(2);
if (!channel || !file) {
  console.error("Usage: npm run announce:bot -- <channel> <message-file>");
  process.exit(1);
}

let token = process.env.ADMIN_TOKEN?.trim();
if (!token) {
  try {
    // npm runs scripts from the repo root.
    token = readFileSync("workers/bot/.admin-token", "utf8").trim();
  } catch {
    // handled below
  }
}
if (!token) {
  console.error("No admin token: set ADMIN_TOKEN or create workers/bot/.admin-token.");
  process.exit(1);
}

const base = (process.env.BOT_URL ?? "https://wh40k-rules-bot.strakercarryer.workers.dev").replace(/\/+$/, "");
const res = await fetch(`${base}/admin/announce`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ channel, content: readFileSync(file, "utf8") }),
});
const out = (await res.json().catch(() => ({}))) as { error?: string; channel?: string; message_id?: string };
if (!res.ok) {
  console.error(`Announce failed: HTTP ${res.status} ${out.error ?? ""}`);
  process.exit(1);
}
console.log(`Posted in #${out.channel} (message ${out.message_id}).`);
