// Starts the nightly Wahapedia refresh in strakerc/wh40k-rules-data from the bot's cron. That workflow's own
// GitHub schedule never fires (starting it by hand works), so once a UTC day, on the first light cron run at or
// after 04:20 UTC, the bot asks GitHub to run it.

export const REFRESH_JOB = "wahapedia-refresh";
/** The first run at or after this time of day (UTC) starts the refresh. */
export const REFRESH_AFTER_UTC_MINUTES = 4 * 60 + 20;
export const REFRESH_DISPATCH_URL =
  "https://api.github.com/repos/strakerc/wh40k-rules-data/actions/workflows/refresh.yml/dispatches";
const TIMEOUT_MS = 15 * 1000;

/** Claims a job for one UTC day, so overlapping runs start it once; `release` gives the day back for a retry. */
export interface DispatchStore {
  /** True only for the run that claimed the day. */
  claim(name: string, day: string, at: string): Promise<boolean>;
  release(name: string, day: string): Promise<void>;
}

export function d1DispatchStore(db: D1Database): DispatchStore {
  return {
    async claim(name, day, at) {
      const r = await db.prepare("INSERT OR IGNORE INTO bot_cron_dispatches (name, day, at) VALUES (?, ?, ?)")
        .bind(name, day, at).run();
      return (r.meta.changes ?? 0) > 0;
    },
    async release(name, day) {
      await db.prepare("DELETE FROM bot_cron_dispatches WHERE name = ? AND day = ?").bind(name, day).run();
    },
  };
}

/**
 * What this isolate already knows, so the isolate that settled the day skips the D1 query on the rest of its runs,
 * and says only once a day that the token is missing. Losing it (a new isolate) costs one query, never a second start.
 */
export interface DispatchMemo {
  doneDay?: string;
  noTokenDay?: string;
}
const isolateMemo: DispatchMemo = {};

export type DispatchResult = "not_yet" | "no_token" | "done_already" | "dispatched" | "failed";

export interface DispatchDeps {
  token: string | undefined;
  store: DispatchStore;
  /** When the cron run was scheduled (ms since the epoch). */
  scheduledTimeMs: number;
  fetch?: typeof fetch;
  now?: () => string;
  memo?: DispatchMemo;
}

/** Never throws: every failure is logged, and a failed start is retried on a later run the same day. */
export async function dispatchWahapediaRefresh(deps: DispatchDeps): Promise<DispatchResult> {
  const memo = deps.memo ?? isolateMemo;
  const when = new Date(deps.scheduledTimeMs);
  if (when.getUTCHours() * 60 + when.getUTCMinutes() < REFRESH_AFTER_UTC_MINUTES) return "not_yet";
  const day = when.toISOString().slice(0, 10);
  if (memo.doneDay === day) return "done_already";
  const token = deps.token?.trim();
  if (!token) {
    if (memo.noTokenDay !== day) {
      memo.noTokenDay = day;
      console.log(JSON.stringify({ event: "wahapedia_dispatch_skipped", reason: "GITHUB_DISPATCH_TOKEN is not set" }));
    }
    return "no_token";
  }

  let claimed: boolean;
  try {
    claimed = await deps.store.claim(REFRESH_JOB, day, (deps.now ?? (() => new Date().toISOString()))());
  } catch (err) {
    console.error(JSON.stringify({ event: "wahapedia_dispatch_failed", day, error: String(err) }));
    return "failed";
  }
  // Not remembered: the run holding the day may still fail and give it back for a retry.
  if (!claimed) return "done_already";

  let failure: Record<string, unknown> | undefined;
  try {
    const res = await (deps.fetch ?? fetch)(REFRESH_DISPATCH_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "wh40k-rules-bot",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref: "main" }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      memo.doneDay = day;
      console.log(JSON.stringify({ event: "wahapedia_dispatched", day, status: res.status }));
      return "dispatched";
    }
    const message = await githubMessage(res);
    if (!retryable(res, message)) {
      // A bad or expired token, missing access, or a renamed workflow: trying every 5 minutes won't help and only
      // sends the bad token again. The day stays claimed; tomorrow's run tries again (or start it by hand).
      memo.doneDay = day;
      console.error(JSON.stringify({ event: "wahapedia_dispatch_failed", day, status: res.status, message, retry: "tomorrow" }));
      return "failed";
    }
    failure = { status: res.status, message };
  } catch (err) {
    // No answer: GitHub may still have started it. A second refresh the same day is harmless (it checks
    // Wahapedia at most once a day), a missed one is not, so this retries too.
    failure = { error: String(err) };
  }

  console.error(JSON.stringify({ event: "wahapedia_dispatch_failed", day, ...failure, retry: "next run" }));
  try {
    await deps.store.release(REFRESH_JOB, day);
  } catch (err) {
    // The day stays claimed, so no run retries it today; tomorrow's run starts as usual.
    console.error(JSON.stringify({ event: "wahapedia_dispatch_release_failed", day, error: String(err) }));
  }
  return "failed";
}

/**
 * GitHub being busy or down, or rate limiting, passes; any other refusal won't by itself. GitHub sends its
 * rate limits as 429 or as 403 with a retry-after header, no requests left, or a message saying so.
 */
function retryable(res: Response, message: string | undefined): boolean {
  if (res.status === 429 || res.status >= 500) return true;
  return res.status === 403 && (
    res.headers.has("retry-after") || res.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(message ?? "")
  );
}

/** GitHub's own error message (e.g. "Bad credentials"), short; never the request, so never the token. */
async function githubMessage(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { message?: unknown };
    return typeof body.message === "string" ? body.message.slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}
