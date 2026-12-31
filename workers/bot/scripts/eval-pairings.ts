/// <reference types="node" />
// Part of the "Eval changelog" workflow: whether the battle's steps can be read in order (battleSteps.ts), and whether every mission pairing can be read from the live index and the sources agree, so a new
// mission deck or a changed page that breaks the lookup shows up as a failed run rather than as "not known" in an
// answer. Read-only. The logs are public: the output names dispositions and where each pairing comes from only.

import { appendFileSync } from "node:fs";
import { checkBattleSteps } from "../src/battleSteps";
import { checkPairings, DISPOSITION_NAMES, readPairings } from "../src/pairings";
import { battleStepRows, missionRows } from "../src/store";
import { restD1 } from "./rest-d1";

const db = restD1();
const rows = await missionRows(db);
const pairings = readPairings(rows);
const fails = [...checkPairings(rows), ...checkBattleSteps(await battleStepRows(db))];
const official = [...pairings.values()].filter((p) => p.official).length;
const lines = [...pairings.values()].map((p) => `- ${DISPOSITION_NAMES[p.side]} vs ${DISPOSITION_NAMES[p.vs]}: ${p.official ? "Event Companion" : "Rapid Ingress"}`);
const md = `## Mission pairings\n\n${pairings.size} found, ${official} from the Event Companion\n\n${lines.sort().join("\n")}\n`;
console.log(md);
for (const f of fails) console.log(`::error::${f}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}${fails.map((f) => `\n- ❌ ${f}`).join("")}\n`);
if (fails.length) process.exitCode = 1;
