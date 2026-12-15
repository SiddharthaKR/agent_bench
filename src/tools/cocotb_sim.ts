import { readFile } from "node:fs/promises";
import type { ToolSpec } from "../types.ts";
import { cocotbStaticGuards, judgeCocotbRun, resolveCocotb, runCocotbBench } from "../autonomous/cocotb-backend.ts";
import { resolveInWorkspace } from "./paths.ts";

/**
 * Opt-in chat tool (A3.1): run a cocotb bench against SystemVerilog RTL under Icarus in an isolated copy-only workspace.
 * It is advertised only by agents that list it (agents/fpga-cocotb); the default FPGA agent never sees it.
 * The result is the shared checker verdict: a bench with no recorded checks is reported as vacuous, never as a pass.
 */
export const cocotbSim: ToolSpec = {
	name: "cocotb_sim",
	summary: "Run a cocotb (Python) testbench against SystemVerilog RTL with Icarus and report the real result. The bench must use `from bench_contract import check, start_clock`: start_clock(dut.clk) once per test, check(\"REQ-ID\", condition, \"detail\") for each evaluation, and read outputs with int(dut.sig.value) after a Timer(1, \"ns\") past the clock edge.",
	args: [
		{ name: "bench", type: "string", required: true, help: "Python bench file (a .py with @cocotb.test() functions)" },
		{ name: "files", type: "string", required: true, help: "RTL files under test, separated by spaces" },
		{ name: "top", type: "string", required: true, help: "top-level module name" },
		{ name: "timeout", type: "number", required: false, help: "seconds, default 60" },
	],
	async run(args, ctx) {
		const setup = resolveCocotb();
		if ("error" in setup) return { ok: false, text: `cocotb is not available on this machine: ${setup.error}` };
		const benchPath = resolveInWorkspace(ctx.workspace, String(args.bench ?? ""));
		if (!benchPath.ok) return { ok: false, text: benchPath.text };
		let source: string;
		try { source = await readFile(benchPath.abs, "utf8"); } catch { return { ok: false, text: `Cannot read bench ${benchPath.rel}.` }; }
		const sources: string[] = [];
		for (const f of String(args.files ?? "").split(/\s+/).filter(Boolean)) {
			const p = resolveInWorkspace(ctx.workspace, f);
			if (!p.ok) return { ok: false, text: p.text };
			sources.push(p.abs);
		}
		if (sources.length === 0) return { ok: false, text: "No RTL files were given." };
		const top = String(args.top ?? "").trim();
		if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(top)) return { ok: false, text: "top must be a module name." };

		const guard = cocotbStaticGuards(source, { requirements: [] }, setup);
		if (guard.length) return { ok: false, text: ["The bench was refused before it ran:", ...guard.slice(0, 6).map((p) => `- ${p}`)].join("\n") };
		const timeoutSec = Math.min(Math.max(Number(args.timeout ?? 60) || 60, 5), 300);
		const run = await runCocotbBench({ benchSource: source, sources, top, timeoutSec, setup });
		if (run.unavailable) return { ok: false, text: `cocotb is not available: ${run.unavailable}` };
		if (!run.compiled) return { ok: false, text: run.diagnostics };
		const verdict = judgeCocotbRun(run, { requirements: [], minChecks: 1, minCycles: 0, minPerRequirement: 1 });
		const evals = Object.entries(verdict.perRequirement).map(([id, e]) => `${id}: ${e.evals - e.fail} of ${e.evals}`).join("; ");
		if (verdict.ok) return { ok: true, text: `cocotb simulation PASSED: ${verdict.checks} checks, ${verdict.cycles} cycles, 0 failures (${evals}).` };
		const head = verdict.vacuous ? "cocotb simulation VACUOUS (not a pass): it recorded no checks." : `cocotb simulation FAILED: ${verdict.fails} of ${verdict.checks} checks failed${run.timedOut ? ", timed out" : ""}.`;
		return { ok: false, text: [head, ...verdict.problems.filter((p) => !p.startsWith("VACUOUS")).slice(0, 5), ...run.diagnostics.split("\n").slice(0, 8)].join("\n") };
	},
};
