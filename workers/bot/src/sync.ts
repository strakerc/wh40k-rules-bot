// Scheduled upkeep, run by the Worker's cron: keeps the slash commands registered and the roster in step with the server.
// Needs DISCORD_BOT_TOKEN; without it both steps are skipped.

import { commands } from "./commands";
import { listGuildMembers, putGuildCommands } from "./discord";
import type { MemberStore, Who } from "./members";

export interface SyncDeps {
  db: D1Database;
  members: MemberStore;
  botToken?: string;
  applicationId?: string;
  guildId?: string;
  now(): string;
  fetcher?: typeof fetch;
}

async function sha256(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Registers commands.ts in the server when it changed since the last registration, or daily. */
export async function syncCommands(d: SyncDeps): Promise<boolean | "skipped"> {
  const { botToken, applicationId, guildId } = d;
  if (!botToken || !applicationId || !guildId) return "skipped";
  const body = JSON.stringify(commands);
  const hash = await sha256(body);
  const last = await d.db
    .prepare("SELECT hash, registered_at FROM bot_command_registrations WHERE guild_id = ?1")
    .bind(guildId)
    .first<{ hash: string; registered_at: string }>();
  // Re-register daily anyway, in case someone changed the commands outside this Worker.
  const fresh = last && Date.parse(d.now()) - Date.parse(last.registered_at) < 24 * 60 * 60 * 1000;
  if (last?.hash === hash && fresh) return false;
  await putGuildCommands(botToken, applicationId, guildId, commands, d.fetcher);
  await d.db
    .prepare(
      `INSERT INTO bot_command_registrations (guild_id, hash, registered_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (guild_id) DO UPDATE SET hash = excluded.hash, registered_at = excluded.registered_at`,
    )
    .bind(guildId, hash, d.now())
    .run();
  return true;
}

/** Adds every human in the server to the roster and refreshes names. Returns how many members were synced. */
export async function syncMembers(d: SyncDeps): Promise<number> {
  if (!d.botToken || !d.guildId) throw new Error("DISCORD_BOT_TOKEN and ALLOWED_GUILD_ID are needed to read the member list.");
  const list = await listGuildMembers(d.botToken, d.guildId, d.fetcher);
  const humans: Who[] = list
    .filter((m) => !m.user.bot)
    .map((m) => ({ id: m.user.id, username: m.user.username, globalName: m.user.global_name, nick: m.nick }));
  return (await d.members.syncServer(humans, d.now())).total;
}

export async function scheduledSync(d: SyncDeps): Promise<void> {
  if (!d.botToken || !d.guildId) return;
  // Independent steps: one failing shouldn't stop the other.
  const results = await Promise.allSettled([syncCommands(d), syncMembers(d)]);
  const [cmds, members] = results;
  console.log(JSON.stringify({
    event: "scheduled_sync",
    commands: cmds.status === "fulfilled"
      ? (cmds.value === "skipped" ? "skipped: DISCORD_APPLICATION_ID or ALLOWED_GUILD_ID missing" : cmds.value ? "registered" : "unchanged")
      : String(cmds.reason),
    members: members.status === "fulfilled" ? members.value : String(members.reason),
  }));
}
