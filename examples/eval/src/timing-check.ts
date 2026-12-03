import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { decide, runVivadoFlow, type LoopPolicy, type Range } from "../../../src/fpga/vivado-loop.ts";
import type { CheckResult, ProjectTask } from "./project-tasks.ts";

export interface TimingSpec {
	top: string;
	part: string;
	clock: string;
	clockNs: number;
	/** Declared output latency in cycles; the testbench prints `LATENCY <n>`. */
	latency: { min: number; max: number };
	/** `check`: the private constraints file; `workspace`: a task file the agent may repair. */
	xdc: { file: string; from: "check" | "workspace" };
	budget?: Partial<Record<"lut" | "ff" | "bram" | "uram" | "dsp", Range>>;
	vivadoSeconds?: number;
}

export function validateTimingSpec(value: unknown, safePath: (v: unknown) => boolean): value is TimingSpec {
	const t = value as Partial<TimingSpec>;
	const ints = (v: unknown) => Number.isInteger(v) && Number(v) >= 0;
	return !!t && typeof t === "object" && /^\w+$/.test(String(t.top)) && /^[\w-]+$/.test(String(t.part)) && /^\w+$/.test(String(t.clock)) &&
		typeof t.clockNs === "number" && t.clockNs > 0 && !!t.latency && ints(t.latency.min) && ints(t.latency.max) && t.latency.min <= t.latency.max &&
		!!t.xdc && safePath(t.xdc.file) && (t.xdc.from === "check" || t.xdc.from === "workspace") &&
		(t.vivadoSeconds === undefined || (Number.isInteger(t.vivadoSeconds) && t.vivadoSeconds > 0));
}

// Constraints that silence timing instead of meeting it.
const WAIVERS = /^\s*(?:set_false_path|set_clock_groups|set_disable_timing|set_case_analysis|set_multicycle_path|set_max_delay|set_clock_uncertainty)\b/m;

/** Functional regression (Icarus) first, then Vivado synthesis + implementation; PASS needs both and WNS >= 0. */
export async function checkTimingTask(task: ProjectTask, workspace: string, checks: string, build: string): Promise<CheckResult> {
	const spec = task.timing!;
	const hdl = task.files.filter((f) => /\.s?v$/.test(f));
	const simulation = path.resolve(build, "simulation.out");
	const compile = spawnSync("iverilog", ["-g2012", "-s", "tb", "-o", simulation, ...hdl, path.resolve(checks, task.check.file)], { cwd: workspace, encoding: "utf8", timeout: 60000, windowsHide: true });
	const compileText = [compile.stdout, compile.stderr, compile.error?.message].filter(Boolean).join("\n").trim();
	if (compile.status !== 0) return { ok: false, text: "COMPILE_ERROR\n" + compileText };
	const sim = spawnSync("vvp", [simulation], { cwd: workspace, encoding: "utf8", timeout: 120000, windowsHide: true });
	const simText = [sim.stdout, sim.stderr, sim.error?.message].filter(Boolean).join("\n").trim();
	const latency = /^LATENCY (\d+)/m.exec(simText)?.[1];
	if (sim.status !== 0 || !/^PASS\b/m.test(simText) || /^FAIL\b/m.test(simText)) return { ok: false, text: "FAIL functional regression\n" + simText };

	const xdc = path.resolve(spec.xdc.from === "check" ? checks : workspace, spec.xdc.file);
	if (spec.xdc.from === "workspace") {
		const waiver = WAIVERS.exec(await readFile(xdc, "utf8").catch(() => ""));
		if (waiver) return { ok: false, text: `FAIL constraint waiver: ${waiver[0].trim()} hides timing instead of meeting it\n${simText}` };
	}
	const flow = await runVivadoFlow({
		dir: path.join(build, "vivado"), part: spec.part, top: spec.top, files: hdl.map((f) => path.resolve(workspace, f)), xdc,
		timeoutMs: 1000 * (spec.vivadoSeconds ?? 900),
	});
	const policy: LoopPolicy = { targetClockNs: spec.clockNs, latency: spec.latency, allowLatencyChange: false, ...(spec.budget ? { budget: spec.budget } : {}) };
	const decision = decide(undefined, { regression: "pass", latency: latency === undefined ? undefined : Number(latency), flow }, policy);
	const t = flow.timing, r = flow.resources ?? {};
	const summary = `FLOW ${flow.state} WNS=${t?.wns ?? "n/a"} TNS=${t?.tns ?? "n/a"} WHS=${t?.whs ?? "n/a"} LUT=${r.lut ?? "n/a"} FF=${r.ff ?? "n/a"} BRAM=${r.bram ?? "n/a"} DSP=${r.dsp ?? "n/a"} LATENCY=${latency ?? "n/a"} clock=${spec.clock}@${spec.clockNs}ns`;
	return decision.verdict === "PASS"
		? { ok: true, text: `PASS timing\n${summary}` }
		: { ok: false, text: `FAIL timing: ${decision.reasons.join("; ")}\n${summary}${flow.logPath ? `\nlog: ${flow.logPath}` : ""}` };
}
