/// <reference types="node" />
// Entry point for the "Eval changelog" workflow (.github/workflows/eval-changes.yml): runs the "what changed?" evals
// (workers/bot/evals/changes.ts) against the live D1 changelog, after each indexing run and on demand.
//
// This repo and its Actions logs are public: the output names cases and the eval's own expectations only, never rules
// text. Read-only: it only SELECTs.

import { appendFileSync } from "node:fs";
import { Cloudflare } from "../../../indexing/cloudflare";
import { runChangeEvals } from "../evals/changes";
import { d1ChangeStore } from "../src/changes";
import { Glossary } from "../src/glossary";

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

/** Just enough of D1's binding over the REST API for d1ChangeStore's reads. */
function restD1(): D1Database {
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    async all<T>() {
      if (!/^\s*SELECT\b/i.test(sql)) throw new Error("The changelog eval only reads");
      return { results: await cf.query<T>(sql, params), success: true, meta: {} };
    },
    async first<T>() {
      const { results } = await this.all<T>();
      return results[0] ?? null;
    },
  });
  return { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");
const results = await runChangeEvals(d1ChangeStore(restD1()), Glossary.builtin, new Date());
const failed = results.filter((r) => r.fails.length);
const lines = results.map((r) => (r.skipped ? `- ⏭️ ${r.name} (skipped: ${r.skipped})` : r.fails.length ? `- ❌ ${r.name}: ${r.fails.join("; ")}` : `- ✅ ${r.name}`));
const md = `## Changelog evals\n\n${results.length - failed.length} of ${results.length} passed\n\n${lines.join("\n")}\n`;
console.log(md);
for (const r of failed) console.log(`::error::${oneLine(`${r.name}: ${r.fails.join("; ")}`)}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
if (failed.length) process.exitCode = 1;
