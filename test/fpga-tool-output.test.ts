import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { VerificationCheck } from "../src/shared/api.ts";
import { checkFromOutput, evaluateCompletion, parseFirstError, parseSimResult, parseTimingSummary, parseUtilization, withDeltas } from "../src/fpga/tool-output.ts";
import { summarizeChecks } from "../src/fpga/evidence.ts";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("tool output parsers", () => {
	it("finds the first error for Icarus, Verilator and Vivado/xvlog", () => {
		expect(parseFirstError(fx("fpga-tools/icarus-compile-error.log"))).toBe("rtl/top.sv:12: syntax error");
		expect(parseFirstError(fx("fpga-tools/verilator-lint-error.log"))).toBe("%Error: rtl/top.sv:15:5: syntax error, unexpected endmodule");
		expect(parseFirstError(fx("xilinx-logs/xvlog-syntax.log"))).toMatch(/^ERROR: \[VRFC/);
		expect(parseFirstError("all fine")).toBeUndefined();
	});

	it("classifies simulation output and never guesses", () => {
		expect(parseSimResult(fx("fpga-tools/icarus-sim-pass.log"))).toEqual({ status: "pass" });
		expect(parseSimResult(fx("fpga-tools/icarus-sim-fail.log"))).toEqual({ status: "fail", firstFailure: "FAIL: t=450 out=0 expected=5" });
		expect(parseSimResult(fx("xilinx-logs/xsim-assert.log"))?.status).toBe("fail");
		expect(parseSimResult("done")).toBeUndefined();
	});

	it("parses Vivado timing summary table and log lines", () => {
		expect(parseTimingSummary(fx("fpga-tools/vivado-timing-summary.rpt"))).toEqual({ worstSlackNs: -0.312 });
		// Last WNS line in a routed log wins.
		expect(parseTimingSummary(fx("xilinx-logs/impl-timing.log"))).toEqual({ worstSlackNs: -0.842 });
		expect(parseTimingSummary("nothing here")).toBeUndefined();
	});

	it("parses UltraScale+ and 7-series utilization tables", () => {
		expect(parseUtilization(fx("fpga-tools/vivado-utilization.rpt"))).toEqual({ lut: 4210, ff: 5120, bram: 7.5, uram: 2, dsp: 16 });
		expect(parseUtilization(fx("fpga-tools/vivado-utilization-7series.rpt"))).toEqual({ lut: 812, ff: 640, bram: 1, dsp: 4 });
		expect(parseUtilization("none")).toBeUndefined();
	});

	it("builds evidence checks from raw output without inventing fields", () => {
		const t = checkFromOutput({ kind: "timing", name: "route", command: "vivado -mode batch", output: fx("fpga-tools/vivado-timing-summary.rpt"), exitCode: 0, targetClockNs: 4, toolVersion: "Vivado v2025.2", artifacts: ["a.rpt"] });
		expect(t).toMatchObject({ status: "fail", timing: { worstSlackNs: -0.312, targetClockNs: 4 }, toolVersion: "Vivado v2025.2", artifacts: ["a.rpt"] });
		expect(t.firstFailure).toBe("WNS -0.312 ns");
		const none = checkFromOutput({ kind: "synthesis", name: "synth", command: "vivado", output: "ok", exitCode: 0 });
		expect(none.status).toBe("pass");
		expect(none.resources).toBeUndefined();
		expect(none.timing).toBeUndefined();
		expect(none.toolVersion).toBeUndefined();
		expect(checkFromOutput({ kind: "compile", name: "c", command: "iverilog", output: fx("fpga-tools/icarus-compile-error.log"), exitCode: 2 })).toMatchObject({ status: "fail", firstFailure: "rtl/top.sv:12: syntax error" });
		expect(checkFromOutput({ kind: "simulation", name: "s", command: "vvp", output: fx("fpga-tools/icarus-sim-fail.log"), exitCode: 0 }).status).toBe("fail");
		expect(checkFromOutput({ kind: "simulation", name: "s", command: "vvp", output: "", exitCode: null }).status).toBe("not_run");
	});

	it("computes deltas only where both sides have data", () => {
		const base = [{ ...checkFromOutput({ kind: "synthesis", name: "s", command: "v", output: fx("fpga-tools/vivado-utilization.rpt"), exitCode: 0 }) }];
		const cand = [{ ...base[0]!, resources: { lut: 4000, ff: 5120 } }, { ...checkFromOutput({ kind: "timing", name: "t", command: "v", output: fx("fpga-tools/vivado-timing-summary.rpt"), exitCode: 0 }) }];
		const s = withDeltas(summarizeChecks(cand), base);
		expect(s.deltas).toEqual({ lut: -210, ff: 0 });
	});
});

const chk = (kind: VerificationCheck["kind"], status: VerificationCheck["status"]): VerificationCheck => ({ stepId: kind, name: kind, kind, status, command: kind, expectation: "success", ms: 0 });

describe("verified-complete gate", () => {
	it("blocks a source edit until every required check passes", () => {
		const s = summarizeChecks([chk("compile", "pass"), chk("simulation", "pass")]);
		expect(evaluateCompletion(s, { sourceEdit: true, required: ["compile", "simulation", "timing"] })).toEqual({ state: "unverified", missing: ["timing: NOT RUN"] });
		expect(evaluateCompletion(summarizeChecks([chk("compile", "pass"), chk("simulation", "fail")]), { sourceEdit: true, required: ["compile", "simulation"] })).toEqual({ state: "unverified", missing: ["simulation: FAIL"] });
		expect(evaluateCompletion(s, { sourceEdit: true, required: ["compile", "simulation"] })).toEqual({ state: "verified", missing: [] });
		expect(evaluateCompletion(summarizeChecks([chk("compile", "running")]), { sourceEdit: true, required: ["compile"] }).state).toBe("unverified");
	});
	it("does not gate a turn without source edits, but never verifies with no required checks defined", () => {
		expect(evaluateCompletion(summarizeChecks([]), { sourceEdit: false, required: ["compile"] }).state).toBe("verified");
		expect(evaluateCompletion(summarizeChecks([chk("compile", "pass")]), { sourceEdit: true, required: [] })).toEqual({ state: "unverified", missing: ["No required checks configured"] });
	});
	it("fails the gate when overall is fail even if required kinds passed", () => {
		const s = summarizeChecks([chk("compile", "pass"), chk("timing", "fail")]);
		expect(evaluateCompletion(s, { sourceEdit: true, required: ["compile"] }).state).toBe("unverified");
	});
});
