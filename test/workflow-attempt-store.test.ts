import { mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachWorkflowRunSaver, readSavedWorkflowRun } from "../src/run-store.ts";
import type { StepRun, Workflow, WorkflowEvent, WorkflowRunState } from "../src/shared/api.ts";
import type { WorkflowRun } from "../src/shared/engine.ts";
import { createTrace } from "../src/trace.ts";
import { totalRequests } from "../src/trace-ledger.ts";
import { initializeFactory, runSupervisedAgent, sumRequests } from "../src/factory/supervisor.ts";
import type { FactoryRunState } from "../src/shared/factory.ts";
import type { AgentStep } from "../src/shared/api.ts";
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

describe("factory request accounting", () => {
	let dir: string;
	beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "attempt-requests-")); });
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	/** Writes `count` sent requests into a fresh trace. Only a finished worker writes run_end. */
	function sendRequests(count: number, finished: boolean): string {
		const trace = createTrace(join(dir, "traces"), "worker");
		for (let i = 1; i <= count; i++) trace.write({ type: "request", request: i, messages: 1, chars: 1, newMessages: [] });
		if (finished) { trace.write({ type: "run_end", modelCalls: count }); trace.close({ modelCalls: count }); }
		return trace.dir;
	}
	const factory = (): FactoryRunState => ({ workspace: dir, servers: ["a", "b"], deadline: Date.now() + 1e6, maxAttempts: 5, goalHash: "g", requirements: [], requiredChecks: [], revision: "r", attempts: [], checks: [] });
	const step: AgentStep = { id: "fix", type: "agent", name: "Fix", agent: "fpga", task: "t", takeover: "default" };

	it("totals ten for a completed five-request worker plus an aborted five-request worker, in state, trace and saved run", async () => {
		const state = factory();
		const controller = new AbortController();
		const saved = { workflow: { id: "w", name: "W", task: "t", vars: {}, steps: [] } as Workflow, task: "t", folder: dir, server: "local" };
		let identityBeforeDispatch: string | undefined;
		let call = 0;
		const changes: (string | undefined)[] = [];
		const dispatch = async (_step: AgentStep, _task: string, hooks?: { onTrace(dir: string): void }) => {
			call++;
			const first = call === 1;
			// The worker announces its trace before its first request, so a kill cannot lose the path.
			const trace = createTrace(join(dir, "traces"), "worker-" + call);
			hooks?.onTrace(trace.dir);
			identityBeforeDispatch = state.attempts.at(-1)?.traceDir;
			trace.write({ type: "noop" });
			for (let i = 1; i <= 5; i++) trace.write({ type: "request", request: i, messages: 1, chars: 1, newMessages: [] });
			if (first) { trace.write({ type: "run_end", modelCalls: 5 }); return { ok: false, text: "failed", modelCalls: 5, agentContext: { traceDir: trace.dir } }; }
			controller.abort();
			throw new Error("aborted");
		};
		await expect(runSupervisedAgent(state, step, "fix", 1, ["a", "b"], "a", controller.signal, () => changes.push(state.attempts.at(-1)?.traceDir), dispatch)).rejects.toThrow();
		expect(state.attempts).toHaveLength(2);
		expect(identityBeforeDispatch).toBe(state.attempts[1]!.traceDir);
		expect(changes.filter(Boolean).length).toBeGreaterThan(0);
		expect(state.attempts.map(a => a.status)).toEqual(["failed", "interrupted"]);
		expect(state.attempts.map(a => a.modelCalls)).toEqual([5, 5]);
		expect(state.modelCalls).toBe(10);
		expect(state.requestsIncomplete).toBeUndefined();
		// Saved run state agrees with the traces.
		const store = emitter({ status: "stopped", steps: [], current: null, round: 1, log: [], factory: state } as WorkflowRunState);
		const saver = attachWorkflowRunSaver(dir, saved, store.run);
		saver.flush(); saver.unsubscribe();
		const reread = readSavedWorkflowRun(dir, store.run.id)!.state.factory!;
		expect(reread.modelCalls).toBe(10);
		expect(totalRequests(reread.attempts.map(a => ({ traceDir: a.traceDir }))).total).toBe(10);
	});

	it("recovers an interrupted attempt's requests on resume and never counts them twice", async () => {
		await writeFile(join(dir, "goal.json"), JSON.stringify({ requirements: [{ id: "r", text: "t", checks: ["sim"] }] }));
		const workflow: Workflow = { id: "f", name: "F", task: "t", vars: {}, factory: { version: 1, mode: "yolo", goal: "goal.json" }, steps: [step, { id: "sim", type: "command", name: "Sim", command: ["sim"] }] };
		const first = await initializeFactory(dir, workflow);
		first.attempts.push({ stepId: "fix", round: 1, strategy: "initial", fingerprint: "f", revision: first.revision, agent: "fpga", task: "t", configHash: "c", startedAt: "now", status: "running", traceDir: sendRequests(5, false) });
		const done = sendRequests(5, true);
		first.attempts.push({ stepId: "fix", round: 1, strategy: "focused retry", fingerprint: "g", revision: first.revision, agent: "fpga", task: "t", configHash: "c", startedAt: "now", status: "failed", modelCalls: 5, traceDir: done });
		const resumed = await initializeFactory(dir, workflow, JSON.parse(JSON.stringify(first)));
		expect(resumed.attempts.map(a => a.status)).toEqual(["interrupted", "failed"]);
		expect(resumed.modelCalls).toBe(10);
		const again = await initializeFactory(dir, workflow, JSON.parse(JSON.stringify(resumed)));
		expect(again.modelCalls).toBe(10);
		expect(again.requestsIncomplete).toBeUndefined();
	});

	it("flags the total incomplete when an attempt has neither trace nor saved count", () => {
		const state = factory();
		state.attempts.push({ stepId: "fix", round: 1, strategy: "initial", fingerprint: "f", revision: "r", agent: "fpga", task: "t", configHash: "c", startedAt: "now", status: "interrupted" });
		state.attempts.push({ stepId: "fix", round: 1, strategy: "focused retry", fingerprint: "g", revision: "r", agent: "fpga", task: "t", configHash: "c", startedAt: "now", status: "failed", traceDir: sendRequests(3, true) });
		sumRequests(state);
		expect(state.modelCalls).toBe(3);
		expect(state.requestsIncomplete).toBe(true);
	});
});

describe("REL3-A6 step 3: a reply-limit stop is not repeated by a fresh worker on the same model", () => {
	let dir: string;
	beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "attempt-replylimit-")); });
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const step: AgentStep = { id: "fix", type: "agent", name: "Fix", agent: "fpga", task: "t", takeover: "default" };
	const factory = (servers: string[]): FactoryRunState => ({ workspace: dir, servers, deadline: Date.now() + 1e6, maxAttempts: 5, goalHash: "g", requirements: [], requiredChecks: [], revision: "r", attempts: [], checks: [] });
	const stopped = { ok: false, text: "Stopped: 2 replies in a row reached the output limit before a usable answer.", stop: "reply_limit" as const, modelCalls: 2 };

	it("stops the ladder after one reply-limit attempt when no other model is configured", async () => {
		const state = factory(["a"]);
		const seen: (string | undefined)[] = [];
		const result = await runSupervisedAgent(state, step, "fix", 1, ["a"], "a", new AbortController().signal, () => {}, async (s) => { seen.push(s.server); return stopped; });
		expect(seen).toHaveLength(1);
		expect(result.ok).toBe(false);
		expect(result.text).toContain("output limit");
		expect(state.attempts.map(a => a.strategy)).toEqual(["initial"]);
	});

	it("moves straight to the configured alternate model as a separate attempt", async () => {
		const state = factory(["a", "b"]);
		const seen: (string | undefined)[] = [];
		const result = await runSupervisedAgent(state, step, "fix", 1, ["a", "b"], "a", new AbortController().signal, () => {}, async (s) => { seen.push(s.server); return seen.length === 1 ? stopped : { ok: true, text: "fixed", server: s.server }; });
		expect(seen).toEqual([undefined, "b"]);
		expect(result.ok).toBe(true);
		expect(state.attempts.map(a => a.strategy)).toEqual(["initial", "alternate model"]);
	});
});
