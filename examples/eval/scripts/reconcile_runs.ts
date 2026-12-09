// Offline reconcile. Reads old run folders (never writes there) and writes reconciled results to a NEW folder.
// Usage: npx tsx examples/eval/scripts/reconcile_runs.ts <run-folder> <new-output-folder> [--control arm --candidate arm] [--skip dir,dir]
import { existsSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pairedFromReconciled, reconcileRuns, reconciliationTable, summarizeReconciled } from "../src/reconcile.ts";

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const skip = flag("--skip");
const control = flag("--control"), candidate = flag("--candidate");
const [input, output] = args.map(a => path.resolve(a));
if (!input || !output) throw Error("Usage: reconcile_runs.ts <run-folder> <new-output-folder> [--control arm --candidate arm]");
const inside = path.relative(input, output);
if (!inside.startsWith("..") && !path.isAbsolute(inside)) throw Error("The output folder must be outside the evidence folder; old artifacts stay immutable.");
if (existsSync(output) && readdirSync(output).length) throw Error("The output folder already exists and is not empty.");
const trials = reconcileRuns(input, skip ? skip.split(",") : []);
if (!trials.length) throw Error("No trial folders (result.json or run-record.json) found.");
const summary = summarizeReconciled(trials);
const paired = control && candidate ? pairedFromReconciled(trials, control, candidate) : undefined;
await mkdir(output, { recursive: true });
await writeFile(path.join(output, "reconciled.json"), JSON.stringify({ source: input, trials, summary, ...(paired ? { paired } : {}) }, null, "\t") + "\n");
const table = reconciliationTable(summary);
await writeFile(path.join(output, "reconciled.md"), `# Reconciled from ${input}\n\n${table}\nStatus unknown means required evidence is missing; it is never counted as solved.\n`);
console.log(table);
console.log(`Wrote ${output}`);
