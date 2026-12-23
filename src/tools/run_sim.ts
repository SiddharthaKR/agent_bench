import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { SimOutcome } from "../shared/api.ts";
import type { ToolContext, ToolSpec } from "../types.ts";
import { blank } from "./hdl_check.ts";
import { resolveInWorkspace } from "./paths.ts";
import { compileFiles, expandCommand, interfaceHints, lintFiles, OUT_PATH, outputLines } from "./compile.ts";
import { isFailureLine } from "../fpga/tool-output.ts";
import { simHints } from "./sim_hints.ts";
import { isTestbench } from "./interface.ts";
import { looksLikeTestbench } from "./edit_policy.ts";
import { libraryHints, observeCheck } from "../error-library/index.ts";
import { firstMismatch } from "./tb_mismatch.ts";
import { benchCoverage } from "./tb_coverage.ts";
import { widthFacts } from "./sim_widths.ts";

const TIMEOUT_MS = 120_000;
const PASS_RE = /\b(PASS|PASSED)\b/i;
/** A closing tally such as "ALL TESTS PASSED" or "Summary: 3 tests passed" reports checks already counted; it is not another one. */
const SUMMARY_RE = /\b(?:summary|all tests?|tests? passed|total)\b|\b\d+\s+(?:tests?|checks?)\s+passed\b/i;

/** Bounds on the files a timeout record may read besides the sources (Codex CR-15). */
const DEPENDENCY_BYTES = 1_048_576;
const DEPENDENCY_FILES = 64;

/** Per session: the compiled inputs (names and contents) whose simulation timed out. */
const timedOutInputs = new WeakMap<object, Set<string>>();

const HDL_VERILOG = /\.(?:v|sv|vh|svh)$/i;
type Source = { rel: string; text: string; code: string };

async function readSources(ctx: ToolContext, rels: string[]): Promise<Source[]> {
	return Promise.all([...rels].sort().map(async (rel) => {
		const text = await readFile(path.join(ctx.workspace, rel), "utf8").catch(() => "");
		return { rel, text, code: blank(text.replace(/\r\n?/g, "\n")) };
	}));
}

const lineAt = (code: string, index: number) => code.slice(0, index).split("\n").length;

/**
 * Codex CR-12: the forever loop in Verilog sources with no $finish or $stop anywhere, as "file:line". Advisory only (Codex
 * review 8, CR-14): such a bench can still end, for example by disable fork after join_any or by $fatal, so it only
 * explains a timeout. Unknown when a file is not Verilog or includes text this check cannot see.
 */
function endlessReason(sources: Source[]): string | undefined {
	if (!sources.length || sources.some((s) => !HDL_VERILOG.test(s.rel) || /`include\b/.test(s.code))) return undefined;
	if (sources.some((s) => /\$(?:finish|stop)\b/.test(s.code))) return undefined;
	for (const s of sources) {
		const m = /\bforever\b/.exec(s.code);
		if (m) return `${s.rel}:${lineAt(s.code, m.index)}`;
	}
	return undefined;
}

/** Codex CR-12: what can keep a timed-out simulation running, from the sources alone. */
function timeoutDiagnosis(sources: Source[]): string[] {
	const waits: string[] = [];
	for (const s of sources) {
		const lines = s.text.replace(/\r\n?/g, "\n").split("\n");
		for (const m of s.code.matchAll(/\bwait\s*\(/g)) {
			const line = lineAt(s.code, m.index);
			waits.push(`${s.rel}:${line}: ${lines[line - 1]!.trim()}`);
		}
	}
	const out: string[] = [];
	if (waits.length) out.push(`It may be waiting forever at ${waits.slice(0, 3).join("; ")}`);
	else if (sources.length && sources.every((s) => HDL_VERILOG.test(s.rel)) && !sources.some((s) => /\$(?:finish|stop)\b/.test(s.code))) {
		const endless = endlessReason(sources);
		out.push(`No file calls $finish or $stop${endless ? `, and ${endless} runs a clock forever,` : ","} so nothing ends the simulation before the limit.`);
	}
	out.push("A given testbench waits for what the design should produce: find why the design never does. In a testbench of your own, add a time limit such as `initial #1000000 $finish;`.");
	return out;
}

/**
 * Codex review 8 (CR-14): the files a simulation reads besides its sources, `include files (also nested) and literal
 * $readmemh/$readmemb files, read now; undefined when one cannot be found or the run may read files another way.
 * Codex reviews 9-10 (CR-15): each candidate is resolved inside the workspace (links resolved) before anything touches
 * it, and reads are bounded; a candidate outside, a name that matches files in two places, or too much to read also
 * gives undefined, so no repeat is refused on inputs that are not known.
 */
async function dependencies(ctx: ToolContext, sources: Source[]): Promise<Source[] | undefined> {
	const compile = ctx.commands.compile;
	if (compile.some((token) => /^-(?:y|Y|f|c|l)$/.test(token) || /^\+(?:libext|incdir)/.test(token))) return undefined;
	const includeDirs = compile.filter((token) => token.startsWith("-I") && token.length > 2).map((token) => token.slice(2));
	const found = new Map<string, Source>();
	let bytes = 0;
	const visit = async (source: Source, depth: number): Promise<boolean> => {
		if (/\$(?:fopen|fread|fscanf|fgets|fgetc|sscanf)\b/.test(source.code)) return false;
		const text = source.text.replace(/\r\n?/g, "\n");
		const wanted: { name: string; dirs: string[] }[] = [];
		for (const m of source.code.matchAll(/`include\b/g)) {
			const name = /^\s*"([^"\n]+)"/.exec(text.slice(m.index + m[0].length))?.[1];
			if (!name) return false;
			wanted.push({ name, dirs: [path.posix.dirname(source.rel), ".", ...includeDirs] });
		}
		for (const m of source.code.matchAll(/\$readmem[hb]\s*\(/g)) {
			const name = /^\s*"([^"\n]+)"/.exec(text.slice(m.index + m[0].length))?.[1];
			if (!name) return false;
			wanted.push({ name, dirs: ["."] });
		}
		for (const { name, dirs } of wanted) {
			if (path.isAbsolute(name) || /^[a-zA-Z]:/.test(name)) return false;
			const places = new Map<string, string>();
			for (const dir of [...new Set(dirs)]) {
				const target = resolveInWorkspace(ctx.workspace, path.posix.join(dir.replace(/\\/g, "/"), name));
				if (!target.ok) return false;
				const info = await stat(target.abs).catch(() => undefined);
				if (!info) continue;
				if (!info.isFile() || info.size > DEPENDENCY_BYTES) return false;
				places.set(target.abs, target.rel);
			}
			if (places.size !== 1) return false;
			const [abs, rel] = [...places][0]!;
			if ((bytes += (await stat(abs)).size) > DEPENDENCY_BYTES * 4 || found.size >= DEPENDENCY_FILES) return false;
			const got = await readFile(abs, "utf8").catch(() => undefined);
			if (got === undefined) return false;
			const hit: Source = { rel, text: got, code: blank(got.replace(/\r\n?/g, "\n")) };
			if (found.has(hit.rel) || sources.some((s) => s.rel === hit!.rel)) continue;
			found.set(hit.rel, hit);
			if (depth >= 8 || !await visit(hit, depth + 1)) return false;
		}
		return true;
	};
	for (const source of sources) if (!await visit(source, 0)) return undefined;
	return [...found.values()].sort((a, b) => a.rel.localeCompare(b.rel));
}

const inputKey = (sources: Source[], extra: Source[]) => createHash("sha256").update(JSON.stringify([sources, extra].map((list) => list.map((s) => [s.rel, s.text])))).digest("hex");
const joinNames = (names: string[]) => names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

function tail(lines: string[], n: number): string[] {
	const out = lines.slice(-n);
	if (lines.length > n) out.push(`(${lines.length - n} more lines not shown)`);
	return out;
}

/** RV5: facts from the compiled Icarus file about comparisons that cannot hold at the simulated widths (sim_widths.ts). */
async function simulatedWidths(ctx: ToolContext, sources: Source[]): Promise<string[]> {
	const compiled = await readFile(path.join(ctx.workspace, OUT_PATH), "utf8").catch(() => undefined);
	return widthFacts(compiled, sources, ctx.workspace, ctx.ja);
}

export const runSim: ToolSpec = {
	name: "run_sim",
	summary: "Compile the design with its testbench, run the simulation, report pass or fail.",
	args: [
		{ name: "files", type: "string", required: true, help: "design and testbench files, separated by spaces" },
	],
	async run(args, ctx) {
		const key = `sim ${String(args.files ?? "")}`;
		const built = await compileFiles(args.files, ctx);
		if (!built.ok) {
			// Only a compiler that ran and reported errors is a compile error; a missing tool, a timeout or a bad argument says nothing about the design.
			const status: SimOutcome["status"] = built.unavailable ? "unavailable" : /timed out/i.test(built.text) ? "timeout" : built.errorLines ? "compile-error" : "incomplete";
			return { ok: false, text: built.text, simOutcome: { status } };
		}
		ctx.recordInputs?.(built.files);
		const failed = async (text: string, status: SimOutcome["status"]) => ({ ok: false, text: [text, ...await interfaceHints(built.files, ctx)].join("\n"), simOutcome: { status } });

		const template = ctx.commands.simulate;
		if (template.length === 0) return failed("No simulate command is configured.", "incomplete");
		const sources = await readSources(ctx, built.files);
		// Every file the run reads must be known and unchanged before a repeat is refused.
		const extra = await dependencies(ctx, sources);
		const inputs = extra && inputKey(sources, extra);
		let timedOut = timedOutInputs.get(ctx);
		if (inputs && timedOut?.has(inputs)) {
			return { ok: false, text: `Not run: ${joinNames(sources.map((s) => s.rel))} have not changed since their last simulation, which timed out after 120 s, so it would time out again. Change the design or the testbench first (see what the timeout named), then run it.`, simOutcome: { status: "timeout" } };
		}
		const { program, args: simArgs } = expandCommand(template, [], OUT_PATH);
		const startedAt = Date.now();
		const r = await ctx.exec(program, simArgs, { cwd: ctx.workspace, timeoutMs: TIMEOUT_MS, signal: ctx.signal });
		if (r.notFound) return failed(`The simulator "${program}" is not installed on this machine.`, "unavailable");
		if (r.timedOut) {
			if (!timedOut) timedOutInputs.set(ctx, timedOut = new Set());
			if (inputs) timedOut.add(inputs);
			return failed(["Simulation timed out after 120 s.", ...await simulatedWidths(ctx, sources), ...timeoutDiagnosis(sources)].join("\n"), "timeout");
		}

		const lines = outputLines(r.stdout, r.stderr);
		const failures = lines.filter(isFailureLine);
		const passes = lines.filter((l) => !isFailureLine(l) && PASS_RE.test(l) && !SUMMARY_RE.test(l));
		const exitOk = r.code === 0;

		if (failures.length > 0 || !exitOk) {
			const head =
				failures.length > 0
					? `Simulation failed: ${failures.length} failure lines, ${passes.length} pass lines.`
					: `Simulation failed: exit code ${r.code ?? "none"}, ${passes.length} pass lines.`;
			const body =
				failures.length > 0
					? [...failures.slice(0, 10), ...(failures.length > 10 ? [`(${failures.length - 10} more lines not shown)`] : [])]
					: tail(lines, 5);
			const benchWritten = sources.some((s) => ctx.writtenFiles?.has(s.rel) && (isTestbench(s.text) || looksLikeTestbench(s.rel)));
			const hints = [...await interfaceHints(built.files, ctx), ...await lintFiles(built.files, ctx.workspace), ...simHints(failures, { benchWritten })].slice(0, 3);
			const errorLines = failures.length > 0 ? failures : lines;
			observeCheck(ctx.errorLibrary, { check: "sim", key, ok: false, lines: errorLines });
			// TB-R3: which check failed first, with its inputs and the previous sample, from the bench's own section.
			const mismatch = failures.length > 0 ? firstMismatch(sources, lines) : undefined;
			// RV5: comparisons the simulated widths make impossible, as facts, before the other hints.
			const widths = await simulatedWidths(ctx, sources);
			return { ok: false, text: [head, ...body, ...(mismatch ? [mismatch] : []), ...widths, ...hints, ...libraryHints({ check: "sim", text: errorLines }, ctx.errorLibrary)].join("\n"), simOutcome: { status: "failed", checks: passes.length, startedAt } };
		}
		if (passes.length === 0) {
			return { ok: false, text: ["Simulation finished with no PASS or FAIL lines.", ...tail(lines, 5), "No effective checks ran, so nothing was verified. Add check(...) calls to the testbench or print PASS and FAIL lines."].join("\n"), simOutcome: { status: "incomplete", checks: 0 } };
		}
		observeCheck(ctx.errorLibrary, { check: "sim", key, ok: true, lines: [] });
		const coverage = benchCoverage(sources, ctx.ja);
		return {
			ok: true,
			simOutcome: { status: "passed", checks: passes.length },
			text: [`Simulation passed: ${passes.length} pass lines, 0 failures.`, ...tail(lines, 5), ...(coverage ? [coverage] : [])].join("\n"),
		};
	},
};
