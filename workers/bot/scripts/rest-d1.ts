/// <reference types="node" />
// The live D1 database for the evals, read-only, over the REST API (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and
// D1_DATABASE_ID in the environment).

import { Cloudflare } from "../../../indexing/cloudflare";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

const cf = new Cloudflare({
  apiToken: required("CLOUDFLARE_API_TOKEN"),
  accountId: required("CLOUDFLARE_ACCOUNT_ID"),
  databaseId: required("D1_DATABASE_ID"),
  vectorizeIndex: "",
  bucket: "",
});

/** Just enough of D1's binding over the REST API for the evals' reads. */
export function restD1(): D1Database {
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    async all<T>() {
      if (!/^\s*SELECT\b/i.test(sql)) throw new Error("The evals only read");
      return { results: await cf.query<T>(sql, params), success: true, meta: {} };
    },
    async first<T>() {
      const { results } = await this.all<T>();
      return results[0] ?? null;
    },
  });
  return { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
}
