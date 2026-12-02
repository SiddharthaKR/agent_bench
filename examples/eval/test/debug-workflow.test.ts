import { describe, expect, it } from "vitest";
import { debugWorkflowForTask, gatedDebugVerdict } from "../src/debug-workflow.ts";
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

	it("leaves existing PyRPL and ZCU208 tasks on their current harness path", () => {
		for (const project of ["pyrpl", "zcu208"] as const) {
			expect(debugWorkflowForTask({ project, files: ["rtl/top.sv"], seconds: 300, check: { kind: "icarus", file: "tb.sv" } })).toBeUndefined();
		}
	});

	it("requires completed workflow gates as well as a passing private judge", () => {
		expect(gatedDebugVerdict("PASS", "done")).toBe("PASS");
		expect(gatedDebugVerdict("PASS", "failed")).toBe("FAIL");
		expect(gatedDebugVerdict("PASS", undefined)).toBe("FAIL");
		expect(gatedDebugVerdict("FAIL", "done")).toBe("FAIL");
	});
});
