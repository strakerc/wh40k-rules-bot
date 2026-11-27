import { postMessage, type PostOptions } from "./discord";

export interface PendingRun {
  id: number;
  messages: string[];
  sent: number;
}

export interface NotifyDeps {
  pendingRuns(): Promise<PendingRun[]>;
  /** Atomically claims message `index` of a run; false if someone else has it. */
  claim(runId: number, index: number): Promise<boolean>;
  /** Undoes a claim after a failed post. */
  release(runId: number, index: number): Promise<void>;
  markNotified(runId: number): Promise<void>;
}

/**
 * Delivers every run's Discord messages that have not gone out yet, oldest first.
 * Each message is claimed before it is posted, so two overlapping runs (cron and
 * a manual /sync) never post the same message, and progress survives a failure.
 */
export async function deliverPending(webhookUrl: string, deps: NotifyDeps, opts: PostOptions = {}): Promise<number> {
  let delivered = 0;
  for (const run of await deps.pendingRuns()) {
    let i = run.sent;
    for (; i < run.messages.length; i++) {
      if (!(await deps.claim(run.id, i))) break; // another invocation is delivering this run
      try {
        await postMessage(webhookUrl, run.messages[i]!, opts);
      } catch (err) {
        await deps.release(run.id, i);
        throw err;
      }
      delivered++;
    }
    if (i >= run.messages.length) await deps.markNotified(run.id);
  }
  return delivered;
}
