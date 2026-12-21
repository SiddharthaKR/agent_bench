import type { SimOutcome } from "../shared/api.ts";
import type { ToolSpec } from "../types.ts";
import { compileFiles, expandCommand, interfaceHints, lintFiles, OUT_PATH, outputLines } from "./compile.ts";
import { isFailureLine } from "../fpga/tool-output.ts";
import { simHints } from "./sim_hints.ts";
import { libraryHints, observeCheck } from "../error-library/index.ts";

const TIMEOUT_MS = 120_000;
const PASS_RE = /\b(PASS|PASSED)\b/i;
/** A closing tally such as "ALL TESTS PASSED" or "Summary: 3 tests passed" reports checks already counted; it is not another one. */
const SUMMARY_RE = /\b(?:summary|all tests?|tests? passed|total)\b|\b\d+\s+(?:tests?|checks?)\s+passed\b/i;

function tail(lines: string[], n: number): string[] {
	const out = lines.slice(-n);
	if (lines.length > n) out.push(`(${lines.length - n} more lines not shown)`);
	return out;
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
		const { program, args: simArgs } = expandCommand(template, [], OUT_PATH);
		const startedAt = Date.now();
		const r = await ctx.exec(program, simArgs, { cwd: ctx.workspace, timeoutMs: TIMEOUT_MS, signal: ctx.signal });
		if (r.notFound) return failed(`The simulator "${program}" is not installed on this machine.`, "unavailable");
		if (r.timedOut) return failed("Simulation timed out after 120 s.", "timeout");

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
			const hints = [...await interfaceHints(built.files, ctx), ...await lintFiles(built.files, ctx.workspace), ...simHints(failures)].slice(0, 3);
			const errorLines = failures.length > 0 ? failures : lines;
			observeCheck(ctx.errorLibrary, { check: "sim", key, ok: false, lines: errorLines });
			return { ok: false, text: [head, ...body, ...hints, ...libraryHints({ check: "sim", text: errorLines }, ctx.errorLibrary)].join("\n"), simOutcome: { status: "failed", checks: passes.length, startedAt } };
		}
		if (passes.length === 0) {
			return { ok: false, text: ["Simulation finished with no PASS or FAIL lines.", ...tail(lines, 5), "No effective checks ran, so nothing was verified. Add check(...) calls to the testbench or print PASS and FAIL lines."].join("\n"), simOutcome: { status: "incomplete", checks: 0 } };
		}
		observeCheck(ctx.errorLibrary, { check: "sim", key, ok: true, lines: [] });
		return {
			ok: true,
			simOutcome: { status: "passed", checks: passes.length },
			text: [`Simulation passed: ${passes.length} pass lines, 0 failures.`, ...tail(lines, 5)].join("\n"),
		};
	},
};
