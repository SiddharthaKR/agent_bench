import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../../../src/config.ts";
import { discoverRtllmTasks, runRtllmTask } from "../../src/bench/rtllm.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

interface CliOptions {
	server: string;
	mode: "raw" | "harness";
	task?: string;
	repeats: number;
	limit?: number;
	root?: string;
	results?: string;
	output?: string;
	seconds?: number;
	list: boolean;
}

function parseCli(argv: string[]): CliOptions {
	const opts: CliOptions = { server: "", mode: "raw", repeats: 1, list: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		if (arg === "--list") {
			opts.list = true;
			continue;
		}
		const val = argv[i + 1];
		if (!val || val.startsWith("--")) throw new Error(`Option ${arg} needs a value.`);
		switch (arg) {
			case "--server": opts.server = val; break;
			case "--mode":
				if (val !== "raw" && val !== "harness") throw new Error("--mode must be raw or harness.");
				opts.mode = val;
				break;
			case "--task": opts.task = val; break;
			case "--repeats": opts.repeats = Number(val); break;
			case "--limit": opts.limit = Number(val); break;
			case "--root": opts.root = val; break;
			case "--results": opts.results = val; break;
			case "--output": opts.output = val; break;
			case "--seconds": opts.seconds = Number(val); break;
			default: throw new Error(`Unknown option: ${arg}`);
		}
		i++;
	}
	if (!Number.isInteger(opts.repeats) || opts.repeats < 1) throw new Error("--repeats must be a positive integer.");
	if (opts.limit !== undefined && (!Number.isInteger(opts.limit) || opts.limit < 1)) throw new Error("--limit must be a positive integer.");
	return opts;
}

function resolveRtllmRoot(optRoot?: string): string {
	const base = optRoot ?? process.env.RTLLM_ROOT ?? process.env.BENCH_ROOT ?? path.join(REPO_ROOT, "external");
	const resolved = path.resolve(base);
	const nested = path.join(resolved, "rtllm");
	return fs.existsSync(nested) ? nested : resolved;
}

async function main(): Promise<number> {
	const opts = parseCli(process.argv.slice(2));
	const rtllmRoot = resolveRtllmRoot(opts.root);
	const knownBadFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "rtllm-known-bad.json");
	const knownBad: Record<string, string> = fs.existsSync(knownBadFile)
		? JSON.parse(fs.readFileSync(knownBadFile, "utf8"))
		: {};

	let tasks = discoverRtllmTasks(rtllmRoot);
	if (opts.list) {
		for (const t of tasks) {
			const note = knownBad[t.name] ? ` [known-bad: ${knownBad[t.name]}]` : "";
			console.log(`${t.category}/${t.name}${note}`);
		}
		console.log(`Total: ${tasks.length} tasks`);
		return 0;
	}

	if (!opts.server) throw new Error("Give --server <name>.");
	const config = await loadConfig(REPO_ROOT, process.env.AGENT_BENCH_CONFIG_LOCAL);
	const configuredServer = config.servers[opts.server];
	if (!configuredServer) throw new Error(`Unknown server: ${opts.server}`);
	const overrides = JSON.parse(process.env.AGENT_BENCH_MODEL_OVERRIDES ?? "{}") as Record<string, unknown>;
	const override = typeof overrides[opts.server] === "string" ? overrides[opts.server] as string : "";
	const server = override ? { ...configuredServer, model: override } : configuredServer;

	if (opts.task) {
		tasks = tasks.filter((t) => t.name === opts.task || `${t.category}/${t.name}` === opts.task);
	} else {
		tasks = tasks.filter((t) => !knownBad[t.name]);
	}
	if (opts.limit !== undefined) tasks = tasks.slice(0, opts.limit);
	if (tasks.length === 0) throw new Error("No matching RTLLM tasks.");

	const runBase = opts.output ? path.resolve(opts.output) : path.join(REPO_ROOT, "runs", "bench", "rtllm", `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
	const resultsTsv = opts.results ? path.resolve(opts.results) : path.join(REPO_ROOT, "runs", "results.tsv");

	console.log(`RTLLM ${opts.mode} · server ${opts.server} (${server.model}) · ${tasks.length} tasks x ${opts.repeats}`);
	let passed = 0;
	let total = 0;
	for (const task of tasks) {
		for (let r = 1; r <= opts.repeats; r++) {
			const runDir = opts.repeats > 1 ? path.join(runBase, task.name, `run-${r}`) : path.join(runBase, task.name);
			const row = await runRtllmTask({
				task,
				runDir,
				mode: opts.mode,
				serverName: opts.server,
				server,
				commands: config.commands,
				resultsTsv,
				runId: path.basename(runBase),
				repoRoot: REPO_ROOT,
				seconds: opts.seconds,
			});
			total++;
			if (row.pass) passed++;
			console.log(`${task.name}${opts.repeats > 1 ? ` #${r}` : ""}: ${row.verdict} (${row.seconds.toFixed(1)} s, ${row.modelCalls} calls, ${row.tokens} tokens)`);
		}
	}
	console.log(`Passed ${passed} / ${total} (${((100 * passed) / total).toFixed(1)}%)`);
	console.log(runBase);
	return passed === total ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().then(
		(code) => { process.exitCode = code; },
		(err) => { console.error((err as Error).message); process.exitCode = 2; },
	);
}
