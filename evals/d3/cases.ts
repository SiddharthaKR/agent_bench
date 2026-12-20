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

export type SimKind = "ok" | "compile-error" | "timeout" | "infra";
export interface SimResult { kind: SimKind; output: string; ms: number }

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; out: string; missing: boolean; timedOut: boolean }> {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, { cwd, env: withIcarusOnPath(), windowsHide: true });
		let out = "";
		let timedOut = false;
		const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
		child.stdout.on("data", (chunk) => { out += String(chunk); if (out.length > 200_000) child.kill(); });
		child.stderr.on("data", (chunk) => { out += String(chunk); });
		child.on("error", (error: NodeJS.ErrnoException) => { clearTimeout(timer); resolve({ code: null, out: String(error.message), missing: error.code === "ENOENT", timedOut: false }); });
		child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, missing: false, timedOut }); });
	});
}

/** Compile `files` (absolute) with Icarus in `cwd` and run the result; the caller picks a scratch `cwd` outside any candidate workspace. */
export async function simulate(files: string[], top: string, cwd: string, timeoutMs = 60_000): Promise<SimResult> {
	const start = Date.now();
	const done = (kind: SimKind, output: string): SimResult => ({ kind, output, ms: Date.now() - start });
	const compiled = await run("iverilog", ["-g2012", "-s", top, "-o", "sim.vvp", ...files], cwd, timeoutMs);
	if (compiled.missing) return done("infra", "iverilog not found");
	if (compiled.code !== 0) return done("compile-error", compiled.out);
	const ran = await run("vvp", ["sim.vvp"], cwd, timeoutMs);
	if (ran.missing) return done("infra", "vvp not found");
	if (ran.timedOut) return done("timeout", ran.out);
	return done("ok", ran.out);
}

/** First meaningful compile error line (a file:line: error message), else the first line. */
export function firstCompileError(output: string): string {
	const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	return lines.find((line) => /error/i.test(line)) ?? lines[0] ?? "compile error";
}

/** Parse a bench verdict: any FAIL or INCONCLUSIVE line fails; otherwise a PASS line is required. */
export function parseVerdict(output: string): { pass: boolean; firstFailure?: string } {
	const lines = output.split(/\r?\n/).map((line) => line.trim());
	const bad = lines.find((line) => /^(FAIL|INCONCLUSIVE)\b/.test(line));
	if (bad) return { pass: false, firstFailure: bad };
	if (lines.some((line) => /^PASS\b/.test(line))) return { pass: true };
	return { pass: false, firstFailure: "no PASS or FAIL verdict printed" };
}
