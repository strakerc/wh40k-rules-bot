// Run by .github/workflows/deploy-bot.yml before `wrangler deploy`: writes the "What will members notice?"
// notes of recently merged pull requests into src/release-notes.json, which is bundled into the Worker.
// After the new version is live, the Worker's scheduled job announces the ones it hasn't announced yet.
// The committed file is empty, so a deploy from a PC announces nothing.
// Only changes whose merge commit is part of the commit being deployed (GITHUB_SHA) are bundled, so nothing is
// announced before its code is live. Changes that touch nothing this workflow deploys (the ingest Worker is
// deployed by hand), or that were reverted since, are left out. Needs a full-history checkout.
// Needs GITHUB_TOKEN and GITHUB_REPOSITORY (both set in GitHub Actions). Never fails the deploy:
// if GitHub can't be read it writes an empty list, and the changes are announced on a later deploy.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { extractNote, type ReleaseNotesFile } from "../src/releaseNotes.ts";

const OUT = "workers/bot/src/release-notes.json";
const MAX_ITEMS = 20;
const MAX_AGE_DAYS = 30;

function isAncestor(commit: string, head: string): boolean {
  if (!/^[0-9a-f]{7,40}$/i.test(commit) || !/^([0-9a-f]{7,40}|HEAD)$/i.test(head)) return false;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", commit, head], { stdio: "ignore" });
    return true;
  } catch {
    return false; // not an ancestor, or not in this checkout
  }
}

interface Pull {
  number: number;
  updated_at: string;
  merged_at: string | null;
  merge_commit_sha: string | null;
  body: string | null;
}

const MAX_PAGES = 5;
/** What this workflow deploys (its trigger paths). */
const DEPLOYED = [/^workers\/bot\//, /^migrations\//, /^package(-lock)?\.json$/, /^\.github\/workflows\/deploy-bot\.yml$/];

function git(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

/**
 * Whether the merge commit changed anything this workflow deploys. Unknown (not in the checkout): yes.
 * PRs here are squash-merged, so the merge commit holds the whole change.
 */
function touchesBot(commit: string): boolean {
  if (!/^[0-9a-f]{7,40}$/i.test(commit)) return false;
  try {
    const files = git(["diff", "--name-only", `${commit}^1`, commit]).split("\n").filter(Boolean);
    return files.some((f) => DEPLOYED.some((re) => re.test(f)));
  } catch {
    return true;
  }
}

/**
 * Commits whose change is undone at head: reverted by a later commit ("This reverts commit <sha>", as GitHub's
 * Revert button writes), unless that revert was itself reverted (the change landed again).
 */
function revertedCommits(head: string, sinceIso: string): string[] {
  let log: string;
  try {
    log = git(["log", `--since=${sinceIso}`, "--format=%H%x00%B%x1e", head]);
  } catch {
    return [];
  }
  const reverts = new Map<string, string[]>(); // commit -> the commits it reverts
  for (const entry of log.split("\x1e")) {
    const [sha, body = ""] = entry.trim().split("\x00");
    if (!sha) continue;
    reverts.set(sha.toLowerCase(), [...body.matchAll(/This reverts commit ([0-9a-f]{7,40})/gi)].map((m) => m[1]!.toLowerCase()));
  }
  const same = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);
  const memo = new Map<string, boolean>();
  // Undone if some revert of it is itself still in effect. Reverts always come later, so this ends.
  const undone = (target: string): boolean => {
    if (memo.has(target)) return memo.get(target)!;
    memo.set(target, false);
    const result = [...reverts].some(([sha, targets]) => targets.some((t) => same(t, target)) && !undone(sha));
    memo.set(target, result);
    return result;
  };
  return [...new Set([...reverts.values()].flat())].filter(undone);
}

async function collect(): Promise<ReleaseNotesFile> {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) throw new Error("GITHUB_REPOSITORY and GITHUB_TOKEN are needed");
  const cutoff = Date.now() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  // Closed PRs, most recently updated first, until they are older than the cutoff (a PR merged since was updated since).
  const pulls: Pull[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(`https://api.github.com/repos/${repo}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wh40k-rules-bot-deploy" },
    });
    if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}`);
    const batch = (await res.json()) as Pull[];
    pulls.push(...batch);
    if (batch.length < 100 || Date.parse(batch.at(-1)!.updated_at) < cutoff) break;
  }
  const head = process.env.GITHUB_SHA || "HEAD";
  const reverted = revertedCommits(head, new Date(cutoff).toISOString());
  const isReverted = (p: Pull) => reverted.some((r) => p.merge_commit_sha!.toLowerCase().startsWith(r));
  const merged = pulls.filter((p) => p.merged_at && Date.parse(p.merged_at) >= cutoff && p.merge_commit_sha && isAncestor(p.merge_commit_sha, head));
  const silent: number[] = [];
  const all = merged
    .filter((p) => touchesBot(p.merge_commit_sha!))
    .flatMap((p) => {
      // A reverted change counts as having nothing to announce, so it never is.
      const note = isReverted(p) ? null : extractNote(p.body);
      if (!note) silent.push(p.number);
      return note ? [{ number: p.number, mergedAt: p.merged_at!, note }] : [];
    })
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  const cut = all.slice(MAX_ITEMS);
  if (cut.length) console.log(`::warning::Only the ${MAX_ITEMS} newest notes are bundled; any of these not announced yet won't be: ${cut.map((i) => `#${i.number}`).join(", ")}`);
  return { items: all.slice(0, MAX_ITEMS), silent };
}

let file: ReleaseNotesFile = { items: [] };
try {
  file = await collect();
} catch (err) {
  console.log(`::warning::Release notes not collected, nothing will be announced this time: ${String(err)}`);
}
writeFileSync(OUT, JSON.stringify(file, null, 2) + "\n");
console.log(`Bundled ${file.items.length} release note(s): ${file.items.map((i) => `#${i.number}`).join(", ") || "none"}`);
