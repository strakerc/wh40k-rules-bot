# wh40k-rules-bot

Discord bot for Warhammer 40,000 rules questions. It keeps an up-to-date copy of the official rules downloads, answers questions with citations, and learns from members' corrections.

Built on Cloudflare Workers.

## Status

| Piece | State |
| --- | --- |
| `workers/ingest`: daily check of the downloads page, store PDFs, post changes to Discord | **This PR** |
| PDF text extraction, chunking and search index (D1 + Vectorize) | Next |
| Rule-level diffs and change summaries | Next |
| Discord Q&A bot with citations and corrections | Later |

## How the daily check works

The [40k downloads page](https://www.warhammer-community.com/en-gb/downloads/warhammer-40000/) loads its file list from a JSON feed (`POST /api/search/downloads/`). Each entry has a stable id, a category, created and last-updated dates, and a PDF filename. Games Workshop gives every new upload a new filename, so:

1. A cron trigger (every 6 hours) reads the feed. A run with no changes makes one request.
2. It compares each entry with the `documents` table in D1. A known id with a new filename is an update; an unknown id is new; an id missing from the feed is removed.
3. New and updated PDFs are streamed into a private R2 bucket (every version is kept), then D1 is updated. If a download fails, D1 is not touched, so the next run retries it. At most `MAX_DOWNLOADS_PER_RUN` (20) files are fetched per run to stay inside Workers' limits; the rest roll over to the next run.
4. If `DISCORD_WEBHOOK_URL` is set, a summary with links to the official downloads is posted to Discord, including files that failed and runs that failed outright. Messages are saved with the run first, so a failed post is retried on the next run without repeats.

An empty feed is treated as an error, never as "every rule was deleted".

## Copyright

The rules PDFs belong to Games Workshop. This repo never contains them or text extracted from them: they live only in a private R2 bucket. Discord posts link to the official downloads rather than attaching files. Keep the bucket private.

## Setup

```sh
npm install
npx wrangler login
npx wrangler d1 create wh40k-rules        # paste the id into workers/ingest/wrangler.jsonc
npx wrangler r2 bucket create wh40k-rules-pdfs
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

The first sync downloads about 435 MB (39 files), which fits in R2's free tier.

## Development

```sh
npm test          # unit tests
npm run typecheck
npm run dev:ingest  # local Worker; trigger the cron at /__scheduled
```
