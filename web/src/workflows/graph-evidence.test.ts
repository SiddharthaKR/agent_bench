import { describe, expect, it } from "vitest";
import type { StepRun, WorkflowEvent } from "../../../src/shared/api.ts";
import { applyGraphEvidence, graphEvidenceFromSnapshot } from "./graph-evidence.ts";

function result(stepId: string, status: StepRun["status"], round = 1, text = ""): StepRun {
	return { stepId, status, round, text, ms: status === "passed" || status === "failed" ? 18 : 0 };
}

function state(status: "running" | "stopped", ...steps: StepRun[]): WorkflowEvent {
	return { type: "state", state: { status, round: 1, current: null, log: [], steps } };
}

describe("graph attempt evidence", () => {
	it("retains exact results from retries and same-round resumes", () => {
		const failed = result("check", "failed", 1, "timing failed");
		const passed = result("check", "passed", 2, "timing passed");
		const evidence = [
			state("running", result("check", "running")),
			state("running", failed),
			state("running", { ...failed }, result("other", "running")),
			state("running", result("check", "waiting", 2)),
			state("running", result("check", "running", 2)),
			state("running", passed),
			state("running", result("check", "waiting", 2)),
			state("running", result("check", "running", 2)),
			state("running", { ...passed }),
		].reduce(applyGraphEvidence, graphEvidenceFromSnapshot());
		expect(evidence.get("check")?.map((attempt) => attempt.result)).toEqual([failed, passed, passed]);
	});

	it("retains the progress for its own execution and drops provisional skipped or kept executions", () => {
		const events: WorkflowEvent[] = [
			state("running", result("agent", "running"), result("once", "running"), result("repair", "running")),
			{ type: "line", stepId: "agent", text: "Checking files" },
			state("running", result("agent", "running"), result("once", "kept"), result("repair", "skipped")),
			state("stopped", result("agent", "waiting"), result("once", "kept"), result("repair", "skipped")),
			state("running", result("agent", "running")),
			{ type: "line", stepId: "agent", text: "Reading sources" },
			state("running", result("agent", "passed", 1, "Ready")),
		];
		const evidence = events.reduce(applyGraphEvidence, graphEvidenceFromSnapshot());
		expect(evidence.has("once")).toBe(false);
		expect(evidence.has("repair")).toBe(false);
		expect(evidence.get("agent")).toEqual([
			{ result: result("agent", "running"), interrupted: true, lastLine: "Checking files" },
			{ result: result("agent", "passed", 1, "Ready"), lastLine: "Reading sources" },
		]);
	});

	it("exposes only recorded results in an interrupted saved snapshot", () => {
		const evidence = graphEvidenceFromSnapshot({ status: "interrupted", steps: [result("old", "passed", 2), result("active", "running", 3), result("later", "waiting", 3)] });
		expect(evidence.get("old")).toEqual([{ result: result("old", "passed", 2) }]);
		expect(evidence.get("active")).toEqual([{ result: result("active", "running", 3), interrupted: true }]);
		expect(evidence.has("later")).toBe(false);
	});
});
