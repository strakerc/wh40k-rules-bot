// Registers the bot's slash and message commands with Discord.
// Usage: DISCORD_APPLICATION_ID=... DISCORD_BOT_TOKEN=... [DISCORD_GUILD_ID=...] npm run register:bot
// With DISCORD_GUILD_ID the commands appear in that server instantly; without it they are global.
import { commands } from "../src/commands.ts";

const appId = process.env.DISCORD_APPLICATION_ID;
const token = process.env.DISCORD_BOT_TOKEN;
const guildId = process.env.DISCORD_GUILD_ID;
if (!appId || !token) {
  console.error("Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN.");
  process.exit(1);
}

const url = guildId
  ? `https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`
  : `https://discord.com/api/v10/applications/${appId}/commands`;
const res = await fetch(url, {
  method: "PUT",
  headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
  body: JSON.stringify(commands),
});
if (!res.ok) {
  console.error(`Discord returned HTTP ${res.status}: ${await res.text()}`);
  process.exit(1);
}
const registered = (await res.json()) as { name: string }[];
console.log(`Registered ${registered.map((c) => c.name).join(", ")}${guildId ? ` in server ${guildId}` : " globally"}.`);
