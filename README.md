# wh40k-rules-bot

Discord bot for Warhammer 40,000 rules questions. It keeps an up-to-date copy of the official rules downloads, answers questions with citations, and learns from members' corrections.

Built on Cloudflare Workers.

## Status

| Piece | State |
| --- | --- |
| `workers/ingest`: check of the downloads page every 6 hours, store PDFs, post changes to Discord | Done |
| `workers/ingest`: PDF text extraction, chunking and search index (D1 + Vectorize) | Done |
| `workers/bot`: Discord Q&A bot with citations and corrections | Done |
| Rule-level diffs and change summaries | Next |

## How the daily check works

The [40k downloads page](https://www.warhammer-community.com/en-gb/downloads/warhammer-40000/) loads its file list from a JSON feed (`POST /api/search/downloads/`). Each entry has a stable id, a category, created and last-updated dates, and a PDF filename. Games Workshop gives every new upload a new filename, so:

1. A cron trigger (every 6 hours) reads the feed. A run with no changes makes one request.
2. It compares each entry with the `documents` table in D1. A known id with a new filename is an update; an unknown id is new; an id missing from the feed is removed.
3. New and updated PDFs are streamed into a private R2 bucket (every version is kept), then D1 is updated. If a download fails, D1 is not touched, so the next run retries it. At most `MAX_DOWNLOADS_PER_RUN` (20) files are fetched per run to stay inside Workers' limits; the rest roll over to the next run.
4. If `DISCORD_WEBHOOK_URL` is set, a summary with links to the official downloads is posted to Discord, including files that failed and runs that failed outright. Messages are saved with the run first, so a failed post is retried on the next run without repeats.

An empty feed is treated as an error, never as "every rule was deleted".

## How indexing works

After each check, every live document whose current PDF has not been indexed (new, updated, failed with attempts left, or stalled) is queued on `wh40k-index`. The queue consumer, in the same Worker:

1. Reads the PDF from R2 with pdf.js (`unpdf`) and joins its text into lines with their font sizes.
2. Finds the body-text size from a sample of pages; lines noticeably larger, or slightly larger and in capitals, are headings (rule, stratagem and datasheet names).
3. Cuts each page into chunks under the heading in force (a heading carries over page breaks), at most ~1,500 characters, and keeps the page number for citations. Chunk ids are `<doc_id>:<page>:<n>`.
4. Embeds `title + heading + text` with `@cf/baai/bge-base-en-v1.5` into the `wh40k-rules` Vectorize index and writes the chunks to D1.
5. Handles 25 pages per message and queues the next range, so a 40 MB faction pack never hits Worker limits.
6. When the last range of a new version is done, deletes the previous version's chunks and vectors. Until then the bot ignores chunks that don't match the document's current file.

Terrain footprint PDFs are maps, so they are skipped. Progress is in the `index_jobs` table; `GET /index-status` summarises it, and a document gets up to 3 attempts per version in total, counting jobs that died (for example on a CPU limit). `POST /reindex?force=all` rebuilds everything, or `?force=<object id>` one document.

## Copyright

The rules PDFs belong to Games Workshop. This repo never contains them or text extracted from them: they live only in a private R2 bucket. Discord posts link to the official downloads rather than attaching files. Keep the bucket private.

## Setup

```sh
npm install
npx wrangler login
# The D1 database (wh40k-rules) already exists; its id is in the wrangler configs.
npx wrangler r2 bucket create wh40k-rules-pdfs
npx wrangler queues create wh40k-index
# The wh40k-rules Vectorize index (768 dimensions, cosine) is shared with the bot; see workers/bot/README.md.
npm run db:migrate
npx wrangler secret put ADMIN_TOKEN --config workers/ingest/wrangler.jsonc
npx wrangler secret put DISCORD_WEBHOOK_URL --config workers/ingest/wrangler.jsonc   # optional
npm run deploy:ingest
```

Then check that Cloudflare can reach the site (read-only):

```sh
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://wh40k-ingest.<your-subdomain>.workers.dev/check
```

and run the first full sync without waiting for the cron:

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://wh40k-ingest.<your-subdomain>.workers.dev/sync
```

The first sync downloads about 435 MB (39 files), which fits in R2's free tier. Indexing needs the Workers paid plan (queues and up to 5 minutes of CPU per job). To queue indexing straight away, and to watch it:

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://wh40k-ingest.<your-subdomain>.workers.dev/reindex
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://wh40k-ingest.<your-subdomain>.workers.dev/index-status
```

## Development

```sh
npm test          # unit tests
npm run typecheck
npm run dev:ingest  # local Worker; trigger the cron at /__scheduled
```
