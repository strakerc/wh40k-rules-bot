# Discord rules bot (`workers/bot`)

A Cloudflare Worker that answers Warhammer 40,000 rules questions in Discord, cites the official downloads, and learns from members' corrections.

## What members see

- **`/rules question:<text>`** asks a question. Add `private:true` to see the answer only yourself.
  The bot replies with the ruling, a **References** list (document, rule, page, linked to the official PDF opened at that page), and three buttons: 👍, 👎 and **Correct this**.
- **Correct this** (or right-click an answer > Apps > *Correct this answer*) opens a short form: the right ruling, and optionally where it is written. The correction is posted in the channel so others can see it.
- **Verify / Reject** on a correction: members with *Manage Messages*, or the role in `JUDGE_ROLE_ID`, can confirm or throw out a correction.

## How it learns

Every answer is stored in `bot_answers` with the exact chunks and document versions it cited. A correction is stored in `bot_corrections` and embedded into the `wh40k-corrections` Vectorize index.

When someone asks a similar question later, the closest corrections are given to Claude as **community notes** next to the official text:

- verified notes are trusted unless the official text clearly disagrees;
- unverified notes are treated as strong hints and checked against the text;
- rejected notes are never used;
- a note whose source document has since been updated or withdrawn by Games Workshop is marked *outdated*, so new official text wins over old corrections.

A correction to a private (`private:true`) answer is saved but not posted in the channel, and isn't used in future answers: moderators can't review it, and it would reveal the private question to others.

Text from notes and rules is passed as reference material, never as instructions, and members' text can't ping anyone (`allowed_mentions` is always empty).

### Reactions and replies

Every 15 minutes (cron trigger) the bot also reads what members did with its answers from the last 7 days, through Discord's REST API with `DISCORD_BOT_TOKEN`:

- emoji reactions are saved as counts per emoji (`bot_reactions`);
- replies to an answer are saved (`bot_replies`) and sorted by Claude. A reply that says what the right ruling is becomes a correction, like one sent with **Correct this**. It is used in future answers and shown under the reply with **Verify / Reject**.

A weekly scheduled Claude session reads all of this feedback and ships one small, reviewed fix. Each new version is announced in #rulez-chat as a "New achievement!". See [docs/self-improvement.md](../../docs/self-improvement.md).

## How an answer is made

1. Discord sends the interaction to `POST /interactions`. The Ed25519 signature is checked with `DISCORD_PUBLIC_KEY`.
2. The bot replies "thinking…" straight away (Discord allows 3 seconds) and puts the question on the `wh40k-answers` queue. The queue consumer (same Worker) does the rest, because a Claude call can take longer than the 30 seconds `waitUntil` allows.
3. The question is embedded with Workers AI (`@cf/baai/bge-base-en-v1.5`, same model the ingest Worker indexes with). Vectorize finds the 10 closest rules chunks in `wh40k-rules` and up to 5 corrections in `wh40k-corrections`.
4. Claude (`CLAUDE_MODEL`, default `claude-opus-5-5`) answers in JSON with the ids of the sources and notes it used. The answer replaces the "thinking…" message.

The bot only reads the ingest Worker's `documents` and `chunks` tables. Its own tables are in `migrations/0100_bot_answers_corrections.sql`.

## Setup

You need the ingest Worker set up first (it creates the D1 database and fills the rules index). Then:

### 1. Create the Discord application (in your browser)

1. Go to <https://discord.com/developers/applications> and click **New Application**. Name it (e.g. *40k Rules*).
2. On **General Information**, copy the **Application ID** and the **Public Key**.
3. On **Bot**, click **Reset Token** and copy the token. Keep it secret: it registers the commands, and the Worker uses it (secret `DISCORD_BOT_TOKEN`) to read feedback and post announcements. Under *Privileged Gateway Intents*, turn on **Message Content Intent**, so the bot can read replies to its answers.
4. On **Installation**, under *Guild Install*, set scopes to `applications.commands` and `bot`, and permissions to *Send Messages*, *Embed Links* and *Read Message History*. Copy the install link, open it, and add the bot to your server.

### 2. Create the Cloudflare resources

```sh
npx wrangler vectorize create wh40k-corrections --dimensions=768 --metric=cosine
npx wrangler queues create wh40k-answers
# wh40k-rules (the rules index) is created by the ingest setup.
```

Paste the D1 database id (from `wrangler d1 create wh40k-rules`) into `workers/bot/wrangler.jsonc`, then:

```sh
npm run db:migrate
npx wrangler secret put DISCORD_PUBLIC_KEY --config workers/bot/wrangler.jsonc
npx wrangler secret put ANTHROPIC_API_KEY --config workers/bot/wrangler.jsonc
npm run deploy:bot
```

### 3. Point Discord at the Worker

On the Discord app's **General Information** page, set **Interactions Endpoint URL** to
`https://wh40k-rules-bot.<your-subdomain>.workers.dev/interactions` and save. Discord sends a test ping; saving only succeeds if the Worker answers it correctly.

### 4. Register the commands

```sh
DISCORD_APPLICATION_ID=... DISCORD_BOT_TOKEN=... DISCORD_GUILD_ID=<your server id> npm run register:bot
```

With `DISCORD_GUILD_ID` the commands show up in that server immediately. (Right-click the server icon > Copy Server ID; turn on Developer Mode in Discord settings if you don't see it.)

### Optional

- `ALLOWED_GUILD_ID` in `wrangler.jsonc` (recommended): your server id. The bot then ignores every other server, so nobody elsewhere can add or verify corrections. Also turn off **Public Bot** on the Discord app's Bot page.
- `JUDGE_ROLE_ID` in `wrangler.jsonc`: a role whose members can verify and reject corrections.
- `CLAUDE_MODEL`: another Claude model id, e.g. `claude-sonnet-5-5` for lower cost.

### Posting as the bot (status updates)

`POST /admin/announce` posts a message in a channel of `ALLOWED_GUILD_ID` as the bot. It is off until both secrets are set:

```sh
npx wrangler secret put DISCORD_BOT_TOKEN --config workers/bot/wrangler.jsonc   # the bot token, from the Bot page
npx wrangler secret put ADMIN_TOKEN --config workers/bot/wrangler.jsonc         # a random string of 32+ characters
```

Save the same admin token in `workers/bot/.admin-token` (gitignored), write the message in a text file, then:

```sh
npm run announce:bot -- rulez-chat message.txt
```

Only text and announcement channels of your server can be used, messages are at most 2000 characters, and they can't ping anyone. The bot needs *Send Messages* in that channel.

### Announcements and automatic deploys

A merge to `main` that changes the bot deploys it (`.github/workflows/deploy-bot.yml`): migrations, deploy, a `/health` check, and a rollback if that fails. It needs the repo secret `CLOUDFLARE_API_TOKEN`. The deploy bundles the "What will members notice?" section of recent PRs. The bot announces each one once in `RELEASE_CHANNEL` after it is live (`""` only logs them).

To post a one-off message without a PC, run **Post as the bot** (`.github/workflows/announce.yml`) from the Actions tab. It needs the repo secret `BOT_ADMIN_TOKEN`, with the same value as the Worker's `ADMIN_TOKEN`.

## Development

```sh
npm test
npm run typecheck
npm run dev:bot
```

## Avatar

`assets/a-codex.png` (1024×1024, original art; source `a-codex.svg`) is the app icon and bot avatar. Upload it in the Discord developer portal under **General Information > App Icon** and **Bot > Icon**.
