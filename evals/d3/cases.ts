// D3c experiment corpus loader and the shared Icarus mechanics for the sealed judge and the public bench.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { withIcarusOnPath } from "../../desktop/icarus-path.mjs";

export interface CaseInfo {
	id: string;
	family: string;
	split: "overlap" | "unseen";
	top: string;
	editable: string[];
	report: { en: string; ja: string };
	publicBench: string;
	publicTop: string;
	defects: string[];
}

const casesRoot = path.join(import.meta.dirname, "cases");

export function caseDir(id: string): string {
	return path.join(casesRoot, id);
}

export function listCases(): CaseInfo[] {
	return readdirSync(casesRoot, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(path.join(casesRoot, entry.name, "case.json")))
		.map((entry) => JSON.parse(readFileSync(path.join(casesRoot, entry.name, "case.json"), "utf8")) as CaseInfo)
		.sort((a, b) => a.id.localeCompare(b.id));
}

/** "abnormal": the simulation ended without a clean exit (nonzero code, signal or truncated output). "infra": a tool could not be started or the compiler timed out. */
export type SimKind = "ok" | "compile-error" | "timeout" | "abnormal" | "infra";
export interface SimResult { kind: SimKind; output: string; ms: number; code?: number | null; signal?: string | null; truncated?: boolean }

const OUTPUT_LIMIT = 200_000;

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; signal: string | null; out: string; spawnError?: string; timedOut: boolean; truncated: boolean }> {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, { cwd, env: withIcarusOnPath(), windowsHide: true });
		let out = "";
		let timedOut = false;
		let truncated = false;
		const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
		const take = (chunk: string) => { if (truncated) return; out += chunk; if (out.length > OUTPUT_LIMIT) { truncated = true; out = out.slice(0, OUTPUT_LIMIT); child.kill(); } };
		// Decode as a stream so a multibyte (Japanese) character split across chunks stays intact.
		child.stdout.setEncoding("utf8").on("data", take);
		child.stderr.setEncoding("utf8").on("data", take);
		child.on("error", (error: NodeJS.ErrnoException) => { clearTimeout(timer); resolve({ code: null, signal: null, out, spawnError: `${cmd} ${error.code === "ENOENT" ? "not found" : `failed to start: ${error.message}`}`, timedOut: false, truncated }); });
		child.on("close", (code, signal) => { clearTimeout(timer); resolve({ code, signal, out, timedOut, truncated }); });
	});
}

/** Compile `files` (absolute) with Icarus in `cwd` and run the result; the caller picks a scratch `cwd` outside any candidate workspace. */
export async function simulate(files: string[], top: string, cwd: string, timeoutMs = 60_000): Promise<SimResult> {
	const start = Date.now();
	const done = (kind: SimKind, output: string, extra: Partial<SimResult> = {}): SimResult => ({ kind, output, ms: Date.now() - start, ...extra });
	const compiled = await run("iverilog", ["-g2012", "-s", top, "-o", "sim.vvp", ...files], cwd, timeoutMs);
	if (compiled.spawnError) return done("infra", compiled.spawnError);
	if (compiled.timedOut) return done("infra", `iverilog timed out after ${timeoutMs} ms`);
	if (compiled.truncated) return done("infra", "iverilog output was truncated");
	if (compiled.signal) return done("infra", `iverilog was killed by signal ${compiled.signal}`);
	if (compiled.code !== 0) return done("compile-error", compiled.out);
	const ran = await run("vvp", ["sim.vvp"], cwd, timeoutMs);
	if (ran.spawnError) return done("infra", ran.spawnError);
	if (ran.timedOut) return done("timeout", ran.out);
	const exit = { code: ran.code, signal: ran.signal, truncated: ran.truncated };
	if (ran.truncated || ran.code !== 0) return done("abnormal", ran.out, exit);
	return done("ok", ran.out, exit);
}

/** The one shared bench verdict: requires a clean exit and an explicit PASS; the bench's own failure line wins as the detail. */
export function benchVerdict(sim: SimResult): { pass: boolean; infra?: boolean; firstFailure?: string } {
	if (sim.kind === "infra") return { pass: false, infra: true, firstFailure: "simulator unavailable" };
	if (sim.kind === "compile-error") return { pass: false, firstFailure: firstCompileError(sim.output) };
	if (sim.kind === "timeout") return { pass: false, firstFailure: "timeout" };
	const parsed = parseVerdict(sim.output);
	if (!parsed.pass || sim.kind === "ok") return parsed;
	if (sim.truncated) return { pass: false, firstFailure: "simulation output truncated" };
	if (sim.code === null || sim.code === undefined) return { pass: false, firstFailure: `simulation killed by signal ${sim.signal ?? "unknown"}` };
	return { pass: false, firstFailure: `simulation exited with code ${sim.code}` };
}

/** First meaningful compile error line (a file:line: error message), else the first line. */
export function firstCompileError(output: string): string {
	const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	return lines.find((line) => /error/i.test(line)) ?? lines[0] ?? "compile error";
}

/** Parse a bench verdict: any FAIL or INCONCLUSIVE line, or an Icarus FATAL:/ERROR: report ($fatal, $error), fails; otherwise a PASS line is required. */
export function parseVerdict(output: string): { pass: boolean; firstFailure?: string } {
	const lines = output.split(/\r?\n/).map((line) => line.trim());
	const bad = lines.find((line) => /^(FAIL|INCONCLUSIVE)\b|^(FATAL|ERROR):/.test(line));
	if (bad) return { pass: false, firstFailure: bad };
	if (lines.some((line) => /^PASS\b/.test(line))) return { pass: true };
	return { pass: false, firstFailure: "no PASS or FAIL verdict printed" };
}
