// E1 report. Usage:
//   npx tsx examples/eval/scripts/e1_report.ts --out runs/e1-<stamp> [--arms rewrite,minimal] [--report <dir>]
//   npx tsx examples/eval/scripts/e1_report.ts --r6 runs/r6-20261210 --arms off --report runs/e1-historical   (read-only historical control)
// Writes report.md, tables.md and trials.json into the report directory (default: the output directory).
import { parseArgs } from "node:util";
import path from "node:path";
import { buildReport, discoverE1, discoverR6, loadTrial, writeReport } from "../src/edit-policy-report.ts";

const { values } = parseArgs({ options: { out: { type: "string" }, r6: { type: "string" }, arms: { type: "string", default: "rewrite,minimal" }, report: { type: "string" }, repeats: { type: "string", default: "3" } } });
const evalRoot = path.resolve(import.meta.dirname, "..");
const sources = { fixtureRoot: path.join(evalRoot, "fixtures", "rtl-debug"), tasksRoot: path.join(evalRoot, "tasks", "rtl-debug") };
const arms = values.arms!.split(",").map(s => s.trim()).filter(Boolean);
const root = values.out ?? values.r6;
if (!root) throw Error("Pass --out <e1 output dir> or --r6 <r6 run dir>.");
const locs = values.r6 ? discoverR6(path.resolve(root), arms, Number(values.repeats)) : discoverE1(path.resolve(root), arms);
const trials = locs.sort((a, b) => a.arm.localeCompare(b.arm) || a.repeat - b.repeat || a.task.localeCompare(b.task)).map(l => loadTrial(l, sources));
const report = buildReport(trials, arms, { title: values.r6 ? "E1 historical control (read-only)" : "E1 edit policy comparison", ...(arms.length > 1 ? { control: arms[0]!, candidate: arms[1]! } : {}) });
const dest = path.resolve(values.report ?? root);
writeReport(dest, report);
console.log(report.tables);
console.log("Wrote report.md, tables.md, trials.json to " + dest);
