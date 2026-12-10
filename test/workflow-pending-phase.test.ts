import { describe, expect, it, vi } from "vitest";
import { createWorkflowRun } from "../src/workflow.ts";
import { PENDING_PHASE_MARKER } from "../src/pending-phase.ts";
import type { WorkflowDeps } from "../src/workflow.ts";
import type { Workflow, WorkflowStep } from "../src/shared/api.ts";
import type { WorkflowRun } from "../src/shared/engine.ts";
import type { ExecResult } from "../src/types.ts";

const agent: WorkflowStep = { id: "write", name: "Write", type: "agent", agent: "fpga", task: "write" };
const command: WorkflowStep = { id: "gate", name: "Gate", type: "command", command: ["tool"], onFail: { goTo: "write", maxRounds: 4 } };
const flow = (steps: WorkflowStep[]): Workflow => ({ id: "t", name: "T", task: "", vars: {}, steps });
const result = (c: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: "PASS", stderr: "", notFound: false, timedOut: false, ...c });
const deps = (c: Partial<WorkflowDeps> = {}): WorkflowDeps => ({ workspace: process.cwd(), exec: vi.fn(async () => result()), runAgent: vi.fn(async () => ({ ok: true, text: "Wrote it" })), ...c });
function settle(run: WorkflowRun): Promise<void> {
	return new Promise(resolve => { const off = run.subscribe(e => { if (e.type === "state" && e.state.status !== "running") { off(); resolve(); } }); run.start(); });
}
const pending = result({ code: 1, stderr: `${PENDING_PHASE_MARKER} A3 sim_core\nPENDING: sim_core has not been generated yet.` });

describe("pending phase gate", () => {
	it("ends the run as blocked at the step without retrying the generators", async () => {
		const runAgent = vi.fn(async () => ({ ok: true, text: "Wrote it" }));
		const exec = vi.fn(async () => pending);
		const run = createWorkflowRun("r", flow([agent, command, { ...command, id: "after", name: "After" }]), "", deps({ exec, runAgent }));
		await settle(run);
		expect(run.state.status).toBe("failed");
		expect(run.state.blocked).toEqual({ stepId: "gate", phase: "A3", reason: expect.stringContaining("sim_core") });
		expect(run.state.current).toBe("gate");
		expect(runAgent).toHaveBeenCalledTimes(1);
		expect(exec).toHaveBeenCalledTimes(1);
		expect(run.state.round).toBe(1);
		expect(run.state.steps.find(s => s.stepId === "after")?.status).not.toBe("passed");
		expect(run.state.log.join("\n")).toMatch(/Blocked at step 2, Gate: pending phase A3/);
	});
	it("still loops back for an ordinary failure and does not set blocked", async () => {
		const exec = vi.fn(async () => result({ code: 1, stdout: "FAIL: mismatch" }));
		const runAgent = vi.fn(async () => ({ ok: true, text: "Wrote it" }));
		const run = createWorkflowRun("r", flow([agent, { ...command, onFail: { goTo: "write", maxRounds: 2 } }]), "", deps({ exec, runAgent }));
		await settle(run);
		expect(run.state.status).toBe("failed");
		expect(run.state.blocked).toBeUndefined();
		expect(runAgent.mock.calls.length).toBeGreaterThan(1);
	});
	it("does not treat the marker as a pass when the command exits 0", async () => {
		const run = createWorkflowRun("r", flow([agent, command]), "", deps({ exec: vi.fn(async () => result({ code: 0, stdout: PENDING_PHASE_MARKER + " A3 x" })) }));
		await settle(run);
		expect(run.state.blocked).toBeUndefined();
	});
	it("blocks a parallel group member the same way", async () => {
		const run = createWorkflowRun("r", flow([agent, { ...command, parallel: "g" }, { ...command, id: "other", name: "Other", parallel: "g", command: ["ok"] }]),
			"", deps({ exec: vi.fn(async (program: string) => program === "tool" ? pending : result()) }));
		await settle(run);
		expect(run.state.blocked?.stepId).toBe("gate");
		expect(run.state.status).toBe("failed");
	});
});
