import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { analyzeBenchmark } from "../src/autonomous/analyze.ts";
import { resolveIcarus } from "../src/autonomous/checker-contract.mjs";
import { checkDividerRate, checkResetSynchronizer, type DividerContract, type ResetContract } from "../src/autonomous/fact-check.mjs";
import { deriveFactChecks, loadFactControlSet, validateFactCheck } from "../src/autonomous/fact-checks.ts";
import type { DesignPlan } from "../src/autonomous/plan.ts";

const benchmarkDir = resolve(import.meta.dirname, "../examples/autonomous/led-pattern");
const evaluatorDir = join(benchmarkDir, "evaluator");
const plan = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/autonomous/led-pattern-plan.json"), "utf8")) as DesignPlan;
const icarus = spawnSync(resolveIcarus().iverilog, ["-V"], { encoding: "utf8" }).status === 0;
const temps: string[] = [];
afterEach(async () => { for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true }); });

/** A workspace holding the evaluator control, with any overrides (workspace path -> evaluator file). */
async function workspace(overrides: Record<string, string> = {}) {
	const set = (await loadFactControlSet(evaluatorDir))!;
	const dir = await mkdtemp(join(tmpdir(), "fact-ws-")); temps.push(dir);
	for (const [rel, src] of Object.entries({ ...set.control, ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, join(evaluatorDir, v)])) })) { await mkdir(dirname(join(dir, rel)), { recursive: true }); await copyFile(src, join(dir, rel)); }
	return dir;
}
const derived = async () => deriveFactChecks(plan, await analyzeBenchmark(benchmarkDir));

describe("deriving fact checks from approved facts, requirements and the plan", () => {
	it("derives both contracts with the facts' clock period, the declared step time and the observed core reset", async () => {
		const d = await derived();
		expect(d.skipped).toEqual([]);
		const [rate, reset] = d.contracts as [DividerContract, ResetContract];
		expect(rate).toMatchObject({ check: "divider_rate", top: "kcu116_led_pattern", rates: [{ name: "board_step", clockPeriodNs: 3.333, expectedSeconds: 0.5, tolerance: 0.001, instance: "u_core", parameter: "DIVIDER", plannedDivider: 150000000 }] });
		expect(reset).toMatchObject({ check: "reset_synchronizer", clockPorts: ["clk_p", "clk_n"], resets: [{ port: "reset_sw", polarity: "high", stages: 2, observe: "u_core.rst", obsActive: "high" }] });
		expect(rate.sources).toContain("sim/ibufds_model.sv");
	});
	it("skips a check it cannot derive and says why, so the placeholder stays", async () => {
		const noParam = structuredClone(plan);
		for (const i of noParam.instances) delete i.params;
		const d = deriveFactChecks(noParam, await analyzeBenchmark(benchmarkDir));
		expect(d.skipped).toEqual([{ check: "divider_rate", reason: expect.stringMatching(/does not name exactly one instance/) }]);
		expect(d.contracts.map(c => c.check)).toEqual(["reset_synchronizer"]);
	});
});

describe.skipIf(!icarus)("divider_rate", () => {
	it("passes the control and reports the measured step time", async () => {
		const [rate] = (await derived()).contracts as [DividerContract];
		const v = checkDividerRate(rate, { cwd: await workspace() });
		expect(v.ok, v.problems.join()).toBe(true);
		expect(v.notes[0]).toMatch(/u_core\.DIVIDER = 150000000 at 3\.333 ns \(board_clk\) gives one step every 0\.49995\d* s/);
	}, 60_000);
	it("fails a wrong divider with the elaborated value, the step time it gives and the required time", async () => {
		const [rate] = (await derived()).contracts as [DividerContract];
		const v = checkDividerRate(rate, { cwd: await workspace({ "rtl/kcu116_led_pattern.sv": "top-variants/top-divider-wrong.sv" }) });
		expect(v.ok).toBe(false);
		expect(v.problems[0]).toMatch(/u_core\.DIVIDER = 100000000 .* one step every 0\.3333\d* s; the specification requires 0\.5 s .* Off by 33\.34%/);
	}, 60_000);
	it("judges the elaborated value, not the plan: a plan that lies about the divider does not help", async () => {
		const [rate] = (await derived()).contracts as [DividerContract];
		const lying: DividerContract = { ...rate, rates: rate.rates.map(r => ({ ...r, plannedDivider: 100000000 })) };
		const v = checkDividerRate(lying, { cwd: await workspace() });
		expect(v.ok).toBe(true);
		expect(v.notes.join()).toMatch(/the plan lists 100000000 but the design elaborates 150000000/);
	}, 60_000);
	it("reports a design that does not have the instance, instead of passing", async () => {
		const [rate] = (await derived()).contracts as [DividerContract];
		const v = checkDividerRate({ ...rate, rates: rate.rates.map(r => ({ ...r, instance: "u_missing" })) }, { cwd: await workspace() });
		expect(v.ok).toBe(false);
		expect(v.problems[0]).toMatch(/cannot read u_missing\.DIVIDER by elaborating kcu116_led_pattern/);
	}, 60_000);
	it("reports missing design files", async () => {
		const [rate] = (await derived()).contracts as [DividerContract];
		const v = checkDividerRate(rate, { cwd: await mkdtemp(join(tmpdir(), "fact-empty-")).then(d => (temps.push(d), d)) });
		expect(v.problems[0]).toMatch(/design files missing: rtl\/led_pattern\.sv/);
	});
});

describe.skipIf(!icarus)("reset_synchronizer", () => {
	it("passes the control: released after two edges, every release on a clock edge", async () => {
		const reset = (await derived()).contracts[1] as ResetContract;
		const v = checkResetSynchronizer(reset, { cwd: await workspace() });
		expect(v.ok, v.problems.join()).toBe(true);
		expect(v.notes[0]).toMatch(/releases u_core\.rst after 2 and 2 clock edges \(needs >= 2\), every release on a clock edge; assertion is asynchronous/);
	}, 60_000);
	it("fails a missing synchronizer: reset_sw reaches the core with zero edges and releases between clock edges", async () => {
		const reset = (await derived()).contracts[1] as ResetContract;
		const v = checkResetSynchronizer(reset, { cwd: await workspace({ "rtl/kcu116_led_pattern.sv": "top-variants/top-no-sync.sv" }) });
		expect(v.ok).toBe(false);
		expect(v.problems.join("\n")).toMatch(/after 0 clock edge\(s\).*at least 2 stages/s);
		expect(v.problems.join("\n")).toMatch(/released 2 time\(s\) between clock edges: the release is asynchronous/);
	}, 60_000);
	it("fails a one-stage synchronizer: released after one edge", async () => {
		const reset = (await derived()).contracts[1] as ResetContract;
		const v = checkResetSynchronizer(reset, { cwd: await workspace({ "rtl/reset_sync.sv": "top-variants/reset_sync_one_stage.sv" }) });
		expect(v.ok).toBe(false);
		expect(v.problems[0]).toMatch(/after 1 clock edge\(s\).*requires a synchronizer of at least 2 stages/);
	}, 60_000);
	it("fails a bypass that releases between edges even though a two-flop synchronizer exists", async () => {
		const reset = (await derived()).contracts[1] as ResetContract;
		const v = checkResetSynchronizer(reset, { cwd: await workspace({ "rtl/kcu116_led_pattern.sv": "top-variants/top-sync-bypass.sv" }) });
		expect(v.ok).toBe(false);
		expect(v.problems.join()).toMatch(/asynchronous/);
	}, 60_000);
	it("fails when reset never reaches the core, and when the hierarchy to observe is missing", async () => {
		const reset = (await derived()).contracts[1] as ResetContract;
		const dir = await workspace();
		await writeFile(join(dir, "rtl/kcu116_led_pattern.sv"), "module kcu116_led_pattern(input clk_p, input clk_n, input reset_sw, output [3:0] leds);\n\twire clk; IBUFDS u_ibufds(.I(clk_p), .IB(clk_n), .O(clk));\n\tled_pattern #(.DIVIDER(150000000)) u_core(.clk(clk), .rst(1'b0), .en(1'b1), .leds(leds));\nendmodule\n");
		expect(checkResetSynchronizer(reset, { cwd: dir }).problems.join()).toMatch(/did not drive u_core\.rst active, so the reset never reaches the core/);
		const missing = checkResetSynchronizer({ ...reset, resets: reset.resets.map(r => ({ ...r, observe: "u_nope.rst" })) }, { cwd: await workspace() });
		expect(missing.problems[0]).toMatch(/cannot probe reset_sw -> u_nope\.rst/);
	}, 60_000);
});

describe.skipIf(!icarus)("validation against the evaluator control", () => {
	it("validates both checks: the control passes and every wrong variant is detected, no variant is flagged by the wrong check", async () => {
		const set = (await loadFactControlSet(evaluatorDir))!;
		for (const c of (await derived()).contracts) {
			const r = await validateFactCheck(c, set);
			expect(r.ok, r.problems.join()).toBe(true);
			expect(r.variants.filter(v => v.violates.includes(c.check)).every(v => v.detected)).toBe(true);
			expect(r.variants.filter(v => !v.violates.includes(c.check)).every(v => !v.detected)).toBe(true);
		}
	}, 180_000);
	it("rejects a vacuous check: a tolerance that accepts anything cannot be frozen", async () => {
		const set = (await loadFactControlSet(evaluatorDir))!;
		const [rate] = (await derived()).contracts as [DividerContract];
		const r = await validateFactCheck({ ...rate, rates: rate.rates.map(x => ({ ...x, tolerance: 10 })) }, set);
		expect(r.ok).toBe(false);
		expect(r.problems.join()).toMatch(/NOT DETECTED: divider_rate passed variant dr-wrong-divider/);
	}, 120_000);
});
