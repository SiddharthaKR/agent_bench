import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { designGuards, evaluateOutput, resolveIcarus, type OutputVerdict } from "./checker-contract.mjs";

/**
 * Opt-in cocotb backend for public checkers (A3.1). SystemVerilog stays the default everywhere.
 *
 * The DUT stays SystemVerilog and Icarus runs the simulation; the model-written bench is Python run by cocotb inside
 * vvp. The verdict contract is the one the SV benches use (CHECK / TB_DONE lines), produced by a harness-owned helper
 * module, so `evaluateOutput` decides both languages and a bench with no effective checks is never a pass.
 *
 * Isolation of model-authored Python, what it is and is not:
 *  - the run happens in a fresh copy-only workspace under the OS temp folder holding the public RTL, the bench and
 *    harness helpers; nothing else from the repo is copied and the workspace is deleted afterwards;
 *  - the process environment is rebuilt from a short allowlist, so API keys and tokens never reach it;
 *  - cwd is the workspace, HOME/TEMP point into it, and a timeout kills the whole process tree;
 *  - a static AST guard refuses imports, file access, reflection and printed verdicts before anything runs;
 *  - an in-process audit hook denies file access outside the workspace and the Python install, process creation,
 *    sockets and native loading.
 * It is NOT an operating-system sandbox: the same user account runs it, and a determined bypass of an in-process
 * hook is possible. The protection is against accidental reach by a model, not against an adversary.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(HERE, "cocotb");
const REPO = resolve(HERE, "..", "..");
export const HELPER_FILES = ["bench_contract.py", "bench_guard.py", "bench_done.py"] as const;
/** Module name the model's bench is always copied to, so it can never shadow a helper or a standard module. */
export const BENCH_MODULE = "public_bench";

export interface CocotbEnvInfo { python: string; cocotb: string; prefix: string; libs: string; libpython: string; path: string[] }
export interface CocotbSetup { pythonExe: string; info: CocotbEnvInfo; iverilog: string; vvp: string; icarusVersion: string }

let cached: { key: string; setup: CocotbSetup | { error: string } } | undefined;

/** Locate the pinned venv (COCOTB_PYTHON overrides) and Icarus. Returns the reason when cocotb cannot run here. */
export function resolveCocotb(env: NodeJS.ProcessEnv = process.env): CocotbSetup | { error: string } {
	const pythonExe = env.COCOTB_PYTHON ?? join(REPO, "evals", "a31", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
	const tools = resolveIcarus(env);
	const key = `${pythonExe}|${tools.iverilog}|${tools.vvp}`;
	if (cached?.key === key) return cached.setup;
	let result: CocotbSetup | { error: string };
	if (!existsSync(pythonExe)) result = { error: `cocotb venv not found at ${pythonExe}. Create it with: uv venv evals/a31/.venv --python 3.12 && uv pip install --python evals/a31/.venv/Scripts/python.exe -r evals/a31/requirements.txt` };
	else {
		const r = spawnSync(pythonExe, ["-I", join(ASSETS, "env_info.py")], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
		if (r.status !== 0) result = { error: `cocotb is not importable in ${pythonExe}: ${(r.stderr || String(r.error ?? "")).trim().split(/\r?\n/).pop()}` };
		else {
			const v = spawnSync(tools.iverilog, ["-V"], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
			if (v.error) result = { error: `Icarus Verilog (${tools.iverilog}) could not be started: ${v.error.message}` };
			else result = { pythonExe, info: JSON.parse(r.stdout) as CocotbEnvInfo, ...tools, icarusVersion: String(v.stdout).split(/\r?\n/)[0] ?? "" };
		}
	}
	cached = { key, setup: result };
	return result;
}

/** The only environment variables the simulator process receives. Everything else, secrets included, is dropped. */
export function scrubbedEnv(setup: CocotbSetup, workspace: string, extra: Record<string, string>): Record<string, string> {
	const windows = process.platform === "win32";
	const sysRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
	const pathParts = [dirname(setup.iverilog), dirname(setup.vvp), setup.info.libs, dirname(setup.info.libpython), ...(windows ? [`${sysRoot}\\System32`, sysRoot] : ["/usr/bin", "/bin"])];
	const scratch = join(workspace, "tmp");
	return {
		PATH: [...new Set(pathParts)].join(delimiter),
		...(windows ? { SYSTEMROOT: sysRoot, SystemRoot: sysRoot, USERPROFILE: workspace, APPDATA: scratch, LOCALAPPDATA: scratch } : { HOME: workspace }),
		TEMP: scratch, TMP: scratch, TMPDIR: scratch,
		PYTHONPATH: [workspace, ...setup.info.path].join(delimiter),
		PYTHONHOME: setup.info.prefix,
		PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1",
		LIBPYTHON_LOC: setup.info.libpython,
		TOPLEVEL_LANG: "verilog",
		COCOTB_ANSI_OUTPUT: "0", COCOTB_REDUCED_LOG_FMT: "1", RANDOM_SEED: "1",
		...extra,
	};
}

interface TreeRun { code: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }

/** Run a program with a hard timeout and kill its whole process tree on expiry. */
export function runTree(program: string, args: string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<TreeRun> {
	return new Promise((resolveRun) => {
		let stdout = "", stderr = "", timedOut = false, done = false;
		const cap = 8 * 1024 * 1024;
		const child = spawn(program, args, { cwd: options.cwd, env: options.env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
		const killTree = () => {
			if (child.pid === undefined) return;
			if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
			else { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } }
		};
		const timer = setTimeout(() => { timedOut = true; killTree(); }, options.timeoutMs);
		child.stdout.on("data", (d: Buffer) => { if (stdout.length < cap) stdout += d.toString("utf8"); });
		child.stderr.on("data", (d: Buffer) => { if (stderr.length < cap) stderr += d.toString("utf8"); });
		const finish = (code: number | null, error?: string) => { if (done) return; done = true; clearTimeout(timer); resolveRun({ code, stdout, stderr, timedOut, ...(error ? { error } : {}) }); };
		child.on("error", (e) => finish(null, e.message));
		child.on("close", (code) => finish(code));
	});
}

/** Python-side static rules. Returns problem strings; an empty list means the source passes. */
export function cocotbStaticGuards(source: string, contract: { requirements: string[] }, setup?: CocotbSetup): string[] {
	const s = setup ?? resolveCocotb();
	if ("error" in s) return [`cocotb unavailable: ${s.error}`];
	const dir = mkdtempSync(join(tmpdir(), "cocotb-static-"));
	try {
		const file = join(dir, "bench.py");
		writeFileSync(file, source);
		const r = spawnSync(s.pythonExe, ["-I", join(ASSETS, "static_guard.py"), file, JSON.stringify({ requirements: contract.requirements })], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
		if (r.status !== 0) return [`The Python static guard failed to run: ${(r.stderr || String(r.error ?? "")).trim().slice(0, 200)}`];
		return JSON.parse(r.stdout) as string[];
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

export interface CocotbTest { name: string; passed: boolean; message?: string }
export interface CocotbRun {
	compiled: boolean;
	/** Verdict lines only (CHECK and TB_DONE), the text `evaluateOutput` judges. */
	output: string;
	/** Short text a repair agent may read: failed checks with their first detail, test errors and a log tail. */
	diagnostics: string;
	exitCode: number;
	timedOut: boolean;
	timeoutSec: number;
	tests: CocotbTest[];
	/** Set when the run could not start (cocotb or Icarus missing). */
	unavailable?: string;
	/** Last lines of the simulator log, for diagnosis. */
	rawTail: string[];
	/** Absolute path of the workspace, only when `keep` was requested. */
	workspace?: string;
}

function parseResults(xml: string): CocotbTest[] {
	const tests: CocotbTest[] = [];
	for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
		const name = /\bname="([^"]*)"/.exec(m[1] ?? "")?.[1] ?? "?";
		if (name === "zz_bench_done") continue;
		const body = m[2] ?? "";
		const bad = /<(failure|error)\b([^>]*)/.exec(body);
		tests.push({ name, passed: !bad, ...(bad ? { message: (/\bmessage="([^"]*)"/.exec(bad[2] ?? "")?.[1] ?? "failed").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#10;/g, " ").slice(0, 300) } : {}) });
	}
	return tests;
}

/** Copy the public files in flat; refuse two files with the same name. */
function stage(workspace: string, sources: string[]): string[] {
	const names: string[] = [];
	for (const src of sources) {
		const name = basename(src);
		if (names.includes(name)) throw new Error(`Two source files are named ${name}; the isolated workspace is flat.`);
		cpSync(src, join(workspace, name));
		names.push(name);
	}
	return names;
}

export interface CocotbRunInput {
	/** Bench text. The bench is copied into the workspace as public_bench.py. */
	benchSource: string;
	/** Absolute paths of the public RTL under test. Only these files enter the workspace. */
	sources: string[];
	top: string;
	timeoutSec?: number;
	/** Keep the workspace folder (tests inspect it); default deletes it. */
	keep?: boolean;
	/** Extra files for the workspace, name to text. Used only by tests. */
	extraFiles?: Record<string, string>;
	/** Top-level module parameters, applied with iverilog -P<top>.<NAME>=<value> and readable in the bench through bench_contract.param(). */
	params?: Record<string, number>;
	setup?: CocotbSetup;
	/** Extra environment for the simulator, merged over the scrubbed one. Tests use this to prove secrets do not leak. */
	envOverride?: Record<string, string>;
}

/** Compile the RTL and run the bench in an isolated workspace. Never throws for a bench problem; reports it in the result. */
export async function runCocotbBench(input: CocotbRunInput): Promise<CocotbRun> {
	const timeoutSec = input.timeoutSec ?? 60;
	const empty = { output: "", diagnostics: "", exitCode: 1, timedOut: false, timeoutSec, tests: [] as CocotbTest[], rawTail: [] as string[] };
	const setup = input.setup ?? resolveCocotb();
	if ("error" in setup) return { ...empty, compiled: false, unavailable: setup.error, diagnostics: setup.error };
	const workspace = mkdtempSync(join(tmpdir(), "a31-cocotb-"));
	try {
		mkdirSync(join(workspace, "tmp"));
		for (const f of HELPER_FILES) cpSync(join(ASSETS, f), join(workspace, f));
		const files = stage(workspace, input.sources);
		writeFileSync(join(workspace, `${BENCH_MODULE}.py`), input.benchSource);
		writeFileSync(join(workspace, "aa_timescale.v"), "`timescale 1ns/1ps\n");
		for (const [name, text] of Object.entries(input.extraFiles ?? {})) writeFileSync(join(workspace, name), text);

		const forged = designGuards(files, workspace, { iverilog: setup.iverilog, vvp: setup.vvp });
		if (forged.length) return { ...empty, compiled: false, diagnostics: forged.join("\n"), output: forged.map((p) => `ERROR: ${p}`).join("\n") };

		const env = scrubbedEnv(setup, workspace, {
			MODULE: `bench_guard,${BENCH_MODULE},bench_done`, TOPLEVEL: input.top,
			COCOTB_RESULTS_FILE: join(workspace, "results.xml"), ...Object.fromEntries(Object.entries(input.params ?? {}).map(([k, v]) => [`BENCH_PARAM_${k}`, String(v)])), ...(input.envOverride ?? {}),
		});
		const compile = await runTree(setup.iverilog, ["-g2012", "-s", input.top, "-D", "COCOTB_SIM=1", ...Object.entries(input.params ?? {}).map(([k, v]) => `-P${input.top}.${k}=${v}`), "-o", "sim.vvp", "aa_timescale.v", ...files], { cwd: workspace, env, timeoutMs: timeoutSec * 1000 });
		if (compile.code !== 0) {
			const text = `${compile.stdout}${compile.stderr}`.trim();
			return { ...empty, compiled: false, timedOut: compile.timedOut, diagnostics: `The RTL does not compile with Icarus: ${text.split(/\r?\n/).filter((l) => /error|syntax|unknown|not found/i.test(l)).slice(0, 4).join(" | ") || text.slice(0, 300)}`, output: text };
		}
		const sim = await runTree(setup.vvp, ["-M", setup.info.libs, "-m", "cocotbvpi_icarus", "sim.vvp"], { cwd: workspace, env, timeoutMs: timeoutSec * 1000 });
		const raw = `${sim.stdout}\n${sim.stderr}`;
		const lines = raw.split(/\r?\n/).map((l) => l.trim());
		const verdict = lines.filter((l) => /^(CHECK|TB_DONE)\b/.test(l));
		const details = lines.filter((l) => /^DETAIL\b/.test(l));
		let tests: CocotbTest[] = [];
		const resultsFile = join(workspace, "results.xml");
		if (existsSync(resultsFile)) tests = parseResults(readFileSync(resultsFile, "utf8"));
		const errors = lines.filter((l) => /^(\w+\.)*\w*(Error|Exception)\b|\bbench_guard\b/.test(l)).slice(0, 6);
		const failedTests = tests.filter((t) => !t.passed);
		// results.xml only says "Test failed"; the AssertionError line in the log carries the count and first messages.
		const assertions = errors.filter((l) => /^AssertionError:/.test(l)).map((l) => l.slice(0, 300).replace(/^AssertionError:\s*/, ""));
		failedTests.forEach((t, i) => { if (assertions[i] && /^Test failed/.test(t.message ?? "")) t.message = assertions[i]; });
		const diagnostics = [
			...verdict.filter((l) => /\bFAIL\b|^TB_DONE/.test(l)), ...details.slice(0, 8),
			...failedTests.map((t) => `cocotb test ${t.name} raised: ${t.message}`), ...errors,
			...(sim.timedOut ? [`Timed out after ${timeoutSec} s: the bench or design hangs.`] : []),
		].join("\n");
		return {
			compiled: true, output: verdict.join("\n"), diagnostics, rawTail: lines.filter(Boolean).slice(-30), exitCode: sim.code ?? 1, timedOut: sim.timedOut, timeoutSec, tests,
			...(input.keep ? { workspace } : {}),
		};
	} finally { if (!input.keep) rmSync(workspace, { recursive: true, force: true }); }
}

export interface CocotbVerdict extends OutputVerdict {
	/** The bench ran to its end but evaluated nothing: no checks, or only passing tests with zero recorded evaluations. */
	vacuous: boolean;
	failedTests: CocotbTest[];
}

/**
 * Judge one cocotb run with the shared contract. `requirements` empty means "any ids": the ids found in the output
 * are accepted (used by the chat tool, which has no declared requirement list).
 */
export function judgeCocotbRun(run: CocotbRun, rules: { requirements: string[]; minChecks: number; minCycles: number; minPerRequirement: number }): CocotbVerdict {
	const ids = rules.requirements.length ? rules.requirements : [...new Set([...run.output.matchAll(/^CHECK\s+(\S+)/gm)].map((m) => m[1]!))];
	const v = evaluateOutput(run.output, { ...rules, requirements: ids }, { exitCode: run.exitCode, timedOut: run.timedOut, timeoutSec: run.timeoutSec }) as OutputVerdict;
	const failedTests = run.tests.filter((t) => !t.passed);
	const problems = [...v.problems];
	for (const t of failedTests) problems.push(`cocotb test ${t.name} raised before it finished: ${t.message}`);
	const vacuous = !run.timedOut && run.compiled && v.checks === 0;
	if (vacuous) problems.unshift("VACUOUS: the bench ran but recorded zero evaluations, so nothing was verified. A run with no effective checks is not a pass.");
	return { ...v, ok: problems.length === 0, problems, vacuous, failedTests };
}
