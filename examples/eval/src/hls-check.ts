import { readFile } from "node:fs/promises";
import path from "node:path";
import { findVitisBin, runHlsFlow, vitisRunner, type HlsStepRunner } from "../../../src/fpga/hls-flow.ts";

export const HLS_PART = "xcku3p-ffva676-1-e";

interface HlsCheckSpec { top: string; testbenches: string[]; clockNs: number; maxII?: number; maxLatency?: number }

/** Held-out HLS check: csim must PASS against the private testbench, then csynth must meet the target II, latency and clock. */
export async function checkHlsTask(task: { files: string[]; check: { file: string } }, workspace: string, checks: string, build: string, runner?: HlsStepRunner): Promise<{ ok: boolean; text: string }> {
	const spec = JSON.parse(await readFile(path.resolve(checks, task.check.file), "utf8")) as HlsCheckSpec;
	let run = runner;
	if (!run) {
		const bin = findVitisBin();
		if (!bin) return { ok: false, text: "FAIL Vitis HLS (vitis-run) not found; set VITIS_BIN." };
		run = vitisRunner(bin);
	}
	const summary = await runHlsFlow({
		top: spec.top,
		sources: task.files.map((f) => path.resolve(workspace, f)),
		testbenches: spec.testbenches.map((f) => path.resolve(checks, f)),
		clockNs: spec.clockNs,
		part: HLS_PART,
		steps: ["csim", "csynth"],
		targets: { ...(spec.maxII !== undefined ? { maxII: spec.maxII } : {}), ...(spec.maxLatency !== undefined ? { maxLatency: spec.maxLatency } : {}) },
		cwd: path.resolve(build, "hls"),
	}, run);
	const failed = summary.checks.find((c) => c.status !== "pass");
	const synth = summary.checks.find((c) => c.name === "csynth");
	const metrics = `II ${synth?.hls?.ii ?? "n/a"}, latency ${synth?.hls?.latencyCycles ?? "n/a"} cycles` + (synth?.resources ? `, LUT ${synth.resources.lut} FF ${synth.resources.ff} DSP ${synth.resources.dsp} BRAM ${synth.resources.bram}` : "");
	if (!failed) return { ok: true, text: `PASS csim + csynth (${metrics})` };
	return { ok: false, text: [`FAIL ${failed.name} ${failed.status === "not_run" ? "NOT RUN" : ""}: ${failed.firstFailure ?? "no detail"}`, ...(synth?.hls?.diagnostics ?? []), metrics].join("\n") };
}
