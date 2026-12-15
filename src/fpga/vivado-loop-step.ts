import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadProjectConfig } from "../project.ts";
import type { TimingGoals } from "./timing-goals.ts";
import {
	captureBaseline, classifyFailure, decide, evaluateCandidate, formatLoopReport, policyFromGoals, runVivadoFlow,
	type Captured, type LoopDeps, type LoopPolicy,
} from "./vivado-loop.ts";

const STATE_DIR = ".harness/vivado-loop";

async function digest(workspace: string, files: string[]): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const f of files) out[f] = createHash("sha256").update(await readFile(path.join(workspace, f)).catch(() => "")).digest("hex");
	return out;
}

/** Icarus functional regression over the goals' HDL and testbench; the testbench prints PASS and `LATENCY n`. */
function icarusRegression(workspace: string, goals: TimingGoals): LoopDeps["regression"] {
	return async (label) => {
		if (!goals.testbench.length) return { ok: false, text: "timingGoals.testbench is empty: no functional regression to run." };
		const dir = path.join(workspace, STATE_DIR);
		await mkdir(dir, { recursive: true });
		const out = path.join(dir, `${label}.vvp`);
		const compile = spawnSync("iverilog", ["-g2012", "-s", "tb", "-o", out, ...goals.files, ...goals.testbench], { cwd: workspace, encoding: "utf8", timeout: 60000, windowsHide: true });
		if (compile.status !== 0) return { ok: false, text: `COMPILE_ERROR\n${compile.stdout}${compile.stderr}${compile.error?.message ?? ""}` };
		const sim = spawnSync("vvp", [out], { cwd: workspace, encoding: "utf8", timeout: 120000, windowsHide: true });
		const text = `${sim.stdout}${sim.stderr}`;
		const latency = /^LATENCY (\d+)/m.exec(text)?.[1];
		return { ok: sim.status === 0 && /^PASS\b/m.test(text) && !/^FAIL\b/m.test(text), latency: latency === undefined ? undefined : Number(latency), text };
	};
}

function vivadoFlow(workspace: string, goals: TimingGoals, vivado?: string): LoopDeps["flow"] {
	return (label, run) => runVivadoFlow({
		vivado, dir: path.join(workspace, STATE_DIR, run && run.index > 0 ? `${label}-${run.index}` : label), part: goals.part, top: goals.top,
		files: goals.files.map((f) => path.resolve(workspace, f)), ...(goals.xdc ? { xdc: path.resolve(workspace, goals.xdc) } : {}),
		placeDirective: run?.directive, timeoutMs: goals.timeoutSec * 1000,
	});
}

/**
 * Workflow command step `fpga-vivado-loop-check`: reads `timingGoals` from project.json. The first
 * call captures the baseline (regression + implementation); later calls compare the edited design
 * with it and pass only when the regression-gated decision is PASS. Delete .harness/vivado-loop to recapture.
 */
export async function checkVivadoLoop(workspace: string, injected?: { deps?: LoopDeps; vivado?: string }): Promise<{ ok: boolean; text: string }> {
	const loaded = await loadProjectConfig(workspace);
	if (!loaded.exists) return { ok: false, text: "Missing project.json (needed for fpga-vivado-loop-check)." };
	if (loaded.error) return { ok: false, text: loaded.error };
	const goals = loaded.config.timingGoals;
	if (!goals) return { ok: false, text: "project.json has no timingGoals (target clocks, latency, resource ceilings)." };
	const policy: LoopPolicy = { ...policyFromGoals(goals), allowedFiles: goals.files };
	const deps = injected?.deps ?? { flow: vivadoFlow(workspace, goals, injected?.vivado), regression: icarusRegression(workspace, goals) };
	const stateFile = path.join(workspace, STATE_DIR, "baseline.json");
	const hashes = await digest(workspace, goals.files);
	const saved = await readFile(stateFile, "utf8").then((raw) => JSON.parse(raw) as { captured: Captured; hashes: Record<string, string> }).catch(() => undefined);
	if (!saved) {
		const captured = await captureBaseline(deps, policy);
		await mkdir(path.dirname(stateFile), { recursive: true });
		await writeFile(stateFile, JSON.stringify({ captured, hashes }, null, "\t") + "\n");
		const cls = classifyFailure(captured.measurement.flow, policy.targetClockNs);
		const verdict = decide(undefined, captured.measurement, policy);
		const sg = captured.measurement.flow.signoff;
		const passed = verdict.verdict === "PASS" && sg?.status === "signed-off";
		return { ok: passed, text: [`BASELINE captured: ${passed ? "PASS" : "NOT PASS"}`, `Signoff: ${sg?.status ?? "unverified"}${sg ? ` (${[...sg.failed, ...sg.unverified].join("; ")})` : " (no shared signoff evidence)"}`, `failure class: ${cls.failure} - ${cls.reason}`, ...verdict.reasons.map((r) => `- ${r}`)].join("\n") };
	}
	const changedFiles = goals.files.filter((f) => saved.hashes[f] !== hashes[f]);
	if (!changedFiles.length) return { ok: false, text: "NOT PASS: no source change since the baseline; make one bounded change first." };
	const { candidate, decision } = await evaluateCandidate(deps, policy, saved.captured, changedFiles);
	const classification = classifyFailure(saved.captured.measurement.flow, policy.targetClockNs);
	const sg = candidate.flow.signoff;
	const checkedDecision = sg?.status === "signed-off" ? decision : { ...decision, accepted: false, verdict: "NOT PASS" as const };
	return { ok: checkedDecision.verdict === "PASS", text: `${formatLoopReport({ baseline: saved.captured.measurement, classification, candidate, decision: checkedDecision, changedFiles })}\nSignoff: ${sg?.status ?? "unverified"}${sg ? ` (${[...sg.failed, ...sg.unverified].join("; ")})` : " (no shared signoff evidence)"}` };
}
