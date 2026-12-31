# Discord rules bot (`workers/bot`)

A Cloudflare Worker that answers Warhammer 40,000 rules questions in Discord, cites the official downloads, and learns from members' corrections.

## What members see

- **`/rules question:<text>`** asks a question. Add `private:true` to see the answer only yourself.
  The bot replies with the ruling, a **References** list (document, rule, page, linked to the official PDF opened at that page), and four buttons: 👍, 👎, **Correct this** and **Ask a follow-up**.
- **Correct this** (or right-click an answer > Apps > *Correct this answer*) opens a short form: the right ruling, and optionally where it is written. Claude first checks it is a serious rules claim: a joke, troll, opinion ("CP is good", "Straker is wrong") or anything without a ruling gets a laugh or a short note, is saved as rejected (`reviewed_by = 'screen'`) and is never used. A real correction is posted in the channel so others can see it.
- **Ask a follow-up** opens a form for the next question in the conversation. Claude answers it with the earlier question and answer as context, and it is searched together with the earlier question, so "what about tournament play?" means the same situation. The answer links back to the one it follows and has the same buttons, so a conversation can keep going. A follow-up to a private answer is private and only its asker can send one. A Correct this form that Claude sorts as a follow-up question ("right, but what about…?") is answered the same way instead of being turned away; it is still never used as a correction.
- **Verify / Reject** on a correction: members with *Manage Messages*, or the role in `JUDGE_ROLE_ID`, can confirm or throw out a correction. Nobody can verify their own.
- **`/glossary lookup term:<text>`** shows what a piece of shorthand means (`PB`, `CSM`, `Smurfs`, `LoS`), or the shorthand for a full name. **`/glossary add term meaning [army]`** teaches the bot a new one; it posts a card with **Verify / Reject** for moderators, like a correction. Moderators can withdraw a term later with **`/glossary reject term`**.

## Shorthand (the glossary)

Members write `Can my PBs...` or `Smurfs vs Custards`. Before searching, the bot spells shorthand out after it (`Can my PBs (Plaguebearers)...`), so the embedding finds the right datasheets, and Claude gets a `<glossary>` block saying what each term most likely means. The answer's footer says how it read them (`Read PBs = Plaguebearers · ...`), so a wrong reading is easy to spot and fix with `/glossary add`.

- The built-in dictionary is `src/glossaryData.ts`: army acronyms and nicknames, unit abbreviations within each army, and game terms. Fix or extend it with a PR.
- Terms spelled like everyday words (`WE`, `AS`, `IF`, `AM`) only match in capitals, so "we" stays "we".
- A term with several meanings (`BT` is Black Templars or a Bloodthirster) is narrowed by the armies the question names; general game terms (`WS` = Weapon Skill) stay possible alongside.
- Members' terms (`bot_glossary_terms`) are used to read questions only once a moderator verifies them: until then they show in `/glossary lookup` and on their card, and nowhere else. Rejected terms are never used and can't be added again (for any army). One member can add 20 a day; terms can't be made of everyday or rules words ("charge", "my unit") or be army names, meanings are plain text (no links), and adding or reviewing only works in `ALLOWED_GUILD_ID`.
- Wiping a member (`/roster forget`) deletes their unreviewed terms; reviewed ones stay without their name, and the bot takes no new terms from them until they come back with `/me`. (The card already posted in the channel stays, like any message.)
- Each army also has a few good-natured community jokes (`lore`), which the announcer may use about the armies a member plays (from the roster). They are never used for rulings.
- Setting slang (`Mon-keigh`, `Blood God`, `She Who Thirsts`, `Corpse Emperor`) has the kind `lore`: Claude is told what it means and that it is not a rules term, and it is never spelled out in the rules search. `Waaagh` is a rules term (the Ork army rule), so it is.

## Lore (flavour, never rules)

`src/lore.ts` holds a little background story, summarised in our own words from the [Warhammer 40k Fandom wiki](https://warhammer40k.fandom.com): the four Chaos Gods and the old feuds (Khorne vs Slaanesh, Nurgle vs Tzeentch, Thousand Sons vs Space Wolves, Ultramarines vs Word Bearers, Night Lords vs Raven Guard, Aeldari vs Slaanesh, and a few more).

- Answers get up to three entries in a `<lore>` block, only when the question asks about the story (lore, fluff, rivals, feuds, history, "why do X hate Y"...), names both armies of a feud, or names an entry outright (Prospero, Calth, the Blood God). Gods count only in a story question, and never inside a unit, rule or keyword name ("Mark of Khorne", "Bloodletters of Khorne", "a KHORNE unit"). A plain rules question about one army gets none. Claude is told lore can never decide or change a ruling; it may answer a lore question from it or add one short aside, citing it as `[L1]`, which renders as a link to the wiki page and a "Background lore (not rules)" field.
- The announcer gets each feud's jab for the armies the cast plays, with feuds whose both sides are in the cast first.
- Fix or extend it with a PR. Every side must be an army key from `glossaryData.ts` or a `god:` key (tests check).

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

Every 5 minutes (cron trigger) the bot also reads what members did with its answers from the last 7 days, through Discord's REST API with `DISCORD_BOT_TOKEN`:

- emoji reactions are saved as counts per emoji (`bot_reactions`);
- replies to an answer are saved (`bot_replies`) and sorted by Claude. A reply that says what the right ruling is becomes a correction, like one sent with **Correct this**; a joke or troll gets a laugh in reply and is never used. It is used in future answers and shown under the reply with **Verify / Reject**.

### Follow-up answers

When an answer is corrected, the bot answers the question again with the correction and replies under the old answer with the new ruling. Corrections within 5 minutes of the first one are answered together. See [docs/self-improvement.md](../../docs/self-improvement.md), loop 2.

### Callbacks from chat

Every 30 minutes (the cron runs without the roster sync) the bot also reads new messages in the server's public channels and has Claude pick the funniest or most absurd moments, for the announcements to call back to (`src/callbacks.ts`):

- **Where:** only text and announcement channels, and their public threads, that `@everyone` can see. Private or mod-only channels, private threads and NSFW channels are never read. Each run logs `chat_channels` with the channels it reads and the ones it skips, and why.
- **How much:** up to four channels a run, one page (100 messages) each, the channel read longest ago first, all sorted in one Claude call. A channel is first read from three days back; its position is kept in `bot_chat_cursors` (`migrations/0107_bot_chat_callbacks.sql`). This uses its own small share of the free plan's per-run limits (8 requests, 5 queries).
- **What is kept:** at most three moments a run, one per member a run and one per member a day, each saved as a tidbit on the member who said it (`source = 'learned'`, `source_ref` = the message id). The message text itself is never stored or logged. Claude skips health, bodies, family, relationships, sex, money, jobs, where people live, politics, religion, insults and anything mean. Tidbits with links or mentions are dropped, mentions in chat reach Claude only as "@someone", and messages from forgotten members are never sent to Claude.
- **Members stay in charge:** learned tidbits show in `/me show` as "picked up from chat" and are removed with `/me remove`; removed text is never learned again, forgotten members are never learned about, and the sheet sync copies them like any other tidbit.
- **Where they show up:** announcements use them like any other tidbit, and each announcement may give one member with a callback from the last 14 days a cameo (one passing jab, never blamed for a change).

A weekly scheduled Claude session reads all of this feedback and ships one small, reviewed fix. Each new version is announced in #rulez-chat as a "New achievement!". See [docs/self-improvement.md](../../docs/self-improvement.md).

## How an answer is made

1. Discord sends the interaction to `POST /interactions`. The Ed25519 signature is checked with `DISCORD_PUBLIC_KEY`.
2. The bot replies "thinking…" straight away (Discord allows 3 seconds) and puts the question on the `wh40k-answers` queue. The queue consumer (same Worker) does the rest, because a Claude call can take longer than the 30 seconds `waitUntil` allows.
3. Shorthand in the question is spelled out (see above), then the question is embedded with Workers AI (`@cf/baai/bge-base-en-v1.5`, same model the ingest Worker indexes with). Vectorize finds the 10 closest rules chunks in `wh40k-rules` and up to 5 corrections in `wh40k-corrections`.
4. Rules updates, errata and FAQs that may change those rules are added (up to 6 more chunks, `rulesWithAmendments` in `src/retrieve.ts`): first any among the next 20 vector hits, then ones that name a rule or section number from the found chunks' headings. The list of update and FAQ chunks comes from one D1 scan that is cached for 30 minutes. An update is often worded nothing like the question ("Change to: …"), so the vector search alone ranks it too low.
5. Each chunk is labelled with what kind of text it is (`src/authority.ts`: core rules, faction rules, rules update, FAQ, event companion, Legends, or Rapid Ingress summary) and its document's date. A chunk counts as an update when its document, its heading or its wording says so ("Change to:", "Q: … A: …"), or when it comes after a "Rules updates" or "FAQs" heading on its page.
6. Claude (the newest Opus, see [Which Claude model](#which-claude-model)) answers in JSON with the ids of the sources and notes it used. The system prompt (`src/answer.ts`) has it find the base rule, check every update and FAQ for one that changes that rule, rule from the updated wording (newest document wins between updates), then apply specific over general, and name both the base rule and the change with a citation each. Event companion changes only apply at those events. The answer replaces the "thinking…" message.

### Which Claude model

With `CLAUDE_MODEL` empty, the bot moves to each new Opus by itself (`src/model.ts`). Once a day the cron asks Anthropic's Models API for the newest Opus. If it is newer than the one in use, it has to answer a test question first, sent just like a member's question: a made-up rule and an update that changes it. Only if the answer comes from that model, rules from the update and cites it does the bot use it from then on. If not (or if the account can't use the model), the bot stays on the one it has and tests again the next day (within the hour if Anthropic was down). If the newest won't do, one of the others is tested too, a different one each day. Only Opus is considered, never another family or a preview, and never an older version, unless the one in use has been retired.

The table `bot_model` (`migrations/0112_bot_model.sql`) holds the model in use and how the last check ended. To go back to an older model, set `CLAUDE_MODEL` to its id: that turns the check off.

The bot only reads the ingest Worker's `documents` and `chunks` tables. Its own tables are in `migrations/0100_bot_answers_corrections.sql`.

## Member roster (`/roster`, `/me`)

The bot keeps a roster for light-hearted jokes in its announcements: each member's Discord id, username, server name, real name, the armies they play, and any number of tidbits. It lives only in D1 (`migrations/0102_bot_members.sql`, `0104_bot_member_armies.sql`, `0105_bot_sheet_two_way.sql`), never in this repo.

- **Filling it:** every 30 minutes the Worker's cron reads the server's member list and adds everyone. A real name in brackets in a display name ("Standish (Alex): Fascist 2") fills an empty real name, but never replaces one. Admins can also run `/roster sync`. This needs `DISCORD_BOT_TOKEN` and **Server Members Intent** turned on (Discord developer portal > Bot).
- **Admins** (Manage Server): `/roster name|armies|add|remove|show|list|sync|forget`.
- **The admin's Google Sheet (two-way):** the admin keeps a private sheet (tab *Roster*) with columns *Discord ID*, *Username*, *Server name*, *Real name*, *Armies* (comma-separated) and *Tidbit 1…n*; other columns, such as *Notes*, are left alone. The bot holds no Google credentials: Claude runs the sync, daily or on request, with the Google Sheets and Cloudflare connectors, following the steps at the top of `src/sheetSync.ts` (`SNAPSHOT_SQL`, `scripts/sheet-two-way.ts`, then `TWO_WAY_SQL` and `SHEET_TIDBIT_SQL`). Each run:
  - adds a row for every member who hasn't got one, with everything the bot has, and refreshes *Username* and *Server name*;
  - copies a name or armies changed on one side to the other (compared with what both sides last agreed on). If both sides changed, the sheet wins, except over what a member set with `/me`. An empty cell is refilled from the bot; type `none` to clear a name or armies;
  - copies tidbits added in Discord into the sheet once, adding *Tidbit* columns when a member has more than fit. Deleting one from the sheet then deletes it from the bot (and it can be typed back in later); tidbits added in the sheet come in, and ones deleted from the sheet go;
  - clears from the sheet tidbits a member removed with `/me remove` (or an admin with `/roster remove`), and clears a wiped member's cells (an empty *Notes* cell gets "Wiped from the bot");
  - never treats a deleted row as deleting anything: the row comes back. Clear cells to remove things.
  Every value goes in as text (with a leading apostrophe), so ids and tidbits can't turn into numbers or formulas. Only changed cells are written, so edits made in other cells meanwhile survive. `scripts/sheet-to-json.ts` with `SHEET_SYNC_SQL` (`src/sheet.ts`) is a one-way import from a CSV export, kept as a fallback.
- **No tidbit cap:** members, admins and the sheet can add as many tidbits as they like (`LIMITS.tidbitsPerMember`, 1000, only stops spam or a runaway script). Announcements pick three at random each time, so every tidbit gets a turn.
- **Members:** `/me show|name|armies|add|remove` to see or change their own entry, one thing at a time: `/me remove` drops a tidbit, and `none` in `/me name` or `/me armies` clears those. A name or armies a member set or cleared themselves can't be changed by admins or the sheet. Members have no one-step wipe (the server is small and it was too easy to hit by accident). A member who wants to be wiped, or wants their replies to the bot and the notes made from them dropped, asks an admin, who runs `/roster forget` (after a confirm button). It clears their name, armies and tidbits, even ones they set themselves, and their replies and notes, and stops admins, the sheet, syncs and chat learning from adding anything until the member adds something themselves. Their name and armies then stay theirs to set.
- **Sources:** every tidbit records where it came from (`admin`, `self`, `learned`). Learned ones come from [Callbacks from chat](#callbacks-from-chat) and skip health, family, money, sexuality, politics and religion.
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
- `CLAUDE_MODEL` in `wrangler.jsonc`: a Claude model id to stay on, e.g. `claude-sonnet-5-6` for lower cost. Empty, the bot keeps itself on the newest Opus.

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

### Nightly Wahapedia refresh

GitHub never fires the schedule in the private data repo's `Refresh Wahapedia rules` workflow (starting it by hand works), so the bot's cron starts it: once a UTC day, on the first 5-minute run at or after 04:20 UTC. A row in `bot_cron_dispatches` claims the day, so overlapping runs start it once; if GitHub is busy or doesn't answer, the row is deleted and a run 5 minutes later tries again. Any other refusal (a bad or expired token, no access) is logged and the next try is the next day; start the workflow by hand from the data repo's Actions tab in the meantime. It is off until the secret is set:

```sh
npx wrangler secret put GITHUB_DISPATCH_TOKEN --config workers/bot/wrangler.jsonc
```

Use a fine-grained token at <https://github.com/settings/personal-access-tokens> with access to `strakerc/wh40k-rules-data` only and the repository permission **Actions: Read and write**. Logs show `wahapedia_dispatched` or `wahapedia_dispatch_failed` with GitHub's status.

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
