// One indexing run: picks the documents that need (re)indexing and works through
// them a range of pages at a time until done or out of budget.
//
// Logs name documents by title and give counts only. Never log rules text:
// the Actions logs of this public repo are public.

import { indexRange, planIndexing, DEFAULT_INDEX_OPTIONS, type IndexDeps, type IndexMessage, type IndexOptions } from "../workers/ingest/src/indexer";
import { BudgetError } from "./cloudflare";
import type { JobStore } from "./deps";

export interface RunOptions {
  /** Most chunks to embed in one run, to stay inside Workers AI's free daily allowance. */
  chunkBudget: number;
  force?: string;
  index?: IndexOptions;
  log?: (line: string) => void;
}

export interface RunReport {
  done: string[];
  failed: { title: string; error: string }[];
  paused: string[];
  gaveUp: string[];
  chunks: number;
  stoppedOnBudget: boolean;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Wraps deps so every saved chunk counts against the run's budget. */
function counting(deps: Omit<IndexDeps, "enqueue">, onChunks: (n: number) => void, enqueue: (m: IndexMessage) => void): IndexDeps {
  return {
    ...deps,
    async saveChunks(chunks) {
      await deps.saveChunks(chunks);
      onChunks(chunks.length);
    },
    async enqueue(msg) {
      enqueue(msg);
    },
  };
}

export async function runIndexing(deps: Omit<IndexDeps, "enqueue">, jobs: JobStore, opts: RunOptions): Promise<RunReport> {
  const log = opts.log ?? (() => {});
  const report: RunReport = { done: [], failed: [], paused: [], gaveUp: [], chunks: 0, stoppedOnBudget: false };
  if (opts.force) await jobs.forget(opts.force);

  const titles = await jobs.titles();
  const title = (id: string) => titles.get(id) ?? id;
  const actions = planIndexing(await jobs.planRows());
  log(`${actions.length} document(s) to work on`);

  const queued: { next: IndexMessage | null } = { next: null };
  const d = counting(deps, (n) => (report.chunks += n), (m) => (queued.next = m));

  // Bookkeeping that fails (D1 down past its retries) is logged, not thrown, so the run
  // still reaches its summary. A job left "pending" is picked up again later.
  const safely = async (what: string, f: () => Promise<void>) => {
    try {
      await f();
    } catch (err) {
      log(`Could not record ${what}: ${message(err)}`);
    }
  };

  for (const action of actions) {
    if (action.kind === "give-up") {
      await safely(`giving up on ${title(action.objectId)}`, () => jobs.giveUp(action));
      report.gaveUp.push(title(action.objectId));
      log(`Gave up on ${title(action.objectId)}: ${action.error}`);
      continue;
    }
    // Out of budget: leave the rest as they are. They are picked up in the same order next run.
    if (report.stoppedOnBudget || report.chunks >= opts.chunkBudget) {
      report.stoppedOnBudget = true;
      break;
    }

    const name = title(action.msg.objectId);
    let msg: IndexMessage = action.msg;
    try {
      await jobs.start(action);
      for (;;) {
        queued.next = null;
        const outcome = await indexRange(d, msg, opts.index ?? DEFAULT_INDEX_OPTIONS);
        if (outcome === "done") {
          report.done.push(name);
          log(`Indexed ${name}`);
          break;
        }
        if (outcome !== "continued" || !queued.next) {
          log(`Left ${name} (${outcome})`);
          break;
        }
        msg = queued.next;
        if (report.chunks >= opts.chunkBudget) {
          await jobs.pause(msg.objectId, msg.file, msg.fromPage);
          report.paused.push(name);
          report.stoppedOnBudget = true;
          log(`Paused ${name} at page ${msg.fromPage}: chunk budget for this run used`);
          break;
        }
      }
    } catch (err) {
      if (err instanceof BudgetError) {
        await safely(`the pause of ${name}`, () => jobs.pause(msg.objectId, msg.file, msg.fromPage));
        report.paused.push(name);
        report.stoppedOnBudget = true;
        log(`Paused ${name} at page ${msg.fromPage}: ${err.message}`);
      } else {
        await safely(`the failure of ${name}`, () => jobs.fail(msg.objectId, msg.file, message(err)));
        report.failed.push({ title: name, error: message(err) });
        log(`Failed ${name} at page ${msg.fromPage}: ${message(err)}`);
      }
    }
  }
  return report;
}

/** A Markdown summary for the Actions run page. Titles and counts only. */
export function summary(r: RunReport, requests: number): string {
  const lines = [
    "## Rules indexing",
    "",
    `- Chunks embedded: ${r.chunks}`,
    `- Cloudflare API requests: ${requests}`,
    `- Documents finished: ${r.done.length}`,
  ];
  if (r.paused.length) lines.push(`- Paused until the next run: ${r.paused.join(", ")}`);
  if (r.stoppedOnBudget) lines.push("- Stopped on this run's budget; the next scheduled run carries on.");
  if (r.failed.length) lines.push("", "### Failed", ...r.failed.map((f) => `- ${f.title}: ${f.error}`));
  if (r.gaveUp.length) lines.push("", "### Gave up (3 attempts)", ...r.gaveUp.map((t) => `- ${t}`));
  return lines.join("\n") + "\n";
}
