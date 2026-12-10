// Checker output contract and vacuity guards for generated public testbenches (autonomous phase A3).
// Plain ESM with no imports from the harness: the same file runs inside a run workspace (copied as
// scaffold/checker_contract.mjs) and in the evaluator's checker validation, so one rule set decides both.
//
// A testbench prints:
//   CHECK <REQUIREMENT-ID> PASS evals=<n> [free text]   one line per requirement and case; n evaluations, none failed
//   CHECK <REQUIREMENT-ID> FAIL evals=<n> [free text]   at least one of the n evaluations failed; say which and when
//   TB_DONE checks=<total evals> fails=<total failed evals> cycles=<clock cycles simulated>   exactly once, last
// Everything else is free text. Any SKIP line, any PASS without a requirement ID, a missing or early end marker,
// a requirement with fewer evaluations than the contract demands, or a count that does not add up fails the bench.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const END_MARKER = "TB_DONE";

/** Remove // and block comments and string-free noise so commented-out checks never count. Strings are kept. */
export function stripComments(source) {
	let out = "";
	for (let i = 0; i < source.length; i++) {
		const c = source[i], d = source[i + 1];
		if (c === '"') { let j = i + 1; while (j < source.length && source[j] !== '"') j += source[j] === "\\" ? 2 : 1; out += source.slice(i, j + 1); i = j; }
		else if (c === "/" && d === "/") { while (i < source.length && source[i] !== "\n") i++; out += "\n"; }
		else if (c === "/" && d === "*") { const j = source.indexOf("*/", i + 2); const end = j < 0 ? source.length : j + 2; out += source.slice(i, end).replace(/[^\n]/g, " "); i = end - 1; }
		else out += c;
	}
	return out;
}

/** Source rules. Returns problem strings; an empty list means the source passes the static guards. */
export function staticGuards(source, contract) {
	const src = stripComments(source);
	const problems = [];
	const done = src.search(/\$display\s*\(\s*"[^"]*\bTB_DONE\b/);
	if (done < 0) problems.push("No TB_DONE end marker is printed: the bench cannot show it reached its end.");
	const finishes = [...src.matchAll(/\$finish\b/g)].map(m => m.index);
	if (finishes.length === 0) problems.push("The bench never calls $finish.");
	else if (finishes.length > 1) problems.push(`The bench calls $finish ${finishes.length} times; one $finish after the TB_DONE line is allowed, so no path can end the run before the checks complete.`);
	if (done >= 0 && finishes.some(i => i < done)) problems.push("A $finish appears before the TB_DONE line: premature finish.");
	if (!/"CHECK\b[^"]*\bFAIL\b/.test(src)) problems.push('The bench has no failure path: it never prints a "CHECK <id> FAIL" line.');
	if (!/"CHECK\b[^"]*\bPASS\b/.test(src)) problems.push('The bench never prints a "CHECK <id> PASS" line.');
	if (!/(===|!==|==|!=)/.test(src)) problems.push("The bench compares nothing: no equality or inequality operator appears.");
	for (const id of contract.requirements) if (!new RegExp(`"[^"]*${id.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")}[^"]*"`).test(src)) problems.push(`Requirement ${id} is never referenced in a printed CHECK line, so nothing can report on it.`);
	if (/\$(test|value)\$plusargs/.test(src)) problems.push("Plusargs can switch cases off; a public bench takes no run-time options.");
	if (/\$system\b|\$fopen\b|\$readmem[bh]\b|\$dump\w*/.test(src)) problems.push("File and shell access is not allowed in a public bench.");
	if (/`include\b/.test(src)) problems.push("`include is not allowed in a public bench: it can pull in files from outside the frozen set.");
	if (/\bif\s*\(\s*(?:0|1'b0|1'h0)\s*\)/.test(src)) problems.push("A constant-false if() disables the code it guards; skipped cases cannot pass.");
	if (/\bSKIP(?:PED)?\b/.test(src)) problems.push("The bench contains SKIP text: skipped cases cannot pass.");
	return problems;
}

/**
 * Judge the text printed by one run. `contract`: { requirements: string[], minChecks, minCycles, minPerRequirement }.
 * Returns { ok, problems, perRequirement: { id: { pass, fail, evals } }, checks, fails, cycles, failLines }.
 */
export function evaluateOutput(output, contract, run = {}) {
	const problems = [];
	const lines = output.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
	const known = new Set(contract.requirements);
	const perRequirement = Object.fromEntries(contract.requirements.map(id => [id, { pass: 0, fail: 0, evals: 0 }]));
	const failLines = [];
	let doneAt = -1, doneCount = 0, done;
	let sum = 0, printedFails = 0;
	lines.forEach((line, i) => {
		const end = /^TB_DONE\s+checks=(\d+)\s+fails=(\d+)\s+cycles=(\d+)\s*$/.exec(line);
		if (/^TB_DONE\b/.test(line)) {
			doneCount++;
			if (end) { doneAt = i; done = { checks: Number(end[1]), fails: Number(end[2]), cycles: Number(end[3]) }; }
			else problems.push(`Malformed end marker "${line.slice(0, 80)}". Expected TB_DONE checks=<n> fails=<n> cycles=<n>.`);
			return;
		}
		const m = /^CHECK\s+(\S+)\s+(PASS|FAIL)\b(.*)$/.exec(line);
		if (m) {
			const [, id, verdict, rest] = m;
			const ev = /\bevals=(\d+)/.exec(rest);
			if (!ev) { problems.push(`CHECK line for ${id} has no evals=<n>: "${line.slice(0, 80)}".`); return; }
			if (!known.has(id)) { problems.push(`CHECK line names unknown requirement ${id}.`); return; }
			const n = Number(ev[1]);
			const entry = perRequirement[id];
			entry.evals += n; sum += n;
			if (verdict === "PASS") entry.pass += n; else { entry.fail++; printedFails++; failLines.push(line); }
			if (doneAt >= 0 && i > doneAt) problems.push(`CHECK line after TB_DONE: "${line.slice(0, 80)}".`);
			return;
		}
		if (/\bSKIP(?:PED)?\b/i.test(line)) problems.push(`Skipped case reported: "${line.slice(0, 80)}". Skipped cases cannot pass.`);
		else if (/\bPASS(?:ED)?\b/.test(line) && !/^CHECK\b/.test(line)) problems.push(`PASS output without a requirement ID: "${line.slice(0, 80)}". Only CHECK <id> PASS lines count.`);
	});
	if (run.timedOut) problems.push(`Timed out after ${run.timeoutSec ?? "?"} s before the bench finished: premature end or hang.`);
	if (doneCount === 0) problems.push("No TB_DONE end marker: the bench ended before its checks completed (premature $finish, fatal error or timeout).");
	if (doneCount > 1) problems.push(`TB_DONE printed ${doneCount} times; it must close the run exactly once.`);
	if (doneAt >= 0 && doneAt !== lines.length - 1) {
		const later = lines.slice(doneAt + 1).filter(l => !/^(\S+:\d+: )?\$finish\b/.test(l));
		if (later.length) problems.push(`Output continues after TB_DONE ("${later[0].slice(0, 60)}"): the bench did not stop at its end marker.`);
	}
	if (done) {
		if (done.checks !== sum) problems.push(`TB_DONE reports ${done.checks} checks but the CHECK lines add up to ${sum} evaluations.`);
		if (done.fails < printedFails) problems.push(`TB_DONE reports ${done.fails} failures but ${printedFails} CHECK lines say FAIL.`);
		if (done.fails > 0) problems.push(`TB_DONE reports ${done.fails} failed evaluations.`);
		if (done.checks < (contract.minChecks ?? 1)) problems.push(`Only ${done.checks} checks ran; at least ${contract.minChecks} are required.`);
		if (done.cycles < (contract.minCycles ?? 1)) problems.push(`Only ${done.cycles} clock cycles were simulated; at least ${contract.minCycles} are required.`);
	}
	for (const [id, e] of Object.entries(perRequirement)) {
		if (e.fail > 0) problems.push(`Requirement ${id} FAILED (${failLines.find(l => l.includes(` ${id} `))?.slice(0, 160) ?? "see CHECK line"}).`);
		else if (e.evals === 0) problems.push(`Requirement ${id} has zero evaluations: missing check.`);
		else if (e.evals < (contract.minPerRequirement ?? 1)) problems.push(`Requirement ${id} was evaluated only ${e.evals} times; at least ${contract.minPerRequirement} are required.`);
	}
	if (run.exitCode !== undefined && run.exitCode !== 0 && !run.timedOut) problems.push(`The simulator exited with code ${run.exitCode}.`);
	return { ok: problems.length === 0, problems, perRequirement, checks: done?.checks ?? 0, fails: done?.fails ?? 0, cycles: done?.cycles ?? 0, failLines };
}

/** System tasks and directives that print, end the run, touch files or read run-time options. A design has no use for them. */
const DESIGN_FORBIDDEN = /\$(display|write|monitor|strobe|finish|stop|fatal|error|warning|info|system|fopen|fclose|fdisplay|fwrite|fstrobe|fmonitor|fscanf|fgets|fgetc|fflush|fread|fseek|ftell|readmem|dump|test\$plusargs|value\$plusargs)/;

/**
 * Design rule. Solver-authored sources must not print or end the run: the verdict lines come only from the frozen bench,
 * so a design cannot forge CHECK/TB_DONE output. The text is macro- and include-expanded first (iverilog -E), so a
 * \`define or \`include cannot hide the call. Returns problem strings; empty means the sources are clean.
 */
export function designGuards(sources, cwd, tools = resolveIcarus()) {
	const problems = [];
	for (const file of sources) {
		const expanded = spawnSync(tools.iverilog, ["-E", "-g2012", "-o", "-", file], { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
		let text = expanded.status === 0 && expanded.stdout ? expanded.stdout : undefined;
		// If preprocessing fails the compile fails too; scan the raw text so the reason is still the forged output.
		if (text === undefined) { try { text = readFileSync(join(cwd, file), "utf8"); } catch { continue; } }
		const code = stripComments(text).replace(/"(?:[^"\\\n]|\\.)*"/g, `""`);
		const hit = DESIGN_FORBIDDEN.exec(code);
		if (hit) problems.push(`Design source ${file} uses ${hit[0]}: a design may not print, finish the run or touch files; only the frozen bench reports results.`);
	}
	return problems;
}

/** Icarus and vvp, by the same convention the factory drivers use: FACTORY_IVERILOG / FACTORY_VVP, else C:/iverilog/bin, else PATH. */
export function resolveIcarus(env = process.env) {
	const pick = (variable, exe) => env[variable] ?? (existsSync(`C:/iverilog/bin/${exe}.exe`) ? `C:/iverilog/bin/${exe}.exe` : exe);
	return { iverilog: pick("FACTORY_IVERILOG", "iverilog"), vvp: pick("FACTORY_VVP", "vvp") };
}

/** Compile bench plus sources and run it. The simulation image goes to a private temp folder, never into the workspace. */
export function runBench({ bench, top, sources, cwd, timeoutSec = 60, tools = resolveIcarus() }) {
	const forged = designGuards(sources, cwd, tools);
	if (forged.length) return { compiled: false, output: forged.map(p => `ERROR: ${p}`).join("\n"), exitCode: 1, timedOut: false };
	const tmp = mkdtempSync(join(tmpdir(), "bench-"));
	try {
		const image = join(tmp, "image.vvp");
		const compile = spawnSync(tools.iverilog, ["-g2012", "-s", top, "-o", image, ...sources, bench], { cwd, encoding: "utf8", timeout: timeoutSec * 1000, windowsHide: true });
		const compileOut = `${compile.stdout ?? ""}${compile.stderr ?? ""}`;
		if (compile.error || compile.status !== 0) return { compiled: false, output: compileOut || String(compile.error ?? ""), exitCode: compile.status ?? 1, timedOut: compile.error?.code === "ETIMEDOUT" };
		const sim = spawnSync(tools.vvp, [image], { cwd, encoding: "utf8", timeout: timeoutSec * 1000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
		const timedOut = sim.error?.code === "ETIMEDOUT";
		return { compiled: true, output: `${sim.stdout ?? ""}${sim.stderr ?? ""}`, exitCode: sim.status ?? 1, timedOut, timeoutSec };
	} finally { rmSync(tmp, { recursive: true, force: true }); }
}
