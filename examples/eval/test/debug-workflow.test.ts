import { describe, expect, it } from "vitest";
import { debugWorkflowForTask, gatedWorkflowVerdict } from "../src/debug-workflow.ts";
import { validateWorkflow } from "../../../src/workflow.ts";

describe("RTL debug evaluation workflow", () => {
	it("runs the real reproduce/fix starter for rtl-debug tasks", () => {
		const workflow = debugWorkflowForTask({ project: "rtl-debug", split: "heldout", files: ["rtl/broken.sv"], seconds: 300, check: { kind: "icarus", file: "tb.sv" } })!;
		expect(validateWorkflow(workflow)).toEqual([]);
		expect(workflow.vars).toMatchObject({ design: "rtl/broken.sv", reproducer: "sim/tb_debug.sv", regression: "sim/tb_debug.sv" });
		const proof = workflow.steps.find((step) => step.id === "prove-failure");
		expect(proof?.type === "command" && proof.expectFailure).toBe(true);
		expect(workflow.steps.find((step) => step.id === "reproducer")).toMatchObject({ type: "agent", agent: "testbench" });
		expect(workflow.steps.find((step) => step.id === "repair")?.type).toBe("agent");
		expect(workflow.steps.find((step) => step.id === "regression")?.type).toBe("command");
	});

	it("uses the same gated repair flow for PyRPL and leaves ZCU208 on its licensed path", () => {
		const pyrpl = debugWorkflowForTask({ project: "pyrpl", files: ["rtl/red_pitaya_saturate.v"], seconds: 600, check: { kind: "icarus", file: "tb.sv" } });
		expect(pyrpl?.vars).toMatchObject({ design: "rtl/red_pitaya_saturate.v", reproducer: "sim/tb_debug.sv" });
		expect(debugWorkflowForTask({ project: "zcu208", files: ["rtl/top.sv"], seconds: 300, check: { kind: "vivado", file: "build.tcl" } })).toBeUndefined();
	});

	it("requires completed workflow gates as well as a passing private judge", () => {
		expect(gatedWorkflowVerdict("PASS", "done")).toBe("PASS");
		expect(gatedWorkflowVerdict("PASS", "failed")).toBe("FAIL");
		expect(gatedWorkflowVerdict("PASS", undefined)).toBe("FAIL");
		expect(gatedWorkflowVerdict("FAIL", "done")).toBe("FAIL");
	});
});
