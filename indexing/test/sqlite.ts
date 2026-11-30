// An in-memory SQLite database behind the one Cloudflare method the ledger uses, so tests run
// the real SQL. D1 is SQLite, and both bind ?1, ?2… by position.

import { DatabaseSync } from "node:sqlite";
import type { Cloudflare } from "../cloudflare";

export function sqliteCf(): Pick<Cloudflare, "query"> & { db: DatabaseSync; statements: string[] } {
  const db = new DatabaseSync(":memory:");
  const statements: string[] = [];
  return {
    db,
    statements,
    async query<Row>(sql: string, params: unknown[] = []) {
      statements.push(sql);
      return db.prepare(sql).all(...(params as (string | number | null)[])) as Row[];
    },
  };
}
