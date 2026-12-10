// E1 paired driver: run two edit-policy arms on the same tasks, one single-task project_tasks.ts invocation per trial.
//
//   node examples/eval/scripts/e1_paired.mjs --config <config.local.json> --server local12 --model gemma4-e4b-ctx32768:latest --out runs/e1-<stamp>
//   add --dry-run to print the schedule only, --smoke --tasks d2-fsm-lock,d2-reset-load,d2-edge-tick for the smoke run (one repeat, "-smoke" output dir).
//
// Layout: <out>/<arm>-r<repeat>/<task>/ (project_tasks --output), DONE marker per finished trial, manifest.json at <out>.
// Order: for each repeat and task, the arm that runs first alternates by (task index + repeat) parity. Every trial starts clean.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DEFAULT_ARMS = ["rewrite=examples/eval/workflows/factory-rtl-repair-e1-rewrite.json", "minimal=examples/eval/workflows/factory-rtl-repair-e1-minimal.json"];

export function discoverTasks(root = repoRoot) {
	const dir = path.join(root, "examples", "eval", "tasks", "rtl-debug");
	return readdirSync(dir).filter(n => n.startsWith("d2-")).sort();
}

export function parseArms(specs) {
	return specs.map(spec => {
		const at = spec.indexOf("=");
		if (at < 1) throw Error(`Arm must be name=workflow-file, got: ${spec}`);
		const name = spec.slice(0, at);
		if (!/^[\w.-]+$/.test(name) || /-r\d+$/.test(name)) throw Error(`Invalid arm name: ${name}`);
		return { name, workflow: spec.slice(at + 1) };
	});
}

/** One entry per trial in run order. The arm that goes first alternates by (task index + repeat) parity. */
export function buildSchedule(tasks, arms, repeats) {
	if (arms.length !== 2) throw Error("The paired driver needs exactly two arms.");
	const schedule = [];
	for (let repeat = 1; repeat <= repeats; repeat++) tasks.forEach((task, i) => {
		const order = (i + repeat) % 2 === 0 ? [arms[0], arms[1]] : [arms[1], arms[0]];
		order.forEach((arm, position) => schedule.push({ arm: arm.name, repeat, task, position: position + 1, dir: `${arm.name}-r${repeat}/${task}` }));
	});
	return schedule;
}

const sha = data => createHash("sha256").update(data).digest("hex");
const git = (...args) => spawnSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28 }).stdout ?? "";

export function sourceState() {
	const status = git("status", "--porcelain").split("\n").filter(Boolean);
	const hash = createHash("sha256");
	hash.update(git("diff", "HEAD", "--", "src", "agents", "examples", "package.json"));
	for (const rel of git("ls-files", "-o", "--exclude-standard", "--", "src", "agents", "examples").split("\n").filter(Boolean).sort()) {
		hash.update(rel); try { hash.update(readFileSync(path.join(repoRoot, rel))); } catch { /* unreadable file is skipped */ }
	}
	return { head: git("rev-parse", "HEAD").trim(), dirtyFiles: status, sourceHash: hash.digest("hex") };
}

async function modelDigest(baseUrl, model) {
	try {
		const url = new URL(baseUrl); url.pathname = "/api/tags";
		const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
		const tags = (await res.json()).models ?? [];
		const hit = tags.find(m => m.name === model || m.model === model);
		return hit ? { name: hit.name, digest: hit.digest, modified: hit.modified_at } : { error: "model not listed by /api/tags" };
	} catch (error) { return { error: String(error?.message ?? error) }; }
}

function trialArgs(opts, entry, arm) {
	const tsx = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
	return [tsx, "examples/eval/scripts/project_tasks.ts", "--mode", "harness", "--workflow", path.resolve(repoRoot, arm.workflow), "--server", opts.server,
		"--task", "rtl-debug/" + entry.task, "--seconds", String(opts.seconds), "--repeats", "1", "--output", path.join(opts.out, entry.dir)];
}

function runOne(opts, entry, arm) {
	const dir = path.join(opts.out, entry.dir);
	rmSync(dir, { recursive: true, force: true }); // a trial without DONE is partial: start clean
	mkdirSync(dir, { recursive: true });
	const env = { ...process.env, AGENT_BENCH_CONFIG_LOCAL: opts.config };
	if (opts.model) env.AGENT_BENCH_MODEL_OVERRIDES = JSON.stringify({ [opts.server]: opts.model });
	const key = Object.keys(env).find(k => k.toLowerCase() === "path") ?? "PATH";
	if (opts.iverilog) env[key] = opts.iverilog + path.delimiter + (env[key] ?? "");
	const args = trialArgs(opts, entry, arm);
	const log = path.join(opts.out, "logs", entry.dir.replace(/[\\/]/g, "_") + ".log");
	mkdirSync(path.dirname(log), { recursive: true });
	writeFileSync(log, "$ node " + args.join(" ") + "\n");
	const started = Date.now();
	return new Promise(resolve => {
		const p = spawn(process.execPath, args, { cwd: repoRoot, env });
		p.stdout.on("data", d => appendFileSync(log, d)); p.stderr.on("data", d => appendFileSync(log, d));
		p.on("close", code => {
			const info = { exit: code, startedAt: new Date(started).toISOString(), endedAt: new Date().toISOString(), wallSeconds: (Date.now() - started) / 1000, ...entry };
			writeFileSync(path.join(dir, "DONE"), JSON.stringify(info));
			resolve(info);
		});
	});
}

export async function main(argv) {
	const { values } = parseArgs({ args: argv, options: {
		config: { type: "string" }, server: { type: "string" }, model: { type: "string" }, out: { type: "string" }, seconds: { type: "string" }, repeats: { type: "string" },
		tasks: { type: "string" }, arm: { type: "string", multiple: true }, smoke: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, iverilog: { type: "string" },
	} });
	const config = values.config ?? process.env.AGENT_BENCH_CONFIG_LOCAL;
	const server = values.server ?? process.env.E1_SERVER;
	const model = values.model ?? process.env.E1_MODEL ?? "";
	let out = values.out ?? process.env.E1_OUT;
	if (!config || !server || !out) throw Error("Pass --config, --server and --out (or AGENT_BENCH_CONFIG_LOCAL, E1_SERVER, E1_OUT).");
	const seconds = Number(values.seconds ?? process.env.E1_SECONDS ?? 75);
	if (!Number.isInteger(seconds) || seconds < 1) throw Error("--seconds must be a positive integer.");
	const allTasks = discoverTasks();
	const tasks = values.tasks ? values.tasks.split(",").map(s => s.trim()).filter(Boolean) : allTasks;
	for (const t of tasks) if (!allTasks.includes(t)) throw Error(`Unknown task: ${t}`);
	if (values.smoke && !values.tasks) throw Error("--smoke needs an explicit --tasks list.");
	const repeats = values.smoke ? 1 : Number(values.repeats ?? process.env.E1_REPEATS ?? 3);
	if (!Number.isInteger(repeats) || repeats < 1) throw Error("--repeats must be a positive integer.");
	if (values.smoke && !/-smoke$/.test(out)) out += "-smoke";
	out = path.resolve(out);
	const arms = parseArms(values.arm?.length ? values.arm : DEFAULT_ARMS);
	const schedule = buildSchedule(tasks, arms, repeats);
	const iverilog = values.iverilog ?? process.env.E1_IVERILOG_DIR ?? (existsSync("C:/iverilog/bin") ? "C:/iverilog/bin" : "");
	const opts = { config: path.resolve(config), server, model, out, seconds, iverilog };

	if (values["dry-run"]) {
		console.log(`# ${schedule.length} trials, out=${out}, seconds=${seconds}, repeats=${repeats}, arms=${arms.map(a => a.name).join("/")}`);
		schedule.forEach((s, i) => console.log(`${String(i + 1).padStart(3)} ${s.dir} (repeat ${s.repeat}, position ${s.position}) ${existsSync(path.join(out, s.dir, "DONE")) ? "DONE" : "todo"}`));
		return schedule;
	}

	mkdirSync(out, { recursive: true });
	const configJson = JSON.parse(readFileSync(opts.config, "utf8"));
	const serverConfig = { ...(configJson.servers?.[server] ?? {}) }; delete serverConfig.apiKey;
	const manifestPath = path.join(out, "manifest.json");
	const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : undefined;
	const manifest = {
		...(previous ?? {}),
		schemaVersion: 1, smoke: values.smoke, out, seconds, repeats, tasks, server, modelOverride: model || null,
		startedAt: previous?.startedAt ?? new Date().toISOString(), resumedAt: previous ? new Date().toISOString() : null,
		source: sourceState(),
		config: { path: opts.config, sha256: sha(readFileSync(opts.config)), server: serverConfig },
		model: await modelDigest(serverConfig.baseUrl ?? "http://localhost:11434/v1", model || serverConfig.model),
		arms: arms.map(a => ({ ...a, sha256: sha(readFileSync(path.resolve(repoRoot, a.workflow))) })),
		schedule: schedule.map(s => s.dir),
		node: process.version,
	};
	writeFileSync(manifestPath, JSON.stringify(manifest, null, "\t") + "\n");
	const byName = Object.fromEntries(arms.map(a => [a.name, a]));
	const done = [];
	for (const [i, entry] of schedule.entries()) {
		if (existsSync(path.join(out, entry.dir, "DONE"))) { console.log(`skip ${entry.dir}`); continue; }
		console.log(`${new Date().toISOString()} start ${i + 1}/${schedule.length} ${entry.dir}`);
		const info = await runOne(opts, entry, byName[entry.arm]);
		done.push(info);
		console.log(`${new Date().toISOString()} done ${entry.dir} exit ${info.exit} ${info.wallSeconds.toFixed(0)}s`);
	}
	writeFileSync(manifestPath, JSON.stringify({ ...manifest, endedAt: new Date().toISOString() }, null, "\t") + "\n");
	return schedule;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
