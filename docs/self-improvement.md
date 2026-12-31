# How the rules bot improves itself

Four loops, from fastest to slowest.

## 1. Corrections become community notes (immediately)

A member presses **Correct this**, or replies to an answer saying what the right ruling is. Every 5 minutes the bot reads replies to its answers from the last 7 days, and Claude sorts each one (correction, disagree, agree, question, other). A correction is saved like a button correction (`bot_corrections.source = 'reply'`). It is indexed for similar questions and shown under the member's reply with **Verify / Reject** buttons for moderators. Emoji reactions on answers are saved as counts in `bot_reactions`.

Reading other members' text needs the **Message Content** intent on the Discord app (Bot page > Privileged Gateway Intents). Without it, replies are saved as `unreadable` and nothing is learned from them.

Members can also teach the bot shorthand with `/glossary add` (`PB` = Plaguebearers). It is posted with **Verify / Reject** for moderators, and used to read questions once verified.

Before any of that, an answer checks itself: Claude sees the table of contents of the online Core Rules and opens the sections the ruling turns on before it answers (`src/coreContents.ts`). When Claude says the ruling depends on a rule its sources don't include, the bot looks that rule up by section number, name or meaning and asks once more with it (`src/secondLook.ts`).

## 2. Follow-up answers (within about 10 minutes)

When an answer gets a correction, the bot answers the question again and posts the new ruling as a reply under the old answer, headed "🔄 Second look, after a correction from @member". Corrections made within 5 minutes of the first one on an answer are answered together, in one follow-up (`src/followups.ts`, `migrations/0108_bot_followups.sql`).

- **When:** the cron runs every 5 minutes. Once the first correction on an answer is 5 minutes old, it claims every correction from that window (`bot_corrections.followup_id`) and queues a job; the answers queue's consumer writes and posts the follow-up. A correction made later starts the next window. Each run queues one new follow-up and retries one failed one, first thing (after the roster sync on the :00 and :30 runs), so a long run before it never holds them up.
- **Which corrections:** ones members can see. A button correction counts at once; one read from a reply counts once its review card is shown. Rejected corrections, corrections to private answers and corrections more than a day old are left out. Corrections made before follow-ups existed never get one.
- **What Claude sees:** the usual sources and notes, with the corrections first, plus its previous answer. It checks each correction against the sources: when the rules back the old answer, the follow-up keeps it and says why the correction doesn't hold.
- **Limits:** an answer gets at most 2 follow-ups, and the bot posts at most 20 in any 24 hours, since a button correction counts without a moderator's review. Corrections past a limit are still notes for future answers.
- **One at a time:** an answer's next follow-up waits until the one before it is posted or given up, and is judged against the ruling members see now (the last follow-up's, counting one whose post got no answer, since it may be in the channel), with the corrections it answered included.
- **Once only:** a follow-up is posted only by the delivery that moves it from queued to posting. A failed Claude call, or a post Discord refused, is tried again by the cron (3 tries in all, and only within a day of being made), and so is one the queue dropped (still queued or being written after 20 minutes). One that may have gone out (a timeout, or a dropped job whose ruling was already written) is never retried. Claude declining to write one is not retried either.
- **It can be corrected too:** a follow-up is saved as an answer of its own (`fu<id>` in `bot_answers`), with the usual buttons.

## 3. Daily answer review (a scheduled Claude session)

Once a day a scheduled Claude Code session runs `docs/self-improvement-session.md`. It reads every public answer since the last review from D1 (read-only), with any feedback, and checks each one against the indexed rules itself, so an answer nobody flagged still counts: a wrong ruling, or a "go and check" about a rule that was indexed all along. It picks the most common, fixable cause and makes one small change: the answer prompt, retrieval, or code, with a test. The change goes through the same rules as any other: `/code-review` and `/security-review` until both pass, CI green, then merge. After the merge it deploys and is announced automatically. (It replaced a weekly session that only looked at answers members had flagged.)

Guardrails:
- **One change per day at most**, under about 200 changed lines, with a test that shows the problem.
- **No secrets and no member data in the repo.** It is public. PRs never quote members' messages and never include real names or roster tidbits. Members are named only as `<@discord-id>` in the "What will members notice?" section.
- **Official text wins.** A change may never tell the bot to trust community notes over the official rules, or to stop citing sources.
- **Rollback:** every change is one squash commit. `git revert <sha>` on main, merged like any other PR, deploys the previous behaviour. If a new version fails its health check, the deploy workflow rolls back to the previous version by itself.

## 4. Announcements (after every deploy)

`.github/workflows/deploy-bot.yml` bundles the "What will members notice?" section of recent merged PRs into the Worker (`src/release-notes.json`). Once that version is live, the bot's scheduled job posts one "New achievement!" announcement in `RELEASE_CHANNEL` (#rulez-chat) for any change it hasn't announced yet. It is written in the voice of a theatrical dungeon System AI and teases the members the note names. `bot_releases` records what was announced, so nothing is posted twice. A post that breaks the format or uses a banned word is regenerated once. A post isn't made until the new version has been live for 10 minutes, so a version the deploy rolls back is never announced. After a failed post each change is tried alone, and a change that fails six times (about an hour and a half) is given up on, so it can't block later ones. A note that says only "Nothing" is never announced, and is recorded as silent, so text added to that PR later is never announced either.

Set `RELEASE_CHANNEL` to `""` in `wrangler.jsonc` to only log announcements (they are still recorded as handled).
