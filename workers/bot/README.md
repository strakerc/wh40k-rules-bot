# Discord rules bot (`workers/bot`)

A Cloudflare Worker that answers Warhammer 40,000 rules questions in Discord, cites the official downloads, and learns from members' corrections.

## What members see

- **`/rules question:<text>`** asks a question. Add `private:true` to see the answer only yourself.
  The bot replies with the ruling, a **References** list (document, rule, page, linked to the official PDF opened at that page), and three buttons: 👍, 👎 and **Correct this**.
- **Correct this** (or right-click an answer > Apps > *Correct this answer*) opens a short form: the right ruling, and optionally where it is written. The correction is posted in the channel so others can see it.
- **Verify / Reject** on a correction: members with *Manage Messages*, or the role in `JUDGE_ROLE_ID`, can confirm or throw out a correction.
- **`/glossary lookup term:<text>`** shows what a piece of shorthand means (`PB`, `CSM`, `Smurfs`, `LoS`), or the shorthand for a full name. **`/glossary add term meaning [army]`** teaches the bot a new one; it posts a card with **Verify / Reject** for moderators, like a correction.

## Shorthand (the glossary)

Members write `Can my PBs...` or `Smurfs vs Custards`. Before searching, the bot spells shorthand out after it (`Can my PBs (Plaguebearers)...`), so the embedding finds the right datasheets, and Claude gets a `<glossary>` block saying what each term most likely means. The answer's footer says how it read them (`Read PBs = Plaguebearers · ...`), so a wrong reading is easy to spot and fix with `/glossary add`.

- The built-in dictionary is `src/glossaryData.ts`: army acronyms and nicknames, unit abbreviations within each army, and game terms. Fix or extend it with a PR.
- Terms spelled like everyday words (`WE`, `AS`, `IF`, `AM`) only match in capitals, so "we" stays "we".
- A term with several meanings (`BT` is Black Templars or a Bloodthirster) is narrowed by the armies the question names; general game terms (`WS` = Weapon Skill) stay possible alongside.
- Members' terms (`bot_glossary_terms`) reach Claude straight away, marked unverified. Only once a moderator verifies one is it also spelled out in the search and shown in the public footer. Rejected terms are never used and can't be added again (for any army). An unreviewed term never changes how a built-in or verified term is read: it only adds a meaning to the same words, or reads words nothing else does. One member can add 20 a day; terms can't be made of everyday or rules words ("charge", "my unit") or be army names, meanings are plain text (no links), and adding or reviewing only works in `ALLOWED_GUILD_ID`.
- `/forget-me` deletes a member's unreviewed terms; reviewed ones stay without their name. (The card already posted in the channel stays, like any message.)
- Each army also has a few good-natured community jokes (`lore`), which the announcer may use about the armies a member plays (from the roster). They are never used for rulings.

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
3. Shorthand in the question is spelled out (see above), then the question is embedded with Workers AI (`@cf/baai/bge-base-en-v1.5`, same model the ingest Worker indexes with). Vectorize finds the 10 closest rules chunks in `wh40k-rules` and up to 5 corrections in `wh40k-corrections`.
4. Claude (`CLAUDE_MODEL`, default `claude-opus-5-5`) answers in JSON with the ids of the sources and notes it used. The answer replaces the "thinking…" message.

The bot only reads the ingest Worker's `documents` and `chunks` tables. Its own tables are in `migrations/0100_bot_answers_corrections.sql`.

## Member roster (`/roster`, `/me`, `/forget-me`)

The bot keeps a roster for light-hearted jokes in its announcements: each member's Discord id, username, server name, real name, the armies they play, and a few tidbits. It lives only in D1 (`migrations/0102_bot_members.sql`, `0104_bot_member_armies.sql`), never in this repo.

- **Filling it:** every 30 minutes the Worker's cron reads the server's member list and adds everyone. A real name in brackets in a display name ("Standish (Alex): Fascist 2") fills an empty real name, but never replaces one. Admins can also run `/roster sync`. This needs `DISCORD_BOT_TOKEN` and **Server Members Intent** turned on (Discord developer portal > Bot).
- **Admins** (Manage Server): `/roster name|armies|add|remove|show|list|sync`.
- **The admin's Google Sheet:** the admin keeps a private sheet with columns *Discord ID*, *Real name*, *Armies* (comma-separated; or *Army 1…n*) and *Tidbit 1…n*. To sync it, export it as CSV, run `node workers/bot/scripts/sheet-to-json.ts roster.csv`, then against D1, with `?1` = that JSON and `?2` = the current time, run `SHEET_UNMATCHED_SQL` (`src/sheet.ts`; it lists ids that match nobody, e.g. a mistyped id, which are skipped) and each statement in `SHEET_SYNC_SQL` in order. Keep the *Discord ID* column formatted as plain text: a number-formatted cell rounds the id. Each sync adds the sheet's new tidbits and drops ones deleted from the sheet; tidbits from `/roster` or `/me` are untouched. Armies work like real names: the sheet only replaces armies it set itself, and an empty *Armies* cell clears those. A tidbit removed in Discord (`/me remove`, `/roster remove`, `/forget-me`) is never added back from the sheet, and only a fingerprint of its text is kept to enforce that.
- **Members:** `/me show|name|armies|add|remove` to see or change their own entry; `/forget-me` wipes it (after a confirm button). After that, admins, the sheet, syncs and chat learning can't add anything until the member adds something themselves.
- **Sources:** every tidbit records where it came from (`admin`, `self`, `learned`). Anything learned from chat must skip health, family, money, sexuality, politics and religion.
- Other code reads it with `MemberStore.getMembers(discordIds)`, which never returns forgotten members.

### Slash commands register themselves

With `DISCORD_BOT_TOKEN` set, the cron also registers `src/commands.ts` in `ALLOWED_GUILD_ID` whenever it has changed (tracked in `bot_command_registrations`), so a deploy is enough; `npm run register:bot` is only needed without the token. These are server (guild) commands, like `register:bot` with `DISCORD_GUILD_ID`. If you ever registered them globally, clear the global set (PUT `[]` to `/applications/<id>/commands`) or members will see each command twice.

## Setup

You need the ingest Worker set up first (it creates the D1 database and fills the rules index). Then:

### 1. Create the Discord application (in your browser)

1. Go to <https://discord.com/developers/applications> and click **New Application**. Name it (e.g. *40k Rules*).
2. On **General Information**, copy the **Application ID** and the **Public Key**.
3. On **Bot**, click **Reset Token** and copy the token. Keep it secret. Store it as the `DISCORD_BOT_TOKEN` Worker secret: the cron uses it to register commands, sync the member roster, read feedback and post announcements, and `/roster sync` needs it too. Under *Privileged Gateway Intents*, turn on **Message Content Intent**, so the bot can read replies to its answers.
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
