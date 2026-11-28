// CI check: every pull request must say what members will notice once it is live, or say "Nothing".
// The bot announces live changes only from that section, so a PR without it would go live unannounced.
// Reads the PR body from the PR_BODY environment variable (set by .github/workflows/pr-note.yml).
import { NOTE_HEADING, noteStatus } from "../src/releaseNotes.ts";

const status = noteStatus(process.env.PR_BODY);
if (status === "missing") {
  console.log(`::error::Add a "## ${NOTE_HEADING}" section to the pull request description: one to four plain sentences on what members will see in Discord, or just "Nothing". The bot announces the change from it once it is live.`);
  process.exit(1);
}
console.log(status === "silent" ? "Members won't notice this change: it won't be announced." : "This change will be announced once it is live.");
