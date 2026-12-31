# wh40k-rules-bot

Discord bot for Warhammer 40,000 rules questions. It keeps an up-to-date copy of the official rules downloads, answers questions with citations, and learns from members' corrections.

Built on Cloudflare Workers.

## Status

| Piece | State |
| --- | --- |
| `workers/ingest`: check of the downloads page every 6 hours, store PDFs, post changes to Discord | Done |
| `indexing/` (GitHub Actions): PDF text extraction, chunking and search index (D1 + Vectorize) | Done |
| `workers/bot`: Discord Q&A bot with citations and corrections | Done |
| Feedback from reactions and replies, weekly self-improvement, release announcements | Done |
| Changelog: what each update changed, by army, for "what changed?" questions | Done |

## How the daily check works

The [40k downloads page](https://www.warhammer-community.com/en-gb/downloads/warhammer-40000/) loads its file list from a JSON feed (`POST /api/search/downloads/`). Each entry has a stable id, a category, created and last-updated dates, and a PDF filename. Games Workshop gives every new upload a new filename, so:

1. A cron trigger on the `wh40k-ingest` Worker (every 6 hours) reads the feed. A run with no changes makes one request.
2. It compares each entry with the `documents` table in D1. A known id with a new filename is an update; an unknown id is new; an id missing from the feed is removed.
3. New and updated documents are recorded in D1 once a HEAD request shows their PDF link works (at most `MAX_DOWNLOADS_PER_RUN`, 20, per run; the rest roll over). The Worker doesn't download PDFs itself, so it stays inside the free plan's 10 ms CPU limit.
4. If `DISCORD_WEBHOOK_URL` is set, a summary with links to the official downloads is posted to Discord, including files that failed and runs that failed outright. Messages are saved with the run first, so a failed post is retried on the next run without repeats.

An empty feed is treated as an error, never as "every rule was deleted".

## How indexing works

Indexing runs in GitHub Actions ([`Index rules PDFs`](.github/workflows/index.yml), every 6 hours, half an hour after the check), so the Cloudflare side needs only the free Workers plan. The script in `indexing/` talks to Cloudflare through its REST API with the `CLOUDFLARE_API_TOKEN` repo secret. For every live document whose current version isn't indexed yet, it:

1. Downloads the PDF from the official site, checks it is a PDF, and archives it once in the private R2 bucket `wh40k-rules-pdfs` (its SHA-256 is recorded in D1 and checked on later downloads).
2. Reads it with pdf.js (`unpdf`) and joins its text into lines with their font sizes.
3. Finds the body-text size from a sample of pages; lines noticeably larger, or slightly larger and in capitals, are headings (rule, stratagem and datasheet names).
4. Cuts each page into chunks under the heading in force (a heading carries over page breaks), at most ~1,500 characters, and keeps the page number for citations.
5. Embeds `title + heading + text` with `@cf/baai/bge-base-en-v1.5` into the `wh40k-rules` Vectorize index and writes the chunks to D1, 20 pages at a time.
6. When the last range of a new version is done, deletes the previous version's chunks and vectors. Until then the bot ignores chunks that don't match the document's current file.

Workers AI's free allowance is 10,000 neurons a day, so each run embeds at most `CHUNK_BUDGET` (850) chunks and then pauses; the next run carries on where it stopped. On top of that, every indexing job (this workflow and the Wahapedia one) reserves each batch in D1's `embedding_budget` table before embedding it, so together they embed at most 3,000 chunks per UTC day (a `DAILY_CHUNK_CAP` environment variable overrides it; neither workflow sets one). A page range is reserved whole or not at all, so a run that reaches the cap pauses between ranges and a run after 00:00 UTC carries on. The first full index takes two to three days; after that, an update is usually indexed within six hours. Terrain footprint PDFs are maps, so they are skipped. A document gets up to 3 attempts per version, counting runs that died part-way. Progress is in the `index_jobs` table and on each run's summary page; `GET /index-status` on the Worker summarises it. To rebuild, run the workflow by hand with `force` set to `all` or one document id.

Faction packs are indexed for their Rules Updates and FAQ pages only, since their detachments and datasheets are out of date (Chaos Daemons is current and is indexed whole). Running the workflow with `force` set to `faction-packs` removes everything indexed for those packs and indexes them again.

The repo and its Actions logs are public, so the script logs only titles and counts, and the workflow uploads no artifacts.

## What changed (the changelog)

Members ask `/rules` what an update changed: "What are the biggest changes in the dataslate?", "What changed for Space Wolves?", "Did Guilliman go up in points?". Those questions (`workers/bot/src/changes.ts`, `isChangeQuestion`) get the latest update's changes as extra sources, before the usual rules search: for one army, that army's changes (and its main army's, so Space Wolves get Space Marines changes too); otherwise an overview of the core and general changes and a little of every army's. Answers cite the document page or the article.

The changes come from four places, all written by the rules indexing workflow after each run and kept in D1 (migrations 0006 to 0008). All are searched as text and never embedded, so they use none of the Workers AI allowance. Answers use them in this order, official first.

- **GW's official update log** (`indexing/updateLog.ts`). [40k-rules.warhammer-community.com/en/update-log](https://40k-rules.warhammer-community.com/en/update-log) lists every erratum and FAQ of the current rules version ("v1.7 - December 9, 2026") under its army and publication. One page, read once a run as robots.txt allows, and rewritten into `rule_changes` (source `official-log`) only when it changes; `update_log_versions` records each version read. It wins over the two below.
- **GW's official points** (`indexing/officialPoints.ts`). Since December 2026 the Munitorum Field Manual is a set of faction pages on the same site, not a PDF. Each page shows its version and marks every cost that changed in it ("▼ (-10) 60 pts"). Those marks become one or more `official-log` rows per army, headed "Points" and cited as "Munitorum Field Manual v1.7". A chapter's page keeps only the changes its main army's page doesn't already list. Pages are read at most every 20 hours (sooner after a new update log version), one a second; `points_pages` (migration 0008) holds each page's version and hash.

- **Comparing documents** (`indexing/changelog.ts`). Re-indexing a document deletes its old chunks, so every fully indexed version of an official download is first copied to `chunk_archive`. A new version is then compared with the one before it, section by section and sentence by sentence (text that only reflowed onto other lines isn't a change), and each section with added or removed text becomes a `rule_changes` row with its army and page. A heading that names an army (in a document about many, like a Balance Dataslate) starts that army's part; a faction pack is all its army's. A document first seen on or after 9 December 2026 (`TRACKING_START`) is new, so all of it is a change; anything older with no earlier version archived is the baseline. Progress is in `doc_releases`.
- **Warhammer Community articles** (`indexing/updateArticles.ts`). Games Workshop previews and explains each update in news articles, often days before the PDFs. The site's own news listing (the JSON its news pages load) is read once a run; articles whose titles look like rules updates are read in their first week, at most once every 20 hours, one request a second, as robots.txt allows. Each is split at its headings, tagged by army like the documents, and stored as `rule_changes` rows with source `article`. The documents win where both cover a rule.

As with every other source, no GW text goes into this repo or its logs: only titles and counts are logged.

## Core Rules (GW's rules website)

The Core Rules PDF on the downloads page is still the first printing: GW puts errata into its [online Core Rules](https://40k-rules.warhammer-community.com/en/core-rules) instead. `indexing/coreRulesPage.ts` reads that page once per indexing run and indexes it as one document (`gw::core-rules`), again only when its text changes. It holds the current text with errata merged in, section 25 (Muster Armies), the Rules Appendix's entries, each section's FAQs and the Universal Rules Updates. Once it is indexed, the bot leaves out the older copies of the same rules (`NOT_SUPERSEDED` in `workers/bot/src/store.ts`): the two PDFs, unless GW reissues one later, and Wahapedia's app-only sections. If the page can't be read or looks incomplete, the copy already indexed stays. Answers cite it by section ("Core Rules, 24.18 Ignores Cover"), linked to that section.

## Missions (Rapid Ingress)

Games Workshop's mission deck isn't among the free downloads, so missions, matchups, layouts and secondaries come from the summaries at [Rapid Ingress](https://rapidingress.com/40k-missions) (not affiliated with GW; its pages say they are a summary, not the card text). The indexing workflow reads the missions page and each card page at most once a day, one request a second, as robots.txt allows. Each card becomes a `documents` row with category `rapid-ingress` (id `ri::<slug>`, `url` the card page) and is re-indexed only when its text changes. Answers cite it as "Rapid Ingress summary" with the link, and the bot should prefer official rules where both apply. The ingest Worker ignores these rows when it compares the GW feed.

## Mission pairings

Which Primary Mission a player has depends on both players' Force Dispositions, and the cards show the opponent only as a symbol, so no indexed text of a card says it. The bot used to work the missing pairings out from the order of the missions on Wahapedia's card, and got two of Disruption's the wrong way round. Now every question about dispositions' missions looks all of them up first (`workers/bot/src/pairings.ts`), and Claude may only state those:

1. Games Workshop's Event Companion: each layout page is headed with both players' missions. It wins wherever it has the pairing (some of its pages are pictures without text).
2. Rapid Ingress' mission summaries, one per pairing. A summary whose mission isn't on Wahapedia's card for that disposition is from another deck and is left out, since Wahapedia beats Rapid Ingress. (So is an Event Companion page with such a mission, once a summary at least as new as the page agrees with Wahapedia's card.)

A pairing neither has is given as "not known", never guessed. No pairing is written in the code, so a new mission deck changes the answers as soon as it is indexed. After every indexing run the `Eval changelog` workflow also checks that all 25 pairings can be read from the live index and that the sources agree (`workers/bot/scripts/eval-pairings.ts`).

## The steps before the first turn

A battle's steps are one short chunk each ("Roll off: the winner takes the first turn."), too short for the search to find reliably, so a question like "do I redeploy before I know who goes first?" used to get the redeploy step without the order. Questions about going first, deploying, redeploying or pre-battle rules now get every step in order (`workers/bot/src/battleSteps.ts`), read from Games Workshop's Event Companion and from the Chapter Approved mission deck. The `Eval changelog` workflow checks that both can still be read and agree.

## Disposition matchups (/matchup, community opinion)

`/matchup` answers strategy questions such as "what are the hardest matchups for Disruption?" from community opinion. Every answer is labelled "Community opinion (not rules)" and links the articles it used. The one thing it takes from the rules index is which missions each matchup plays now (see [Mission pairings](#mission-pairings)), and `/rules` never reads these articles.

- **Hand-written notes.** [Tabletop Battles](https://www.tabletopbattles.com/tag/force-dispositions/) (Goonhammer until 2026) wrote the main Force Disposition reviews, rating every matchup out of 5, but its site turns automated readers away. So `workers/bot/src/matchupNotes.ts` holds short notes in our own words on each review's ratings and reasons, plus its beginner's guide, with links. Fixes or new reviews go through a normal PR.
- **Fetched articles.** `indexing/community.ts`, run by the rules indexing workflow, reads each site in its `SOURCES` (Frontline Gaming, Spikey Bits, and Tabletop Battles in case it lets us in) through the public WordPress API, searching post titles for "disposition". Each site is read at most once a day, one request a second or slower if robots.txt sets a Crawl-delay, and only where robots.txt allows. A site that refuses is recorded in `community_checks` and asked again the next day. Adding a source is one line.
- Fetched articles are split at their headings into `community_articles` and the full-text table `community_sections` (migration 0005). They are searched with SQLite FTS5, not embedded, so they use none of the daily Workers AI allowance. Notes and fetched sections go to Claude together, the notes first.
- The articles are their authors' copyright: fetched text lives only in D1, never in this repo or its logs, the notes are brief paraphrases, and answers summarise in a few sentences with links.

## Faction rules and missions (Wahapedia)

The faction packs on the downloads page are out of date (Chaos Daemons excepted), so army rules, detachments (rules, enhancements, stratagems), datasheets and the Chapter Approved mission deck come from [Wahapedia](https://wahapedia.ru/wh40k11ed/) instead. So do Core Rules section 25, Muster Armies (battle sizes, the enhancement limit, unit limits), and the Rules Appendix entries that explain the Core Rules (such as 05.02.01 Multiple Toughness Characteristics): Games Workshop publishes them only in the Warhammer 40,000 app, and the free Core Rules PDF stops at section 24 and prints only a few appendix entries. The faction packs' Rules Updates and FAQs are still indexed from Games Workshop, and **official documents always win** where they disagree with Wahapedia.

- Faction content comes from Wahapedia's [data export](https://wahapedia.ru/wh40k11ed/the-rules/data-export/), a set of CSV files the site publishes for tools like this one; the mission deck page, the Core Rules page (only its app-only sections, from Muster Armies on) and the Rules Appendix page (only its numbered entries) are read as HTML, and so is each faction's own page, for its army rules and the weapons its enhancements give. The export leaves some of those out, along with everything the page draws as a picture or dice (`parseArmyRules` turns those into words); a page that can't be read keeps what was read from it last time. robots.txt allows all of them. A check is two requests (`Last_update.csv` and the site map) at most once a day; only when something changed are the files (about twenty) and the faction pages (about twenty-five) read again, one a second, with our own user agent. Boarding Actions rules are left out, and so are Warhammer Legends datasheets, except those of the armies whose Legends are in the official app (Space Marines, Orks and Adeptus Custodes). After changing what is read, raise `FACTION_READER` in `indexing/wahapediaSync.ts` so the next run reads the factions again.
- `indexing/wahapedia.ts` turns them into documents (one for each faction's army rules, one per detachment, one per datasheet, one for the mission deck, one for the app-only Core Rules sections, one for the Rules Appendix), `indexing/wahapediaSync.ts` keeps them up to date, and `indexing/wahapediaMain.ts` is the entry point. Each document is a `documents` row with category `wahapedia` and id `wp::<army|det|unit|mission|rules>::<id>`; `last_updated` is the GW errata date Wahapedia says it includes, or the day its text first appeared. The rules PDF workflow leaves these rows alone.
- Wahapedia reproduces Games Workshop's text, so **none of it is in this repo**. The documents live as Markdown in a private repository, `strakerc/wh40k-rules-data`, whose `Refresh Wahapedia rules` workflow checks out this repo's `main`, runs `indexing/wahapediaMain.ts`, and commits the changes (so its history shows every rules change). A copy of that workflow and README is in [`docs/wahapedia-data-repo/`](docs/wahapedia-data-repo/). The private repo needs its own `CLOUDFLARE_API_TOKEN` secret. GitHub never fires that workflow's schedule, so the bot's cron starts it each night at about 04:20 UTC (see [Nightly Wahapedia refresh](workers/bot/README.md#nightly-wahapedia-refresh)).
- Answers cite it as "Wahapedia: <Faction> - <Detachment or unit>, <section>", linked to the Wahapedia page.
- Budget: the full set is about 1,400 documents, 8,000 chunks and 2.6 million characters: roughly 5,000 Workers AI neurons in all, spread over the first four days at 2,000 chunks a run and one run a day (the free allowance is 10,000 a day, shared with the PDFs and the bot). After that, only changed documents are re-embedded.

## Copyright

The rules PDFs belong to Games Workshop. This repo never contains them or text extracted from them: they live only in a private R2 bucket. Discord posts link to the official downloads rather than attaching files. Keep the bucket private.

## Setup

```sh
npm install
npx wrangler login
# The D1 database (wh40k-rules) already exists; its id is in the wrangler configs.
npx wrangler r2 bucket create wh40k-rules-pdfs
# The wh40k-rules Vectorize index (768 dimensions, cosine) is shared with the bot; see workers/bot/README.md.
npm run db:migrate
npx wrangler secret put ADMIN_TOKEN --config workers/ingest/wrangler.jsonc
npx wrangler secret put DISCORD_WEBHOOK_URL --config workers/ingest/wrangler.jsonc   # optional
npm run deploy:ingest
```

For indexing, create a Cloudflare API token at <https://dash.cloudflare.com/profile/api-tokens> for this account with D1 Edit, Vectorize Edit, Workers R2 Storage Edit and Workers AI Read (the bot's auto-deploy shares this token and also needs Workers Scripts Edit, Queues Edit and Account Settings Read), and save it as the `CLOUDFLARE_API_TOKEN` secret at <https://github.com/strakerc/wh40k-rules-bot/settings/secrets/actions>. Then start the first run from the Actions tab (Index rules PDFs, Run workflow).

With that token saved, [`Deploy bot`](.github/workflows/deploy-bot.yml) runs after every merge to `main` that changes the bot, and [`Deploy ingest`](.github/workflows/deploy-ingest.yml) runs when started from the Actions tab (Run workflow). Each applies the D1 migrations, deploys the Worker it's named for, checks its `/health` and rolls back a version that fails it. Together they replace `npm run db:migrate` and `npm run deploy:ingest` above.

Check that Cloudflare can reach the site (read-only), and run the first sync without waiting for the cron:

```sh
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://wh40k-ingest.<your-subdomain>.workers.dev/check
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://wh40k-ingest.<your-subdomain>.workers.dev/sync
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://wh40k-ingest.<your-subdomain>.workers.dev/index-status
```

## Development

```sh
npm test          # unit tests
npm run typecheck
npm run dev:ingest  # local Worker; trigger the cron at /__scheduled
```
