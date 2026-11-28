import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

export function loadResultsTsv(filePath, suite) {
	if (!fs.existsSync(filePath)) return [];
	const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
	if (lines.length <= 1) return [];
	const header = lines[0].split("\t");
	const idx = Object.fromEntries(header.map((col, i) => [col, i]));
	const rows = [];
	for (const line of lines.slice(1)) {
		const cols = line.split("\t");
		const rowSuite = cols[idx.suite];
		if (suite && rowSuite !== suite) continue;
		rows.push({
			when: cols[idx.when] ?? "",
			run: cols[idx.run] ?? "",
			suite: rowSuite ?? "",
			task: cols[idx.task] ?? "",
			server: cols[idx.server] ?? "",
			model: cols[idx.model] ?? "",
			mode: cols[idx.mode] ?? "",
			verdict: cols[idx.verdict] ?? "",
			pass: cols[idx.pass] === "true",
			seconds: Number(cols[idx.seconds] ?? 0),
			modelCalls: Number(cols[idx.model_calls] ?? 0),
			tokens: Number(cols[idx.tokens] ?? 0),
		});
	}
	return rows;
}

function summarizeGroup(rows) {
	if (!rows.length) return "not run";
	const passed = rows.filter((r) => r.pass).length;
	const pct = ((100 * passed) / rows.length).toFixed(1);
	const times = rows.map((r) => r.seconds).sort((a, b) => a - b);
	const median = times[Math.floor(times.length / 2)] ?? 0;
	return `${passed} / ${rows.length} (${pct}%), med ${median.toFixed(1)} s`;
}

export function formatRtllmReport(rows) {
	if (!rows.length) return "No RTLLM results found.";
	// Group by server, then pick the newest run id for each mode (raw / harness).
	const byServer = new Map();
	for (const row of rows) {
		if (!byServer.has(row.server)) byServer.set(row.server, []);
		byServer.get(row.server).push(row);
	}
	const lines = [
		"Server               | Raw                        | Harness",
		"---------------------|----------------------------|---------------------------",
	];
	for (const [server, serverRows] of [...byServer.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		const latestRun = (mode) => {
			const modeRows = serverRows.filter((r) => r.mode === mode);
			if (!modeRows.length) return [];
			const newest = modeRows.reduce((best, r) => (r.when > best.when ? r : best), modeRows[0]).run;
			return modeRows.filter((r) => r.run === newest);
		};
		const rawSummary = summarizeGroup(latestRun("raw"));
		const harnessSummary = summarizeGroup(latestRun("harness"));
		lines.push(`${server.padEnd(21)}| ${rawSummary.padEnd(27)}| ${harnessSummary}`);
	}
	return lines.join("\n");
}

function main(argv) {
	let suite = "rtllm";
	let resultsPath = path.join(REPO_ROOT, "runs", "results.tsv");
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--suite" && argv[i + 1]) { suite = argv[++i]; }
		else if (argv[i] === "--results" && argv[i + 1]) { resultsPath = path.resolve(argv[++i]); }
		else throw new Error(`Unknown or incomplete option: ${argv[i]}`);
	}
	if (suite !== "rtllm") throw new Error(`Unsupported suite: ${suite}`);
	const rows = loadResultsTsv(resultsPath, suite);
	console.log(formatRtllmReport(rows));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		main(process.argv.slice(2));
	} catch (err) {
		console.error(err.message);
		process.exitCode = 2;
	}
}
