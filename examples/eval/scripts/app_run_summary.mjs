#!/usr/bin/env node
// Turns one Evals app run folder (runs/verilog-eval-app/<time>-<id>) into a Markdown record:
// settings, pass rates for all, dev and held-out problems, verdict counts, which problems only
// one side passed, and one row per problem.
// Usage: node examples/eval/scripts/app_run_summary.mjs <run folder> [--out file.md]
import fs from "node:fs";
import path from "node:path";
import { problemNames, splitProblems } from "./verilog_eval_report.mjs";

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = outAt >= 0 ? args.splice(outAt, 2)[1] : undefined;
const folder = args[0];
if (!folder || !fs.existsSync(path.join(folder, "summary.json"))) {
	console.error("Give an Evals run folder that holds summary.json, e.g. ~/.config/Agent\\ Bench/runs/verilog-eval-app/<time>-<id>");
	process.exit(2);
}
const summary = JSON.parse(fs.readFileSync(path.join(folder, "summary.json"), "utf8"));
const problems = summary.problems.filter((item) => item.status === "done");
const judges = summary.judges;
let names;
let splitNote = "";
try { names = problemNames(); } catch { names = summary.problems.map((item) => item.problem); splitNote = " (split from this run's problems; the dataset was not found)"; }
const split = splitProblems(names);
const levelOf = (name) => split.dev.includes(name) ? "dev" : "held-out";
const pct = (pass, total) => total ? `${pass}/${total} (${(100 * pass / total).toFixed(1)}%)` : "-";
const passes = (judge, rows) => rows.filter((item) => item.verdicts[judge.id] === "PASS").length;
const stamp = path.basename(path.resolve(folder)).slice(0, 10);

const lines = [];
lines.push(`# VerilogEval in the app: ${summary.workflow}, ${summary.model} (${stamp})`, "");
lines.push(`- Workflow: \`${summary.workflow}\``, `- Server: \`${summary.server}\`, model: \`${summary.model}\``, `- Repeats: ${summary.repeats}; problems finished: ${problems.length} of ${summary.problems.length}`, `- Run folder: \`${path.basename(path.resolve(folder))}\``, "");
const setupFile = path.join(folder, "setup.json");
if (fs.existsSync(setupFile)) {
	const setup = JSON.parse(fs.readFileSync(setupFile, "utf8"));
	const server = setup.server ?? {};
	const named = (list) => list?.length ? list.join(", ") : "none";
	const stepLines = (steps) => steps.flatMap((step, index) => {
		const head = `- Step ${index + 1}, ${step.name} (${step.type})${step.onFail ? `; if it fails, back to ${step.onFail.back}, at most ${step.onFail.maxRounds} rounds` : ""}`;
		if (step.type !== "agent") return [head];
		return [head, `  - Agent: ${step.agent?.name ?? "?"} (\`${step.agent?.id ?? "?"}\`)`, `  - Skills it may load: ${named(step.skills)}; preloaded: ${named(step.preloaded)}`, `  - MCP servers: ${named(step.mcp)}${step.mcpProblems?.length ? ` (not resolved: ${step.mcpProblems.join("; ")})` : ""}`, `  - Tools (${step.tools?.length ?? 0}): ${named(step.tools)}`, `  - Helpers: ${named(step.helpers)}`, ...(step.reference ? [`  - Reference: ${step.reference.kind} from ${step.reference.source}`] : [])];
	});
	lines.push("## Setup", "", `Saved when the run started (${setup.savedAt}). Temperature ${server.temperature ?? "server default"}, context ${server.contextTokens ?? "server default"}, max reply tokens ${server.maxTokens ?? "server default"}, ${setup.secondsPerProblem ?? "workflow's own"} seconds per problem.`, "");
	if (setup.variants) {
		for (const [variant, steps] of Object.entries(setup.variants)) lines.push(`### ${variant}`, "", ...stepLines(steps), "");
	} else lines.push(...stepLines(setup.steps ?? []), "");
}
lines.push(`## Pass rate${splitNote}`, "", `| Judge | All | Dev | Held-out |`, `|---|---|---|---|`);
const dev = problems.filter((item) => levelOf(item.problem) === "dev");
const held = problems.filter((item) => levelOf(item.problem) !== "dev");
for (const judge of judges) lines.push(`| ${judge.name} | ${pct(passes(judge, problems), problems.length)} | ${pct(passes(judge, dev), dev.length)} | ${pct(passes(judge, held), held.length)} |`);
lines.push("", "## Verdicts", "", `| Verdict | ${judges.map((judge) => judge.name).join(" | ")} |`, `|---|${judges.map(() => "---").join("|")}|`);
const verdicts = [...new Set(problems.flatMap((item) => Object.values(item.verdicts)))].sort((a, b) => (a === "PASS" ? -1 : b === "PASS" ? 1 : a.localeCompare(b)));
for (const verdict of verdicts) lines.push(`| ${verdict} | ${judges.map((judge) => problems.filter((item) => item.verdicts[judge.id] === verdict).length).join(" | ")} |`);
if (judges.length === 2) {
	const [a, b] = judges;
	const only = (x, y) => problems.filter((item) => item.verdicts[x.id] === "PASS" && item.verdicts[y.id] !== "PASS");
	const onlyA = only(a, b);
	const onlyB = only(b, a);
	const both = problems.filter((item) => item.verdicts[a.id] === "PASS" && item.verdicts[b.id] === "PASS").length;
	const neither = problems.length - both - onlyA.length - onlyB.length;
	const list = (rows, other) => rows.length ? rows.map((item) => `- ${item.problem} (${levelOf(item.problem)}; ${other.name}: ${item.verdicts[other.id] ?? "-"})`) : ["- none"];
	lines.push("", `## ${a.name} against ${b.name}`, "", `Both passed ${both}, only ${a.name} ${onlyA.length}, only ${b.name} ${onlyB.length}, neither ${neither}. Net: ${onlyA.length - onlyB.length >= 0 ? "+" : ""}${onlyA.length - onlyB.length} for ${a.name}.`, "");
	lines.push(`Only ${a.name} passed:`, ...list(onlyA, b), "", `Only ${b.name} passed:`, ...list(onlyB, a));
}
lines.push("", "## Every problem", "", `| Problem | Split | ${judges.map((judge) => judge.name).join(" | ")} | Seconds |`, `|---|---|${judges.map(() => "---").join("|")}|---|`);
for (const item of summary.problems) lines.push(`| ${item.key} | ${levelOf(item.problem)} | ${judges.map((judge) => item.verdicts[judge.id] ?? "-").join(" | ")} | ${Math.round(item.seconds)} |`);
const text = lines.join("\n") + "\n";
if (out) { fs.writeFileSync(out, text); console.log(`Wrote ${out}`); } else process.stdout.write(text);
