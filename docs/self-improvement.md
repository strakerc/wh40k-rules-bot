# How the rules bot improves itself

Three loops, from fastest to slowest.

## 1. Corrections become community notes (immediately)

A member presses **Correct this**, or replies to an answer saying what the right ruling is. Every 15 minutes the bot reads replies to its answers from the last 7 days, and Claude sorts each one (correction, disagree, agree, question, other). A correction is saved like a button correction (`bot_corrections.source = 'reply'`). It is indexed for similar questions and shown under the member's reply with **Verify / Reject** buttons for moderators. Emoji reactions on answers are saved as counts in `bot_reactions`.

Reading other members' text needs the **Message Content** intent on the Discord app (Bot page > Privileged Gateway Intents). Without it, replies are saved as `unreadable` and nothing is learned from them.

Members can also teach the bot shorthand with `/glossary add` (`PB` = Plaguebearers). It is posted with **Verify / Reject** for moderators, and used to read questions once verified.

## 2. Weekly self-improvement (a scheduled Claude session)

Once a week a scheduled Claude Code session runs `docs/self-improvement-session.md`. It reads the week's feedback from D1 (read-only) and picks the single most common, fixable cause of wrong answers. It makes one small change: the answer prompt, retrieval settings, or code, with a test. The change goes through the same rules as any other: `/code-review` and `/security-review` until both pass, CI green, then merge. After the merge it deploys and is announced automatically.

Guardrails:
- **One change per week**, under about 200 changed lines, with a test that shows the problem.
- **No secrets and no member data in the repo.** It is public. PRs never quote members' messages and never include real names or roster tidbits. Members are named only as `<@discord-id>` in the "What will members notice?" section.
- **Official text wins.** A change may never tell the bot to trust community notes over the official rules, or to stop citing sources.
- **Rollback:** every change is one squash commit. `git revert <sha>` on main, merged like any other PR, deploys the previous behaviour. If a new version fails its health check, the deploy workflow rolls back to the previous version by itself.

## 3. Announcements (after every deploy)

`.github/workflows/deploy-bot.yml` bundles the "What will members notice?" section of recent merged PRs into the Worker (`src/release-notes.json`). Once that version is live, the bot's scheduled job posts one "New achievement!" announcement in `RELEASE_CHANNEL` (#rulez-chat) for any change it hasn't announced yet. It is written in the voice of a theatrical dungeon System AI and teases the members the note names. `bot_releases` records what was announced, so nothing is posted twice. A post that breaks the format or uses a banned word is regenerated once. A post isn't made until the new version has been live for 10 minutes, so a version the deploy rolls back is never announced. After a failed post each change is tried alone, and a change that fails six times (about an hour and a half) is given up on, so it can't block later ones. A note that says only "Nothing" is never announced, and is recorded as silent, so text added to that PR later is never announced either.

Set `RELEASE_CHANNEL` to `""` in `wrangler.jsonc` to only log announcements (they are still recorded as handled).
