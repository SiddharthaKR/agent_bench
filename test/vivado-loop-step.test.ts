import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkVivadoLoop } from "../src/fpga/vivado-loop-step.ts";
import { parseProjectConfig } from "../src/project.ts";
import { parseTimingGoals } from "../src/fpga/timing-goals.ts";
import { assessNoise, decide, formatLoopReport, pickRun, policyFromGoals, runRepairStep, type FlowEvidence, type LoopDeps, type RunSpec } from "../src/fpga/vivado-loop.ts";

const goalsJson = {
	top: "blk", part: "xcku3p-ffva676-1-e", files: ["rtl/blk.sv"], xdc: "c.xdc", testbench: ["tb.sv"],
	clocks: [{ name: "clk", periodNs: 2.5 }, { name: "slow", periodNs: 8 }], latency: { min: 2, max: 4 },
	resources: { dsp: { min: 1 }, lut: { max: 500 } }, implRuns: 3,
};
const project = (goals: unknown) => JSON.stringify({ commands: {}, timingGoals: goals });

const ev = (wns: number, over: Partial<FlowEvidence> = {}): FlowEvidence => ({
	state: "complete", stage: "impl", logIssues: [], timing: { wns, tns: Math.min(0, wns), whs: 0.05, ths: 0 }, clocks: { clk: 2.5 },
	signoff: { status: "signed-off", failed: [], unverified: [] },
	checkTiming: { no_clock: 0, unconstrained_internal_endpoints: 0 }, resources: { lut: 100, ff: 50, dsp: 1 }, ...over,
});
const dead = (): FlowEvidence => ({ ...ev(0), state: "timeout", timing: undefined });

describe("timingGoals in project.json", () => {
	it("parses clocks, latency, ceilings and repeat count into the loop policy", () => {
		const parsed = parseProjectConfig(project(goalsJson));
		expect(parsed.ok).toBe(true);
		const goals = parsed.ok ? parsed.config.timingGoals! : undefined!;
		expect(policyFromGoals(goals)).toMatchObject({ targetClockNs: 2.5, latency: { min: 2, max: 4 }, allowLatencyChange: false, implRuns: 3, budget: { dsp: { min: 1 }, lut: { max: 500 } } });
	});

	it("rejects unsafe or incomplete goals with a precise message", () => {
		for (const [change, message] of [
			[{ files: ["../x.sv"] }, "files"], [{ clocks: [] }, "clock"], [{ latency: { min: 5, max: 2 } }, "latency"],
			[{ implRuns: 9 }, "implRuns"], [{ resources: { lut6: { max: 1 } } }, "resource"], [{ top: "a b" }, "top"],
		] as const) {
			const r = parseTimingGoals({ ...goalsJson, ...change });
			expect(r.ok).toBe(false);
			expect(r.ok ? "" : r.error).toContain(message);
		}
		expect(parseProjectConfig(project({ ...goalsJson, part: "" })).ok).toBe(false);
		expect(parseProjectConfig(JSON.stringify({ commands: {} })).ok).toBe(true);
	});
});

describe("noise handling", () => {
	it("calls consistent repeats stable", () => {
		expect(assessNoise([ev(-0.4), ev(-0.45), ev(-0.38)], [ev(0.2), ev(0.15), ev(0.3)])).toMatchObject({ noisy: false, runs: 3 });
	});

	it("flags a WNS sign change across runs, and an improvement whose direction differs", () => {
		expect(assessNoise([ev(-0.4), ev(-0.4)], [ev(0.05), ev(-0.03)]).reasons.join()).toContain("candidate WNS changes sign");
		const flip = assessNoise([ev(-0.4), ev(-0.1)], [ev(-0.2), ev(-0.3)]);
		expect(flip.noisy).toBe(true);
		expect(flip.reasons.join()).toContain("improvement direction differs");
		expect(assessNoise([ev(-0.4), ev(-0.4)], [ev(0.2), dead()]).reasons.join()).toContain("produced no timing");
		expect(assessNoise([ev(-0.4)], [ev(0.2)]).noisy).toBe(false);
	});

	it("represents repeats conservatively: best baseline, worst candidate, any dead run wins", () => {
		const runs = [ev(-0.4), ev(-0.1), ev(-0.3)];
		expect(pickRun(runs, "best").timing!.wns).toBe(-0.1);
		expect(pickRun(runs, "worst").timing!.wns).toBe(-0.4);
		expect(pickRun([ev(0.1), dead()], "best").state).toBe("timeout");
	});

	it("repeats implementation with different placer directives and reports the noise", async () => {
		const seen: string[] = [];
		const table: Record<string, number[]> = { baseline: [-0.4, -0.3, -0.35], candidate: [0.2, -0.05, 0.1] };
		const deps: LoopDeps = {
			regression: async () => ({ ok: true, latency: 2, text: "" }),
			flow: async (label: string, run?: RunSpec) => { seen.push(`${label}:${run!.directive}`); return ev(table[label]![run!.index]!); },
		};
		const policy = { latency: { min: 2, max: 4 }, allowLatencyChange: false, implRuns: 3 };
		const result = await runRepairStep(deps, policy, async () => ["rtl/blk.sv"]);
		expect(seen).toEqual(["baseline:Default", "baseline:Explore", "baseline:ExtraTimingOpt", "candidate:Default", "candidate:Explore", "candidate:ExtraTimingOpt"]);
		expect(result.decision.noise?.noisy).toBe(true);
		expect(result.decision.meetsTiming).toBe(false); // the worst candidate run (-0.05) decides
		expect(formatLoopReport(result)).toContain("NOISY over 3 implementation runs");
		expect(decide(undefined, result.candidate!, policy).noise).toBeUndefined();
	});

	it("stops repeating after a dead run instead of burning time", async () => {
		let calls = 0;
		const deps: LoopDeps = { regression: async () => ({ ok: true, latency: 2, text: "" }), flow: async () => (calls++ === 0 ? ev(-0.2) : dead()) };
		const r = await runRepairStep(deps, { latency: { min: 2, max: 4 }, allowLatencyChange: false, implRuns: 4 }, async () => []);
		expect(calls).toBe(3); // baseline: one run that dies the loop; candidate: one dead run
		expect(r.decision.verdict).toBe("NOT PASS");
	});
});

describe("fpga-vivado-loop-check step", () => {
	async function workspace() {
		const ws = await mkdtemp(path.join(os.tmpdir(), "vl-step-"));
		await mkdir(path.join(ws, "rtl"), { recursive: true });
		await writeFile(path.join(ws, "project.json"), project({ ...goalsJson, implRuns: 1 }));
		await writeFile(path.join(ws, "rtl/blk.sv"), "module blk; endmodule\n");
		return ws;
	}
	const fakeDeps = (wns: number[], regression = true): LoopDeps => ({
		regression: async () => ({ ok: regression, latency: 2, text: "" }),
		flow: async () => ev(wns.shift()!),
	});
	it("does not certify a completed implementation without shared signoff evidence", async () => {
		const ws = await workspace();
		const deps: LoopDeps = { ...fakeDeps([0.2]), flow: async () => ev(0.2, { signoff: undefined }) };
		const r = await checkVivadoLoop(ws, { deps });
		expect(r.ok).toBe(false);
		expect(r.text).toContain("Signoff: unverified");
		expect(r.text).toMatch(/^BASELINE captured: NOT PASS/);
	});

	it("captures the baseline first, then passes only a regression-gated improvement and shows deltas", async () => {
		const ws = await workspace();
		const first = await checkVivadoLoop(ws, { deps: fakeDeps([-0.4]) });
		expect(first.ok).toBe(false);
		expect(first.text).toMatch(/^BASELINE captured: NOT PASS/);
		expect((await checkVivadoLoop(ws, { deps: fakeDeps([0.2]) })).text).toContain("no source change");
		await writeFile(path.join(ws, "rtl/blk.sv"), "module blk; // fixed\nendmodule\n");
		const second = await checkVivadoLoop(ws, { deps: fakeDeps([0.2]) });
		expect(second.ok).toBe(true);
		expect(second.text).toContain("WNS -0.4 -> 0.2 ns (+0.6)");
		expect(await readFile(path.join(ws, ".harness/vivado-loop/baseline.json"), "utf8")).toContain("captured");
	});

	it("rejects an edit that breaks the regression or changes latency", async () => {
		const ws = await workspace();
		await checkVivadoLoop(ws, { deps: fakeDeps([-0.4]) });
		await writeFile(path.join(ws, "rtl/blk.sv"), "module blk; // edit\nendmodule\n");
		const broke = await checkVivadoLoop(ws, { deps: fakeDeps([0.2], false) });
		expect(broke.ok).toBe(false);
		expect(broke.text).toContain("functional regression failed");
		const slower = await checkVivadoLoop(ws, { deps: { regression: async () => ({ ok: true, latency: 3, text: "" }), flow: async () => ev(0.2) } });
		expect(slower.ok).toBe(false);
		expect(slower.text).toContain("latency changed 2 -> 3 without permission");
	});

	it("keeps a timed-out candidate run as NOT PASS", async () => {
		const ws = await workspace();
		await checkVivadoLoop(ws, { deps: fakeDeps([-0.4]) });
		await writeFile(path.join(ws, "rtl/blk.sv"), "module blk; // edit\nendmodule\n");
		const r = await checkVivadoLoop(ws, { deps: { regression: async () => ({ ok: true, latency: 2, text: "" }), flow: async () => ({ ...dead(), logPath: "/x/vivado.log" }) } });
		expect(r.ok).toBe(false);
		expect(r.text).toContain("Vivado run timeout; logs kept at /x/vivado.log");
	});
});
