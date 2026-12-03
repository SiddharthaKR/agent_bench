import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { attachWorkflowRunSaver, readSavedWorkflowRun } from "../src/run-store.ts";
import type { StepRun, Workflow, WorkflowEvent, WorkflowRunState } from "../src/shared/api.ts";
import type { WorkflowRun } from "../src/shared/engine.ts";
import { graphEvidenceFromSaved } from "../src/shared/workflow-attempts.ts";

function emitter(initial: WorkflowRunState) {
	let state = initial;
	const listeners = new Set<(event: WorkflowEvent) => void>();
	const run: WorkflowRun = {
		id: "workflow-run",
		get state() { return state; },
		events: [],
		subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		start() {},
		resume() {},
		stop() {},
	};
	return { run, emit(event: WorkflowEvent) {
		if (event.type === "state") state = event.state;
		for (const listener of listeners) listener(event);
	} };
}

function state(status: WorkflowRunState["status"], result: StepRun): WorkflowRunState {
	return { status, steps: [result], current: status === "done" ? null : result.stepId, round: result.round, log: [] };
}

it("stores recent attempts, restores an interrupted attempt, and flushes completed evidence", () => {
	const dir = mkdtempSync(join(tmpdir(), "attempt-store-"));
	const workflow: Workflow = { id: "workflow", name: "Workflow", task: "Check", vars: {}, steps: [{ id: "check", name: "Check", type: "command", command: ["check"] }] };
	const meta = { workflow, task: "Check", folder: dir, server: "local" };
	const running: StepRun = { stepId: "check", status: "running", round: 1, text: "", ms: 0 };
	const first = emitter(state("idle", { ...running, status: "waiting" }));
	let saver = attachWorkflowRunSaver(dir, meta, first.run);
	try {
		for (let round = 1; round <= 35; round++) {
			first.emit({ type: "state", state: state("running", { ...running, round }) });
			first.emit({ type: "state", state: state("running", { ...running, round, status: "failed", text: `Failed in round ${round}`, ms: 50 }) });
		}
		const active = { ...running, round: 36 };
		first.emit({ type: "state", state: state("running", active) });
		first.emit({ type: "line", stepId: "check", text: "x".repeat(3_000) });
		saver.flush();
		saver.unsubscribe();
		const interrupted = readSavedWorkflowRun(dir, first.run.id)!;
		expect(interrupted.stepAttempts?.check).toHaveLength(32);
		expect(interrupted.stepAttempts?.check?.at(-1)?.lastLine).toHaveLength(2_048);
		expect(graphEvidenceFromSaved(interrupted.state, interrupted.stepAttempts).get("check")?.at(-1)).toMatchObject({ interrupted: true });

		const resumed = emitter(state("stopped", active));
		saver = attachWorkflowRunSaver(dir, { ...meta, startedAt: interrupted.startedAt }, resumed.run);
		resumed.emit({ type: "state", state: state("running", { ...active, status: "waiting" }) });
		resumed.emit({ type: "state", state: state("running", active) });
		resumed.emit({ type: "state", state: state("done", { ...active, status: "passed", text: "Passed", ms: 12 }) });
		const finished = readSavedWorkflowRun(dir, resumed.run.id)!;
		expect(finished.state.status).toBe("done");
		expect(finished.stepAttempts?.check).toHaveLength(32);
		expect(finished.stepAttempts?.check?.slice(-3)).toMatchObject([
			{ result: { status: "failed", round: 35, text: "Failed in round 35" } },
			{ result: { status: "running", round: 36 }, interrupted: true },
			{ result: { status: "passed", round: 36, text: "Passed", ms: 12 } },
		]);
	} finally {
		saver.unsubscribe();
		rmSync(dir, { recursive: true, force: true });
	}
});
