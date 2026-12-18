import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { evaluateGate } from "../src/autonomous/impl-gates.ts";
import { signoff, signoffFromGates, signoffFromReports, timingVerdict } from "../src/fpga/signoff.ts";
import { analyzeBenchmark } from "../src/autonomous/analyze.ts";
import { buildSpecFrom, generateXdc } from "../src/autonomous/constraints.ts";
import type { DesignPlan } from "../src/autonomous/plan.ts";
import type { GateContext } from "../src/autonomous/impl-gates.ts";

const fixtureDir = resolve(import.meta.dirname, "fixtures/autonomous/vivado-good");
const good = Object.fromEntries(["vivado.log", "post_synth_utilization.rpt", "route_status.rpt", "drc.rpt", "utilization.rpt", "timing_summary.rpt", "check_timing.rpt"].map((f) => [f, readFileSync(join(fixtureDir, f), "utf8")]));
const plan = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/autonomous/led-pattern-plan.json"), "utf8")) as DesignPlan;
const analysis = await analyzeBenchmark(resolve(import.meta.dirname, "../examples/autonomous/led-pattern"));
const spec = buildSpecFrom(plan, analysis);
const summary = { schema: 1 as const, id: "b", startedMs: 1_000, finishedMs: 9_000, elapsedSec: 8, exitCode: 0, timedOut: false, inputsHash: "H", outDir: "o", bit: "o/top.bit", vivado: "v" };
const bitHeader = `${spec.top};UserID=0XFFFFFFFF;Version=2025.2\0${spec.part}\0`;
const ctx = (over: Partial<GateContext> = {}): GateContext => ({ spec, summary, reports: { ...good }, xdc: generateXdc(spec, analysis.target!), bit: { exists: true, size: 15_000_000, mtimeMs: 5_000, sha256: "aa", header: bitHeader }, currentInputsHash: "H", ...over });

const full = { implCompleted: true, wns: 0.5, whs: 0.1, unrouted: 0, routingErrors: 0, drcText: good["drc.rpt"], utilization: { lut: 10, ff: 10 }, bitstreamFresh: true };

describe("REL2-V signoff", () => {
	it("a completed implementation alone is executed, never signed-off", () => {
		expect(signoff({ implCompleted: true }).status).toBe("executed");
	});
	it("signed-off needs every gate", () => {
		expect(signoff(full).status).toBe("signed-off");
		expect(signoff({ ...full, wns: -0.1 }).status).toBe("failed");
		expect(signoff({ ...full, whs: -0.1 }).failed[0]).toMatch(/hold/);
		expect(signoff({ ...full, unrouted: 2 }).status).toBe("failed");
		expect(signoff({ ...full, drcText: "" })).toMatchObject({ status: "unverified" });
		expect(signoff({ ...full, drcText: "" }).unverified.join()).toMatch(/DRC report is unverified/);
		expect(signoff({ ...full, requiredResources: ["lut", "ff", "dsp"] }).unverified.join()).toMatch(/no DSP utilization row/);
		expect(signoff({ ...full, bitstreamFresh: false }).status).toBe("unverified");
		expect(signoff({ ...full, wns: undefined }).status).toBe("unverified");
		expect(signoff({ ...full, implCompleted: false }).status).toBe("unverified");
	});
	it("gate verdicts carry a structured unverified list; a failing problem is not in it", () => {
		const trunc = good["drc.rpt"]!.slice(0, good["drc.rpt"]!.indexOf("| Rule"));
		const v = evaluateGate("impl", ctx({ reports: { ...good, "drc.rpt": trunc } }));
		expect(v.unverified).toEqual([v.problems[0]]);
		expect(evaluateGate("impl", ctx({ reports: { ...good, "route_status.rpt": good["route_status.rpt"]!.replace(/fully routed nets\.+ :\s+56/, "fully routed nets............. :          53") } })).unverified).toEqual([]);
		expect(evaluateGate("impl", ctx({ reports: { ...good, "drc.rpt": undefined } })).unverified!.join()).toMatch(/missing report drc\.rpt/);
	});
	it("chat and factory agree on the same reports", () => {
		const r = signoffFromReports({ implCompleted: true, timing: good["timing_summary.rpt"], route: good["route_status.rpt"], drc: good["drc.rpt"], utilization: good["utilization.rpt"], bitstreamFresh: true });
		expect(r.status).toBe("signed-off");
		expect(signoffFromGates(spec, ctx()).status).toBe("signed-off");
		const trunc = good["drc.rpt"]!.slice(0, good["drc.rpt"]!.indexOf("| Rule"));
		expect(signoffFromReports({ implCompleted: true, timing: good["timing_summary.rpt"], route: good["route_status.rpt"], drc: trunc, utilization: good["utilization.rpt"], bitstreamFresh: true }).status).toBe("unverified");
		expect(signoffFromGates(spec, ctx({ reports: { ...good, "drc.rpt": trunc } })).status).toBe("unverified");
		expect(signoffFromGates(spec, ctx({ reports: { ...good, "timing_summary.rpt": good["timing_summary.rpt"]!.replace(/ 1\.895 /, " -0.512 ") } })).status).toBe("failed");
		expect(signoffFromGates(spec, ctx({ spec: { ...spec, resourceLimits: { dsp: 4 } } })).status).toBe("unverified");
	});
});

describe("REL2-QA11 shared timing verdict", () => {
	it("needs finite WNS and WHS, and fails any measured negative slack even when the other is missing", () => {
		expect(timingVerdict(0, 0).status).toBe("pass");
		expect(timingVerdict(0.2, undefined)).toMatchObject({ status: "unverified", missing: ["WHS"] });
		expect(timingVerdict(Number.NaN, 0.1)).toMatchObject({ status: "unverified", missing: ["WNS"] });
		expect(timingVerdict(undefined, -0.3)).toMatchObject({ status: "fail", missing: ["WNS"] });
		expect(timingVerdict(0.2, -0.3).failed).toEqual(["hold timing fails: WHS -0.3 ns"]);
		expect(signoff({ implCompleted: true, whs: -0.3, requireBitstream: false }).status).toBe("failed");
	});
});
