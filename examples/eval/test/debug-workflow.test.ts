import { describe, expect, it } from "vitest";
import { debugWorkflowForTask, gatedWorkflowVerdict, workflowClaim, failureLines, portsChanged, parseFileEdits, oneShotMessages } from "../src/debug-workflow.ts";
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

	it("uses the same gated repair flow for PyRPL and leaves RFSoC board on its licensed path", () => {
		const pyrpl = debugWorkflowForTask({ project: "pyrpl", files: ["rtl/red_pitaya_saturate.v"], seconds: 600, check: { kind: "icarus", file: "tb.sv" } });
		expect(pyrpl?.vars).toMatchObject({ design: "rtl/red_pitaya_saturate.v", reproducer: "sim/tb_debug.sv" });
		expect(debugWorkflowForTask({ project: "rfsoc", files: ["rtl/top.sv"], seconds: 300, check: { kind: "vivado", file: "build.tcl" } })).toBeUndefined();
	});

	it("requires completed workflow gates as well as a passing private judge", () => {
		expect(gatedWorkflowVerdict("PASS", "done")).toBe("PASS");
		expect(gatedWorkflowVerdict("PASS", "failed")).toBe("FAIL");
		expect(gatedWorkflowVerdict("PASS", undefined)).toBe("FAIL");
		expect(gatedWorkflowVerdict("FAIL", "done")).toBe("FAIL");
	});
});

describe("RTL debug evaluation workflow time budgets", () => {
	it("fits agent step limits inside the task budget with room for a retry", () => {
		const workflow = debugWorkflowForTask({ project: "rtl-debug", split: "dev", files: ["rtl/a.sv"], seconds: 300, check: { kind: "icarus", file: "tb.sv" } })!;
		const limits = workflow.steps.flatMap((step) => (step.type === "agent" && step.maxSeconds ? [step.maxSeconds] : []));
		expect(limits).toHaveLength(4);
		const reproducer = workflow.steps.find((step) => step.id === "reproducer");
		const repair = workflow.steps.find((step) => step.id === "repair");
		expect(reproducer?.type === "agent" && reproducer.maxSeconds).toBeLessThanOrEqual(100);
		expect(repair?.type === "agent" && repair.maxSeconds).toBeLessThanOrEqual(150);
		const proof = workflow.steps.find((step) => step.id === "prove-failure");
		expect(proof?.onFail?.maxRounds).toBe(2);
	});
});

describe("workflow claims", () => {
	it("calls a reproducer-only pass unverified, never a false success", () => {
		const own = { reproducer: "sim/tb_debug.sv", regression: "sim/tb_debug.sv" };
		expect(workflowClaim(own, "done", "FAIL")).toEqual({ claim: "unverified", falseSuccess: false });
		const supplied = { reproducer: "sim/tb_debug.sv", regression: "sim/tb_regression.sv" };
		expect(workflowClaim(supplied, "done", "FAIL")).toEqual({ claim: "verified", falseSuccess: true });
		expect(workflowClaim(supplied, "failed", "FAIL")).toEqual({ claim: "none", falseSuccess: false });
	});
});

describe("one-shot repair and interface gate", () => {
	const base = ["module m #(parameter W=8) (", "  input wire clk, // c", "  input [W-1:0] a,", "  output reg [7:0] y", ");", "endmodule"].join("\n");
	it("detects interface changes but not body edits", () => {
		expect(portsChanged(base, base.replace("endmodule", "assign y = a; endmodule"))).toBeUndefined();
		expect(portsChanged(base, base.replace("output reg [7:0] y", "output logic [7:0] y"))).toBeUndefined();
		expect(portsChanged(base, base.replace("[7:0] y", "[3:0] y"))).toMatch(/port list changed/);
		expect(portsChanged(base, base.replace("module m", "module n"))).toMatch(/renamed/);
		expect(portsChanged(base, "garbage")).toMatch(/no longer parseable/);
		expect(portsChanged("garbage", base)).toBeUndefined();
	});
	it("extracts FAIL lines without the summary", () => {
		expect(failureLines("PASS a\nFAIL b got 1 wanted 0\n2 TESTS FAILED\nFAIL c")).toEqual(["FAIL b got 1 wanted 0", "FAIL c"]);
	});
	it("parses file edits and builds the one-shot prompt with evidence", () => {
		expect(parseFileEdits('{"a.sv":"x"}', ["a.sv"])).toEqual({ "a.sv": "x" });
		expect(parseFileEdits("```json\n{\"a.sv\":\"x\"}\n```", ["a.sv"])).toEqual({ "a.sv": "x" });
		expect(parseFileEdits('{"b.sv":"x"}', ["a.sv"])).toBe("Invalid file edits.");
		expect(parseFileEdits("nope", ["a.sv"])).toBe("Invalid JSON answer.");
		const messages = oneShotMessages("a.sv", "module a;", "fix it", "FAIL x", "sim/tb.sv");
		expect(messages[1]!.content).toContain("FAIL x");
		expect(messages[1]!.content).toContain("a.sv\nmodule a;");
	});
	it("puts the one-shot step before repair and the port gate after it", () => {
		const workflow = debugWorkflowForTask({ project: "rtl-debug", split: "dev", files: ["rtl/a.sv"], seconds: 300, check: { kind: "icarus", file: "tb.sv" } })!;
		const ids = workflow.steps.map((step) => step.id);
		expect(ids.indexOf("prove-failure")).toBeLessThan(ids.indexOf("oneshot"));
		expect(ids.indexOf("oneshot")).toBeLessThan(ids.indexOf("repair"));
		expect(ids.indexOf("ports")).toBe(ids.indexOf("repair") + 1);
		expect(validateWorkflow(workflow)).toEqual([]);
	});
});
