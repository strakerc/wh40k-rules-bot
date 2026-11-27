import { postMessage, type PostOptions } from "./discord";

export interface PendingRun {
  id: number;
  messages: string[];
  sent: number;
}

export interface NotifyDeps {
  pendingRuns(): Promise<PendingRun[]>;
  markSent(runId: number, sent: number, done: boolean): Promise<void>;
}

/**
 * Delivers every run's Discord messages that have not gone out yet, oldest first.
 * Progress is saved after each message, so a failure part-way through resumes
 * on the next run without repeating what was already posted.
 */
export async function deliverPending(webhookUrl: string, deps: NotifyDeps, opts: PostOptions = {}): Promise<number> {
  let delivered = 0;
  for (const run of await deps.pendingRuns()) {
    for (let i = run.sent; i < run.messages.length; i++) {
      await postMessage(webhookUrl, run.messages[i]!, opts);
      delivered++;
      await deps.markSent(run.id, i + 1, i + 1 === run.messages.length);
    }
    if (run.sent >= run.messages.length) await deps.markSent(run.id, run.sent, true);
  }
  return delivered;
}
