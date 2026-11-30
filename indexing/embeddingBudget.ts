// A daily cap on embeddings shared by every indexing job (the rules PDF workflow here and the
// Wahapedia workflow in the data repository). Workers AI's free allowance resets at 00:00 UTC,
// so each run reserves a batch's chunks in D1 before embedding it, and stops once the day is full.
// The reservation is one atomic statement, so runs that overlap can't both squeeze past the cap.

import { BudgetError, type Cloudflare } from "./cloudflare";

/** Comfortably under the free allowance (about 3,400 chunks a day). */
export const DEFAULT_DAILY_CHUNK_CAP = 3000;

/** The day's cap is spent. A BudgetError, so the run pauses the document and the next run resumes it. */
export class DailyCapError extends BudgetError {
  /** `used` is null when the count couldn't be read back. */
  constructor(readonly used: number | null, readonly cap: number) {
    super(`Daily embedding cap reached: ${used ?? "?"} of ${cap} used today`);
  }
}

export interface EmbeddingLedger {
  /** Adds `chunks` to `day`'s count unless that would pass `cap`. True when granted. */
  reserve(day: string, chunks: number, cap: number, at: string): Promise<boolean>;
  /** Chunks reserved on `day` so far. */
  used(day: string): Promise<number>;
}

/** The UTC day, YYYY-MM-DD: the day Workers AI's allowance is counted in. */
export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** DAILY_CHUNK_CAP from the environment, or the default. */
export function dailyCapFrom(raw: string | undefined): number {
  const cap = Number(raw?.trim() || DEFAULT_DAILY_CHUNK_CAP);
  if (!Number.isSafeInteger(cap) || cap <= 0) throw new Error("DAILY_CHUNK_CAP must be a positive whole number");
  return cap;
}

// Kept in step with migrations/0004_embedding_budget.sql, so a run works before the migration is applied.
export const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS embedding_budget (
  day        TEXT PRIMARY KEY,
  chunks     INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
)`;

// The SELECT's WHERE refuses a first batch that alone is over the cap; the upsert's WHERE
// refuses one that would take an existing day over it. Either way no row comes back.
export const RESERVE = `INSERT INTO embedding_budget (day, chunks, updated_at)
  SELECT ?1, ?2, ?4 WHERE ?2 <= ?3
  ON CONFLICT (day) DO UPDATE SET chunks = embedding_budget.chunks + ?2, updated_at = ?4
  WHERE embedding_budget.chunks + ?2 <= ?3
  RETURNING chunks`;

/** The ledger in D1. The table is created (if missing) on first use, once per run. */
export function restLedger(cf: Pick<Cloudflare, "query">): EmbeddingLedger {
  let ready: Promise<unknown> | null = null;
  const ensure = () => (ready ??= cf.query(CREATE_TABLE).catch((err: unknown) => {
    ready = null; // try again on the next reservation
    throw err;
  }));
  return {
    async reserve(day, chunks, cap, at) {
      await ensure();
      return (await cf.query(RESERVE, [day, chunks, cap, at])).length > 0;
    },
    async used(day) {
      await ensure();
      const [r] = await cf.query<{ chunks: number }>("SELECT chunks FROM embedding_budget WHERE day = ?1", [day]);
      return r?.chunks ?? 0;
    },
  };
}

export interface DailyCap {
  ledger: EmbeddingLedger;
  cap: number;
  now?: () => Date;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Reserves `chunks` for today, or throws a BudgetError (so the run pauses the document without
 * counting an attempt): DailyCapError when the day's cap would be passed, a plain BudgetError when
 * the ledger can't be reached. Without a reservation nothing is embedded.
 */
export async function reserveOrStop(c: DailyCap, chunks: number): Promise<void> {
  if (chunks <= 0) return;
  // No day could ever fit it; say so rather than pause the same document forever in silence.
  if (chunks > c.cap) throw new BudgetError(`One range has ${chunks} chunks, more than the whole daily embedding cap of ${c.cap}; raise DAILY_CHUNK_CAP`);
  const at = (c.now ?? (() => new Date()))();
  const day = utcDay(at);
  let granted: boolean;
  try {
    granted = await c.ledger.reserve(day, chunks, c.cap, at.toISOString());
  } catch (err) {
    throw new BudgetError(`Could not reserve against the daily embedding cap: ${errText(err)}`);
  }
  if (granted) return;
  throw new DailyCapError(await c.ledger.used(day).catch(() => null), c.cap);
}

/** Today's count when the cap is already spent, else null. */
export async function capReached(c: DailyCap): Promise<{ used: number; cap: number } | null> {
  const used = await c.ledger.used(utcDay((c.now ?? (() => new Date()))()));
  return used >= c.cap ? { used, cap: c.cap } : null;
}
