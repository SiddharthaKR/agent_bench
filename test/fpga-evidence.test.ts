import { describe, expect, it } from "vitest";
import type { StepRun, Workflow } from "../src/shared/api.ts";
import { buildToolVerification, buildWorkflowVerification, classifyVerificationKind } from "../src/fpga/evidence.ts";

const workflow: Workflow = {
	id: "evidence", name: "Evidence", task: "", vars: { design: "rtl/top.sv" }, steps: [
		{ id: "compile", name: "Compile SystemVerilog", type: "command", command: ["iverilog", "-g2012", "{design}"] },
		{ id: "reproduce", name: "Run failing simulation", type: "command", command: ["vvp", ".build/a.out"], expectFailure: true },
		{ id: "synth", name: "Vivado synthesis", type: "command", projectCommand: "vivado_synth", enabled: false },
		{ id: "timing", name: "Check timing", type: "command", command: ["fpga-timing-check"] },
	],
};
const run = (stepId: string, status: StepRun["status"], text = "", ms = 1): StepRun => ({ stepId, status, text, ms, round: 1 });

describe("FPGA workflow evidence", () => {
	it("classifies common FPGA toolchain checks", () => {
		expect(workflow.steps.filter((step) => step.type === "command").map((step) => classifyVerificationKind(step))).toEqual(["compile", "simulation", "synthesis", "timing"]);
	});

	it("reports expected-failure checks, failures, and NOT RUN evidence without inventing values", () => {
		const summary = buildWorkflowVerification(workflow, [
			run("compile", "passed", "Finished"),
			run("reproduce", "passed", "Observed the expected reproducer failure."),
			run("synth", "skipped", "Skipped (disabled)", 0),
			run("timing", "failed", "Worst slack is -0.2 ns"),
		]);
		expect(summary.overall).toBe("fail");
		expect(summary.checks[1]).toMatchObject({ kind: "simulation", status: "pass", expectation: "failure", command: "vvp .build/a.out" });
		expect(summary.checks[2]).toMatchObject({ status: "not_run", command: "project:vivado_synth" });
		expect(summary.checks[3]!.firstFailure).toBe("Worst slack is -0.2 ns");
		expect(summary.unverified).toEqual(["Vivado synthesis: NOT RUN"]);
	});

	it("is incomplete until every configured command check passes", () => {
		expect(buildWorkflowVerification(workflow, []).overall).toBe("incomplete");
		const all = workflow.steps.map((step) => run(step.id, "passed", "PASS"));
		expect(buildWorkflowVerification(workflow, all).overall).toBe("pass");
	});

	it("summarizes interactive tool checks and marks stale or missing post-edit checks NOT RUN", () => {
		const byTool = buildToolVerification(true, [
			{ tool: "compile", target: "rtl/top.sv sim/tb.sv", passed: true },
			{ tool: "run_sim", target: "rtl/top.sv sim/tb.sv", passed: true },
		], ["compile", "simulation"]);
		expect(byTool.checks.map((c) => c.kind)).toEqual(["compile", "simulation"]);
		expect(byTool.completion).toBe("verified");

		const missing = buildToolVerification(true, []);
		expect(missing.overall).toBe("incomplete");
		expect(missing.unverified).toEqual(["Verification after last edit: NOT RUN"]);

		const stale = buildToolVerification(true, [{ tool: "compile", target: "rtl/top.sv", passed: true, ranBeforeLastEdit: true }]);
		expect(stale.overall).toBe("incomplete");
		expect(stale.unverified).toEqual(["Verification after last edit: NOT RUN (stale)"]);

		const passed = buildToolVerification(true, [
			{ tool: "compile", target: "rtl/top.sv", passed: false, error: "syntax error", ranBeforeLastEdit: false },
			{ tool: "compile", target: "rtl/top.sv", passed: true, ranBeforeLastEdit: false },
			{ tool: "run_sim", target: "sim/tb.sv", passed: true, ranBeforeLastEdit: false },
		]);
		expect(passed.overall).toBe("pass");
		expect(passed.checks.map((c) => `${c.kind}:${c.status}`)).toEqual(["compile:pass", "simulation:pass"]);
	});
});

describe("tool verification completion gate", () => {
	it("marks a source edit unverified until required kinds pass", () => {
		const checks = [{ tool: "compile", target: "rtl/top.sv", passed: true, ranBeforeLastEdit: false }];
		expect(buildToolVerification(true, checks, ["compile", "simulation"]).completion).toBe("unverified");
		const both = [...checks, { tool: "run_sim", target: "sim/tb.sv", passed: true, ranBeforeLastEdit: false }];
		expect(buildToolVerification(true, both, ["compile", "simulation"]).completion).toBe("verified");
		expect(buildToolVerification(true, both).completion).toBeUndefined();
	});
});
