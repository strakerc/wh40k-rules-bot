# wh40k-rules-data (private)

Faction rules, detachments, stratagems, enhancements, datasheets, the mission deck, the app-only Core Rules sections (Muster Armies) and the Rules Appendix for Warhammer 40,000 11th edition, from [Wahapedia](https://wahapedia.ru/wh40k11ed/) (powered by Wahapedia's data export). This text reproduces Games Workshop's rules, so **keep this repository private**.

The [wh40k-rules-bot](https://github.com/strakerc/wh40k-rules-bot) Discord bot searches it alongside the official Games Workshop downloads. Official documents always win where they disagree.

- `data/docs/` holds one Markdown file per document (`<faction>/army-rules.md`, `<faction>/detachments/…`, `<faction>/units/…`, `missions/…`). The git history shows every change.
- `data/manifest.json` records each document's version, when that text first appeared, and the GW errata date Wahapedia says it includes.
- `.github/workflows/refresh.yml` is started every night at about 04:20 UTC by the bot's cron (GitHub never fires its own schedule here; see "Nightly Wahapedia refresh" in the bot's `workers/bot/README.md`), and can be started by hand from the Actions tab. It checks Wahapedia at most once a day (two small requests, then about twenty files only if the export changed), updates the bot's search index, and commits what changed.

Don't edit the files by hand: the next refresh overwrites them. The code lives in the bot repo (`indexing/wahapedia*.ts`); this repo only holds data and the workflow.

Setup: add the `CLOUDFLARE_API_TOKEN` secret under Settings → Secrets and variables → Actions, then run the workflow once from the Actions tab.
