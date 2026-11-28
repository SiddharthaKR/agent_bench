// Prints the numbers for the deck's results slide: dev and held-out, raw, harness and cheap-first, or project tasks.
// Usage:
//   node scripts/deck_numbers.mjs [harness run folder] [raw run folder] [cheap run folder]
//   node scripts/deck_numbers.mjs --project [project-tasks run folder]
import fs from "node:fs";
import path from "node:path";
import { root, dataset, splitProblems, timingMetrics, loadResults } from "./verilog_eval_report.mjs";

function newestOptional(folder) {
	const dir = path.join(root, folder);
	const runs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => /^\d{4}-/.test(name)).sort() : [];
	return runs.length ? path.join(dir, runs.at(-1)) : undefined;
}

function results(folder) {
	const out = loadResults(folder);
	if (!out.length) throw new Error(`No results in ${folder}.`);
	return out;
}

function loadTsv(file) {
	const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
	if (lines.length < 2) return [];
	const headers = lines[0].split("\t");
	return lines.slice(1).map((line) => {
		const cols = line.split("\t");
		const row = {};
		headers.forEach((h, i) => { row[h] = cols[i] ?? ""; });
		return row;
	});
}

function summary(rows, names) {
	if (!rows?.length) return undefined;
	const set = new Set(names);
	const mine = rows.filter((row) => set.has(row.task));
	if (!mine.length) return undefined;
	const runs = new Set(mine.map((row) => row.attempt ?? 1)).size;
	const count = (verdict) => mine.filter((row) => row.verdict === verdict).length / runs;
	const times = mine.map((row) => Number(row.seconds)).sort((a, b) => a - b);
	const median = times[Math.floor(times.length / 2)];
	const meanSeconds = times.reduce((sum, value) => sum + value, 0) / times.length;
	const problems = new Set(mine.map((row) => row.task)).size;
	const modelCalls = mine.every((row) => row.modelCalls !== undefined && row.modelCalls !== "" && Number.isFinite(Number(row.modelCalls)))
		? mine.reduce((sum, row) => sum + Number(row.modelCalls), 0) / mine.length
		: undefined;
	return { ...timingMetrics(mine, times), problems, runs, pass: count("PASS"), compile: count("COMPILE_ERROR"), time: count("TIME"), median, meanSeconds, modelCalls, model: mine[0].model ?? "unknown" };
}

const fmt = (value) => Number.isInteger(value) ? String(value) : value.toFixed(1);
const args = process.argv.slice(2);

if (args[0] === "--project") {
	const folder = args[1] ?? newestOptional("runs/project-tasks");
	if (!folder) throw new Error("No project-task runs found in runs/project-tasks.");
	const tsv = path.join(folder, "results.tsv");
	const rows = fs.existsSync(tsv) ? loadTsv(tsv) : results(folder);
	if (!rows.length) throw new Error(`No results in ${folder}.`);
	console.log(`Project folder: ${folder}`);
	console.log(`Model: ${rows[0].model ?? "unknown"}\n`);
	console.log("Project row                      | Passed            | Model calls/problem | Mean s | Median s | P95 s | Runs");
	console.log("---------------------------------|-------------------|---------------------|--------|----------|-------|-----");
	const modes = [...new Set(rows.map((row) => row.mode || row.setup || "harness"))];
	for (const mode of modes) {
		const mine = rows.filter((row) => (row.mode || row.setup || "harness") === mode);
		const s = summary(mine, mine.map((row) => row.task));
		const label = `Project, ${mode}`;
		if (!s) { console.log(`${label.padEnd(33)}| not run`); continue; }
		const passed = `${fmt(s.pass)} of ${s.problems} (${Math.round(100 * s.pass / s.problems)}%)`;
		const calls = s.modelCalls !== undefined ? s.modelCalls.toFixed(1) : "n/a";
		console.log(`${label.padEnd(33)}| ${passed.padEnd(18)}| ${calls.padEnd(20)}| ${s.meanSeconds.toFixed(1).padEnd(7)}| ${s.median.toFixed(1).padEnd(9)}| ${s.p95.toFixed(1).padEnd(6)}| ${s.runs}`);
	}
	process.exit(0);
}

// Any mode may be missing (for example only cheap-first was run); "-" on the command line means "not run".
const pick = (arg, folder) => (arg === "-" ? undefined : arg ?? newestOptional(folder));
const harnessFolder = pick(args[0], "runs/verilog-eval");
const rawFolder = pick(args[1], "runs/verilog-eval-raw");
const cheapFolder = pick(args[2], "runs/verilog-eval-cheap");
if (!harnessFolder && !rawFolder && !cheapFolder) throw new Error("No VerilogEval runs found (raw, harness or cheap).");
const harness = harnessFolder ? results(harnessFolder) : undefined;
const raw = rawFolder ? results(rawFolder) : undefined;
const cheap = cheapFolder ? results(cheapFolder) : undefined;
const allRows = [...(harness ?? []), ...(raw ?? []), ...(cheap ?? [])];
const datasetNames = fs.existsSync(dataset)
	? fs.readdirSync(dataset).filter((name) => name.endsWith("_prompt.txt")).map((name) => name.slice(0, -11))
	: [];
// Each result records its own level; use that when every row has one, so extra tasks still count.
const split = !allRows.every((row) => row.level) && datasetNames.length
	? splitProblems(allRows.map((row) => row.task).concat(datasetNames))
	: {
		dev: [...new Set(allRows.filter((row) => row.level === "dev").map((row) => row.task))],
		heldout: [...new Set(allRows.filter((row) => row.level !== "dev").map((row) => row.task))],
	};

console.log(`Harness folder: ${harnessFolder ?? "not run"}`);
console.log(`Raw folder:     ${rawFolder ?? "not run"}`);
console.log(`Cheap folder:   ${cheapFolder ?? "not run"}`);
console.log(`Model: ${allRows[0]?.model ?? "unknown"}\n`);
const showCalls = allRows.every((row) => Number.isFinite(row.toolCalls));
console.log("Slide 8 row                      | Passed            | Compile errors | Time-outs | Median s | P95 s | Runs | Mean model calls | Mean s" + (showCalls ? " | Mean tool calls/problem" : ""));
console.log("---------------------------------|-------------------|----------------|-----------|----------|-------|------|------------------|-------" + (showCalls ? "|------------------------" : ""));
for (const [label, names, rows] of [
	["VerilogEval held-out, raw", split.heldout, raw],
	["VerilogEval held-out, harness", split.heldout, harness],
	["VerilogEval held-out, cheap", split.heldout, cheap],
	["VerilogEval dev, raw", split.dev, raw],
	["VerilogEval dev, harness", split.dev, harness],
	["VerilogEval dev, cheap", split.dev, cheap],
	["All problems run, raw", [...split.dev, ...split.heldout], raw],
	["All problems run, harness", [...split.dev, ...split.heldout], harness],
	["All problems run, cheap", [...split.dev, ...split.heldout], cheap],
]) {
	const s = summary(rows, names);
	if (!s) { console.log(`${label.padEnd(33)}| not run`); continue; }
	const passed = `${fmt(s.pass)} of ${s.problems} (${Math.round(100 * s.pass / s.problems)}%)`;
	const modelCalls = s.modelCalls !== undefined ? s.modelCalls.toFixed(1) : "n/a";
	console.log(`${label.padEnd(33)}| ${passed.padEnd(18)}| ${fmt(s.compile).padEnd(15)}| ${fmt(s.time).padEnd(10)}| ${s.median.toFixed(1).padEnd(9)}| ${s.p95.toFixed(1).padEnd(6)}| ${String(s.runs).padEnd(5)}| ${modelCalls.padEnd(17)}| ${s.meanSeconds.toFixed(1)}` + (showCalls ? ` | ${s.meanCalls.toFixed(1)}` : ""));
}
if (!showCalls) console.log("Mean tool calls omitted because some results lack counts.");
console.log("\nWith more than one run, Passed, Compile errors and Time-outs are averages per run.");
