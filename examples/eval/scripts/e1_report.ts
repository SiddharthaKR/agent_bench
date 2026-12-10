// E1 report. Usage:
//   npx tsx examples/eval/scripts/e1_report.ts --out runs/e1-<stamp> [--arms rewrite,minimal] [--report <dir>]
//   npx tsx examples/eval/scripts/e1_report.ts --r6 runs/r6-20261210 --arms off --report runs/e1-historical   (read-only historical control)
// Writes report.md, tables.md and trials.json into the report directory (default: the output directory).
import { parseArgs } from "node:util";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildReport, discoverE1, discoverR6, loadTrial, writeReport } from "../src/edit-policy-report.ts";

const { values } = parseArgs({ options: { out: { type: "string" }, r6: { type: "string" }, arms: { type: "string", default: "rewrite,minimal" }, report: { type: "string" }, repeats: { type: "string", default: "3" } } });
const evalRoot = path.resolve(import.meta.dirname, "..");
const arms = values.arms!.split(",").map(s => s.trim()).filter(Boolean);
const root = values.out ?? values.r6;
if (!root) throw Error("Pass --out <e1 output dir> or --r6 <r6 run dir>.");
const manifestPath = path.join(root, "manifest.json");
const manifest = values.out && !values.r6 && existsSync(manifestPath)
	? JSON.parse(readFileSync(manifestPath, "utf8")) as { arms?: { name: string; project?: string }[]; project?: string; schedule?: string[]; endedAt?: string }
	: undefined;
const projects: Record<string, string> = Object.create(null);
for (const arm of manifest?.arms ?? []) {
	if ((arm.project ?? manifest?.project) === "rtl-devcheck") projects[arm.name] = "rtl-devcheck";
}
const developmentComparison = Object.keys(projects).length > 0;
const locs = values.r6 ? discoverR6(path.resolve(root), arms, Number(values.repeats)) : discoverE1(path.resolve(root), arms, projects);
if (developmentComparison && (!manifest?.endedAt || locs.length !== manifest.schedule?.length)) {
	throw Error("The development-check comparison is incomplete or --arms does not include every scheduled arm.");
}
const trials = locs.sort((a, b) => a.arm.localeCompare(b.arm) || a.repeat - b.repeat || a.task.localeCompare(b.task)).map(l => {
	const project = projects[l.arm] ?? "rtl-debug";
	return loadTrial(l, { fixtureRoot: path.join(evalRoot, "fixtures", project), tasksRoot: path.join(evalRoot, "tasks", project) });
});
const title = values.r6 ? "E1 historical control (read-only)" : developmentComparison ? "E2.3 public check comparison" : "E1 edit policy comparison";
const report = buildReport(trials, arms, { title, ...(arms.length > 1 ? { control: arms[0]!, candidate: arms[1]! } : {}) });
const dest = path.resolve(values.report ?? root);
writeReport(dest, report);
console.log(report.tables);
console.log("Wrote report.md, tables.md, trials.json to " + dest);
