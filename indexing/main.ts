// Entry point for the "Index rules PDFs" workflow (.github/workflows/index.yml).

import { appendFileSync } from "node:fs";
import { Cloudflare } from "./cloudflare";
import { pdfLoader, r2Archive, restDeps, restJobStore } from "./deps";
import { runIndexing, summary } from "./run";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

const budget = Number(process.env.CHUNK_BUDGET || "850");
if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error("CHUNK_BUDGET must be a positive whole number");
const force = process.env.FORCE?.trim() || undefined;
if (force && force !== "all" && !/^entry::[0-9a-f-]+::[a-z]+$/i.test(force)) throw new Error("FORCE must be \"all\" or a document id");

const cf = new Cloudflare({
  apiToken: required("CLOUDFLARE_API_TOKEN"),
  accountId: required("CLOUDFLARE_ACCOUNT_ID"),
  databaseId: required("D1_DATABASE_ID"),
  vectorizeIndex: required("VECTORIZE_INDEX"),
  bucket: required("R2_BUCKET"),
});

// One line per message: a newline in a title or error can't start a workflow command.
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");
const warnings: string[] = [];
const warn = (line: string) => {
  warnings.push(oneLine(line));
  console.log(`::warning::${oneLine(line)}`);
};
const report = await runIndexing(restDeps(cf, pdfLoader({ archive: r2Archive(cf, warn), warn })), restJobStore(cf), {
  chunkBudget: budget,
  force,
  log: (line) => console.log(oneLine(line)),
});

const md = summary(report, cf.requests) + (warnings.length ? `\n### Warnings\n${warnings.map((w) => `- ${w}`).join("\n")}\n` : "");
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
else console.log(md);
// A failed document is retried next run; only fail the workflow when nothing worked at all.
if (report.failed.length && !report.done.length && !report.paused.length) process.exitCode = 1;
