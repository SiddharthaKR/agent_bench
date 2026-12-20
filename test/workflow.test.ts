import { readFile, mkdtemp, mkdir, writeFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkflow, createEngine } from "../src/index.ts";
import { describe, expect, it, vi } from "vitest";
import { createWorkflowRun, fillPlaceholders, validateWorkflow } from "../src/workflow.ts";
import type { WorkflowDeps } from "../src/workflow.ts";
import type { Workflow, WorkflowStep } from "../src/shared/api.ts";
import type { WorkflowRun } from "../src/shared/engine.ts";
import type { ExecResult } from "../src/types.ts";
import { commandFailureEvidence, failureContext } from "../src/workflow-evidence.ts";

const agent: WorkflowStep = { id: "write", name: "Write", type: "agent", agent: "fpga", task: "{task}: {design}" };
const command: WorkflowStep = { id: "check", name: "Check", type: "command", command: ["tool", "{design}"] };
const workflow = (steps: WorkflowStep[] = [agent, command]): Workflow => ({ id: "test", name: "Test", task: "", vars: { design: "rtl.v" }, steps });
const result = (changes: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: "PASS", stderr: "", notFound: false, timedOut: false, ...changes });
const deps = (changes: Partial<WorkflowDeps> = {}): WorkflowDeps => ({ workspace: process.cwd(), exec: vi.fn(async () => result()), runAgent: vi.fn(async () => ({ ok: true, text: "Wrote it" })), ...changes });

function settle(run: WorkflowRun, action: () => void): Promise<void> {
	return new Promise((resolve) => {
		const unsubscribe = run.subscribe((event) => {
			if (event.type === "state" && event.state.status !== "running") {
				unsubscribe();
				resolve();
			}
		});
		action();
	});
}

describe("workflow", () => {
	it("inverts only completed semantic command failures when expectFailure is enabled", async () => {
		const expected = { ...command, expectFailure: true };
		for (const [execResult, status, message] of [
			[result({ code: 1, stdout: "assertion failed" }), "done", "Observed the expected reproducer failure"],
			[result({ code: 0, stdout: "ERROR: mismatch" }), "done", "Observed the expected reproducer failure"],
			[result({ code: 0, stdout: "PASS" }), "failed", "Expected the reproducer to fail, but it passed"],
		] as const) {
			const run = createWorkflowRun("r", workflow([expected]), "", deps({ exec: vi.fn(async () => execResult) }));
			await settle(run, () => run.start());
			expect(run.state.status).toBe(status);
			expect(run.state.steps[0]!.text).toContain(message);
		}
	});
	it("does not turn expected-failure infrastructure errors into passes", async () => {
		for (const execResult of [
			result({ code: null }),
			result({ code: null, timedOut: true }),
			result({ code: null, notFound: true }),
		]) {
			const run = createWorkflowRun("r", workflow([{ ...command, expectFailure: true }]), "", deps({ exec: vi.fn(async () => execResult) }));
			await settle(run, () => run.start());
			expect(run.state.status).toBe("failed");
		}
		const thrown = createWorkflowRun("r", workflow([{ ...command, expectFailure: true }]), "", deps({ exec: vi.fn(async () => { throw new Error("runner broke"); }) }));
		await settle(thrown, () => thrown.start());
		expect(thrown.state.status).toBe("failed");
		expect(thrown.state.steps[0]!.text).toContain("runner broke");

		const dir = await mkdtemp(join(tmpdir(), "wf-expect-missing-"));
		try {
			const missing = createWorkflowRun("r", workflow([{ ...command, command: undefined, projectCommand: "reproduce", expectFailure: true }]), "", deps({ workspace: dir }));
			await settle(missing, () => missing.start());
			expect(missing.state.status).toBe("failed");
			expect(missing.state.steps[0]!.text).toContain("Missing project.json");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
	it("validates expectFailure as a boolean", () => {
		const bad = workflow([{ ...command, expectFailure: "yes" } as unknown as WorkflowStep]);
		expect(validateWorkflow(bad)).toContain('Step "check" expectFailure must be true or false.');
	});
	it("finishes with disabled steps and still validates their jump targets", async () => {
		const d = deps();
		const w = workflow([{ ...agent, enabled: false, pause: true }, { ...command, enabled: false }]);
		expect(validateWorkflow(w)).toEqual([]);
		const run = createWorkflowRun("r", w, "", d);
		await settle(run, () => run.start());
		expect(run.state.status).toBe("done");
		expect(run.state.steps.map(s => [s.status, s.text])).toEqual([["skipped", "Skipped (disabled)"], ["skipped", "Skipped (disabled)"]]);
		expect(d.runAgent).not.toHaveBeenCalled();
		expect(d.exec).not.toHaveBeenCalled();
		w.steps[1]!.onFail = { goTo: "unknown", maxRounds: 2 };
		expect(validateWorkflow(w)).not.toEqual([]);
	});
	it("jumps over disabled parallel steps on retry", async () => {
		const seen: string[] = [];
		const d = deps({
			runAgent: async s => { seen.push(s.id); return { ok: true, text: "Ready" }; },
			exec: vi.fn().mockResolvedValueOnce(result({ code: 1 })).mockResolvedValueOnce(result()),
		});
		const w = workflow([
			{ ...agent, id: "off", enabled: false },
			{ ...agent, parallel: "gen" },
			{ ...agent, id: "other", parallel: "gen", pause: true, enabled: false },
			{ ...command, parallel: "gen", onFail: { goTo: "off", maxRounds: 2 } },
		]);
		const run = createWorkflowRun("r", w, "", d);
		await settle(run, () => run.start());
		expect(run.state.status).toBe("done");
		expect(seen).toEqual(["write", "write"]);
		expect(run.state.log.join("\n")).toContain("Going back to step 2, Write");
		expect(run.state.steps.map(s => s.status)).toEqual(["skipped", "passed", "skipped", "passed"]);
	});
	it("finishes after a pause point when only disabled steps follow", async () => {
		const run = createWorkflowRun("r", workflow([{ ...agent, pause: true }, { ...command, enabled: false }]), "", deps());
		await settle(run, () => run.start());
		expect(run.state.status).toBe("done");
	});
	it("does not let a disabled check decide an agent limit", async () => {
		const d = deps({ runAgent: async () => ({ ok: false, text: "Stopped", limit: "time" }) });
		const run = createWorkflowRun("r", workflow([agent, { ...command, enabled: false }]), "", d);
		await settle(run, () => run.start());
		expect(run.state.status).toBe("failed");
	});
	it("combines protection for only the current step and expands retry placeholders", async () => {
		const selected: (string[] | undefined)[] = [];
		const step = { ...agent, protect: ["{design}"], retry: { protect: ["{task}.v"] } };
		const w = { ...workflow([step, { ...agent, id: "other", protect: ["other.v"] }, { ...command, onFail: { goTo: "write", maxRounds: 2 } }]), protect: ["spec.md"] };
		const run = createWorkflowRun("r", w, "repair", deps({
			runAgent: async s => { selected.push(s.protect); return { ok: true, text: "Done" }; },
			exec: vi.fn().mockResolvedValueOnce(result({ stdout: "FAIL" })).mockResolvedValueOnce(result()),
		}));
		await settle(run, () => run.start());
		expect(selected).toEqual([["spec.md", "rtl.v"], ["spec.md", "other.v"], ["spec.md", "repair.v"], ["spec.md", "other.v"]]);
		expect(step.protect).toEqual(["{design}"]);
	});
	it("rejects blank protection in workflows, steps and retries", () => {
		for (const w of [{ ...workflow(), protect: [" "] }, workflow([{ ...agent, protect: [""] }]), workflow([{ ...agent, retry: { protect: ["\t"] } }])]) {
			expect(validateWorkflow(w).join(" ")).toContain("protection");
		}
	});
	it("fills retry task on later attempts and appends the failure report", async () => {
		const tasks: string[] = [];
		const step = { ...agent, retry: { task: "Repair {design} for {task}" } };
		const run = createWorkflowRun("r", workflow([step, { ...command, onFail: { goTo: "write", maxRounds: 2 } }]), "Build", deps({
			runAgent: async (_step, task) => { tasks.push(task); return { ok: true, text: "Attempt" }; },
			exec: vi.fn().mockResolvedValueOnce(result({ stdout: "FAIL arithmetic" })).mockResolvedValueOnce(result()),
		}));
		await settle(run, () => run.start());
		expect(tasks[0]).toBe("Build: rtl.v");
		expect(tasks[1]).toContain("Repair rtl.v for Build\n\nThe check");
		expect(tasks[1]).toContain("FAIL arithmetic");
		expect(tasks[1]).toContain("Earlier attempts:");
		expect(validateWorkflow(workflow([{ ...agent, retry: { task: " " } }]))).toContain('Step "write" needs a retry task.');
	});
	it.each([false, true])("applies time limit precedence through real adapters (engine: %s)", async (engine) => {
		const root = await mkdtemp(join(tmpdir(), "workflow-limits-"));
		vi.useFakeTimers();
		try {
			await mkdir(join(root, "agents", "fpga"), { recursive: true });
			await writeFile(join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Test", tools: ["read_file"], maxSeconds: 0.01, ipPins: false }));
			await writeFile(join(root, "agents", "fpga", "prompt.md"), "Work.");
			await writeFile(join(root, "config.json"), JSON.stringify({ servers: { local: { baseUrl: "http://fake/v1", model: "base", extra: { a: 1, b: 2 } } }, commands: { compile: [], simulate: [] } }));
			const bodies: Record<string, unknown>[] = [];
			const fetchFn: typeof fetch = async (_url, init) => {
				bodies.push(JSON.parse(String(init?.body)));
				await vi.advanceTimersByTimeAsync(40);
				return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Done" }, finish_reason: "stop" }] }));
			};
			for (const [stepSeconds, runSeconds, expected] of [[undefined, undefined, "failed"], [undefined, 1, "done"], [0.01, 1, "failed"], [1, 0.01, "done"]] as const) {
				const w = workflow([{ ...agent, task: "Work", maxSeconds: stepSeconds, extra: { b: 3 } }]);
				let status: string;
				if (engine) {
					const e = createEngine({ root, defaultFolder: root, fetchFn, maxSeconds: runSeconds });
					const run = await e.createWorkflowRun({ workflow: w, folder: root, task: "Work", server: "local" });
					await settle(run, () => run.start());
					status = run.state.status;
				} else status = (await runWorkflow({ root, folder: root, workflow: w, task: "Work", fetchFn, maxSeconds: runSeconds })).status;
				expect(status).toBe(expected);
			}
			expect(bodies.at(-1)).toMatchObject({ a: 1, b: 3 });
		} finally { vi.useRealTimers(); await rm(root, { recursive: true, force: true }); }
	});
	it("LM1: a worker on another model or server gets that identity's own loaded context, not the parent's", async () => {
		const root = await mkdtemp(join(tmpdir(), "workflow-lm1-"));
		try {
			await mkdir(join(root, "agents", "fpga"), { recursive: true });
			await writeFile(join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Test", tools: ["read_file"], ipPins: false }));
			await writeFile(join(root, "agents", "fpga", "prompt.md"), "Work.");
			await writeFile(join(root, "config.json"), JSON.stringify({ servers: {
				lms: { baseUrl: "http://127.0.0.1:1234/v1", model: "big" },
				other: { baseUrl: "http://127.0.0.1:1234/v1", model: "remote-small" },
			}, commands: { compile: [], simulate: [] } }));
			const loaded = [
				{ id: "big", state: "loaded", loaded_context_length: 32768 },
				{ id: "small", state: "loaded", loaded_context_length: 4096 },
				{ id: "remote-small", state: "loaded", loaded_context_length: 8192 },
			];
			const fetchFn: typeof fetch = async (url) => String(url).endsWith("/api/v0/models")
				? new Response(JSON.stringify({ data: loaded }))
				: new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Done" }, finish_reason: "stop" }] }));
			const e = createEngine({ root, defaultFolder: root, fetchFn });
			const steps: WorkflowStep[] = [{ ...agent, id: "a", task: "Work" }, { ...agent, id: "b", task: "Work", model: "small" }, { ...agent, id: "c", task: "Work", server: "other" }];
			const run = await e.createWorkflowRun({ workflow: workflow(steps), folder: root, task: "Work", server: "lms" });
			await settle(run, () => run.start());
			const { readdirSync, readFileSync } = await import("node:fs");
			const summaries = readdirSync(join(root, "runs")).filter((d) => /^\d{8}-/.test(d)).map((d) => JSON.parse(readFileSync(join(root, "runs", d, "summary.json"), "utf8")));
			const contexts = summaries.sort((x, y) => String(x.startedAt ?? x.started).localeCompare(String(y.startedAt ?? y.started))).map((x) => [x.model, x.contextTokens]);
			expect(contexts).toEqual(expect.arrayContaining([["big", 32768], ["small", 4096], ["remote-small", 8192]]));
		} finally { await rm(root, { recursive: true, force: true }); }
	});

	it.each(["time", "turns"] as const)("lets checks decide after the %s limit", async (limit) => {
		const d = deps({ runAgent: async () => ({ ok: false, text: "Stopped", limit }) });
		const run = createWorkflowRun("r", workflow(), "", d);
		await settle(run, () => run.start());
		expect(run.state.status).toBe("done");
		expect(run.state.log).toContain("Stopped at the time limit; the checks decide.");
		const alone = createWorkflowRun("r", workflow([agent]), "", d);
		await settle(alone, () => alone.start());
		expect(alone.state.status).toBe("failed");
	});

	it("REL3-A6 step 4: a time-limited worker with declared outputs runs the checks only when it saved a change", async () => {
		const dir = await mkdtemp(join(tmpdir(), "wf-timeout-outputs-"));
		try {
			const owner: WorkflowStep = { ...agent, outputs: [{ name: "rtl", kind: "hdl_source", path: "rtl.v" }] };
			const cases = [
				{ label: "no edit", edit: undefined, check: result(), status: "failed", checks: 0 },
				{ label: "useful partial edit", edit: "module m; endmodule // fixed\n", check: result(), status: "done", checks: 1 },
				{ label: "broken edit", edit: "module m;\n", check: result({ code: 1, stdout: "FAIL syntax" }), status: "failed", checks: 1 },
			] as const;
			for (const c of cases) {
				await writeFile(join(dir, "rtl.v"), "module m; endmodule\n");
				const exec = vi.fn(async () => c.check);
				const run = createWorkflowRun("r", workflow([owner, command]), "", deps({ workspace: dir, exec, runAgent: async () => {
					if (c.edit) await writeFile(join(dir, "rtl.v"), c.edit);
					return { ok: false, text: "Stopped", limit: "time" };
				} }));
				await settle(run, () => run.start());
				expect(run.state.status, c.label).toBe(c.status);
				expect(exec.mock.calls.length, c.label).toBe(c.checks);
				const worker = run.state.steps.find((s) => s.stepId === "write")!;
				// The worker is never shown as a plain success after a time limit.
				expect(worker.text, c.label).toMatch(/^Timed out/);
				if (!c.edit) expect(worker.status, c.label).toBe("failed");
			}
		} finally { await rm(dir, { recursive: true, force: true }); }
	});

	// REL3-A6 V1/V2: a missing simulator or Vivado says nothing about the design or the bench, so no worker is sent back.
	it("REL3-A6: an unavailable tool stops the run instead of retrying the worker", async () => {
		const calls: string[] = [];
		const exec = vi.fn().mockResolvedValueOnce(result({ code: 1, stdout: "FAIL: UNAVAILABLE: could not run iverilog: spawn iverilog ENOENT" })).mockResolvedValue(result());
		const run = createWorkflowRun("r", workflow([agent, { ...command, onFail: { goTo: "write", maxRounds: 3 } }]), "", deps({
			exec, runAgent: async (s) => { calls.push(s.id); return { ok: true, text: "Done" }; },
		}));
		await settle(run, () => run.start());
		expect(run.state.status).toBe("failed");
		expect(calls).toEqual(["write"]);
		expect(exec).toHaveBeenCalledTimes(1);
		expect(run.state.log.join("\n")).toMatch(/unavailable/i);
		// An ordinary failure still goes back to the worker within its bound.
		const again: string[] = [];
		const retry = createWorkflowRun("r", workflow([agent, { ...command, onFail: { goTo: "write", maxRounds: 3 } }]), "", deps({
			exec: vi.fn().mockResolvedValueOnce(result({ code: 1, stdout: "FAIL: full expected 0 observed 1" })).mockResolvedValue(result()),
			runAgent: async (s) => { again.push(s.id); return { ok: true, text: "Done" }; },
		}));
		await settle(retry, () => retry.start());
		expect(again).toEqual(["write", "write"]);
		expect(retry.state.status).toBe("done");
	});

	it("uses retry settings only after that agent has already run", async () => {
		const settings: WorkflowStep[] = [];
		const step = { ...agent, model: "first", temperature: 0.8, maxTurns: 4, maxSeconds: 5, extra: { a: 1, b: 2 }, retry: { model: "second", temperature: 0, maxTurns: 8, maxSeconds: 9, extra: { b: 3 } } };
		const run = createWorkflowRun("r", workflow([step, { ...command, onFail: { goTo: "write", maxRounds: 3 } }]), "", deps({
			runAgent: async (s) => { settings.push(s); return { ok: true, text: "Done" }; },
			exec: vi.fn().mockResolvedValueOnce(result({ stdout: "FAIL" })).mockResolvedValueOnce(result({ stdout: "FAIL" })).mockResolvedValueOnce(result()),
		}));
		await settle(run, () => run.start());
		expect(settings[0]).toEqual(step);
		// The alternate model waits for a repeated failure; the other retry settings apply to every retry.
		expect(settings[1]).toMatchObject({ model: "first", temperature: 0, maxTurns: 8, maxSeconds: 9, extra: { a: 1, b: 3 } });
		expect(settings[2]).toMatchObject({ model: "second", temperature: 0, maxTurns: 8, maxSeconds: 9, extra: { a: 1, b: 3 } });
		expect(step.extra).toEqual({ a: 1, b: 2 });
	});

	it("validates step and retry limits", () => {
		for (const value of [0, -1, NaN, Infinity]) {
			for (const settings of [{ maxSeconds: value }, { retry: { maxSeconds: value } }, { retry: { maxTurns: value } }]) {
				expect(validateWorkflow(workflow([{ ...agent, ...settings }]))).not.toEqual([]);
			}
		}
		for (const temperature of [-1, 3, NaN]) expect(validateWorkflow(workflow([{ ...agent, retry: { temperature } }]))).not.toEqual([]);
		expect(validateWorkflow(workflow([{ ...agent, maxSeconds: 0.5, retry: { temperature: 0, maxTurns: 1, maxSeconds: 0.1 } }]))).toEqual([]);
	});

	it("includes hints beyond the displayed ten failure lines in retry context", async () => {
		const tasks: string[] = [];
		const lines = [...Array.from({ length: 10 }, () => "FAIL other"), "FAIL a got x wanted 1", "FAIL b got 1 wanted 2", "FAIL c got 2 wanted 3"];
		const run = createWorkflowRun("r", workflow([agent, { ...command, onFail: { goTo: "write", maxRounds: 2 } }]), "", deps({
			runAgent: async (_s, task) => { tasks.push(task); return { ok: true, text: "Done" }; },
			exec: async () => result({ stdout: lines.join("\n") }),
		}));
		await settle(run, () => run.start());
		expect(tasks[1]).toContain("output is late");
		expect(tasks[1]).toContain("Hint: x means");
	});
	it("fills every known placeholder literally and preserves unknown ones", () => {
		expect(fillPlaceholders("{a} {a} {missing} {toString}", { a: "$&" })).toBe("$& $& {missing} {toString}");
	});

	it("reports every validation problem", () => {
		expect(validateWorkflow(workflow([]))).toHaveLength(1);
		const problems = validateWorkflow(workflow([
			{ ...agent, name: " ", agent: "", task: " ", onFail: { goTo: "later", maxRounds: 0 } },
			{ ...command, id: "write", command: [] },
		]));
		expect(problems).toHaveLength(7);
		expect(problems.every((p) => p.endsWith("."))).toBe(true);
		expect(validateWorkflow(workflow([{ ...command, onFail: { goTo: "check", maxRounds: 1 } }]))).toEqual([]);
		expect(validateWorkflow(workflow([{ ...command, command: [" "] }]))).toHaveLength(1);
	});

	it("runs in order with filled arguments, progress and fresh state", async () => {
		const d = deps({ runAgent: vi.fn(async (_step, task, _signal, onLine) => { onLine(task); return { ok: true, text: "x".repeat(700) }; }) });
		const run = createWorkflowRun("run", workflow(), "Build", d);
		expect(run.state).toEqual({ status: "idle", round: 0, current: null, steps: [], log: [] });
		await settle(run, () => run.start());
		expect(run.state.status).toBe("done");
		expect(run.state.steps.map((s) => s.status)).toEqual(["passed", "passed"]);
		expect(run.state.steps[0]?.text).toHaveLength(600);
		expect(d.exec).toHaveBeenCalledWith("tool", ["rtl.v"], expect.objectContaining({ cwd: process.cwd(), timeoutMs: 120000, signal: expect.any(AbortSignal) }));
		expect(run.events).toContainEqual({ type: "line", stepId: "write", text: "Build: rtl.v" });
		expect(run.state.log).toContain("Round 1: all steps passed.");
	});

	it.each([
		[result({ code: 2, stdout: "bad exit" }), "bad exit"],
		[result({ stdout: "PASS\nFAIL: wrong" }), "FAIL: wrong\n(1 more lines not shown)"],
		[result({ notFound: true }), "The program \"tool\" is not installed on this machine."],
		[result({ timedOut: true }), "Timed out after 7 s."],
		[result({ stdout: "FAILED check\nERROR check\nMISMATCH check" }), "FAILED check\nERROR check\nMISMATCH check"],
	])("fails commands from their actual results", async (output, text) => {
		const run = createWorkflowRun("r", workflow([{ ...command, timeoutSec: 7 }]), "", deps({ exec: async () => output }));
		await settle(run, () => run.start());
		expect(run.state.status).toBe("failed");
		expect(run.state.current).toBe("check");
		expect(run.state.steps[0]?.text).toBe(text);
	});

	it("matches whole words and limits output", async () => {
		const d = deps({ exec: vi.fn().mockResolvedValueOnce(result({ stdout: "0 errors\nbypass\n1\n2\n3\n4" })).mockResolvedValueOnce(result({ code: 1, stdout: Array.from({ length: 12 }, (_, i) => `FAIL ${i}`).join("\n"), stderr: "extra" })) });
		const run = createWorkflowRun("r", workflow([command, { ...command, id: "other" }]), "", d);
		await settle(run, () => run.start());
		expect(run.state.steps[0]?.text).toBe("bypass\n1\n2\n3\n4");
		expect(run.state.steps[1]?.text).toBe(Array.from({ length: 10 }, (_, i) => `FAIL ${i}`).join("\n") + "\n(3 more lines not shown)");
	});

	it("retries with failure context and all attempts until maxRounds", async () => {
		const tasks: string[] = [];
		const run = createWorkflowRun("r", workflow([agent, { ...command, onFail: { goTo: "write", maxRounds: 3 } }]), "Build", deps({
			runAgent: async (_s, task) => { tasks.push(task); return { ok: true, text: `Attempt ${tasks.length}\nDetails` }; },
			exec: async () => result({ stdout: "FAIL wrong" }),
		}));
		await settle(run, () => run.start());
		expect(run.state.status).toBe("failed");
		expect(run.state.round).toBe(3);
		expect(tasks[1]).toContain("Build: rtl.v\n\nThe check \"Check\" failed in round 1:\nFAIL wrong\n\nEarlier attempts:\n- round 1: Attempt 1 -> Check failed");
		expect(tasks[1]).toContain("make the smallest change");
		expect(tasks[2]).toContain("- round 1: Attempt 1 -> Check failed\n- round 2: Attempt 2 -> Check failed");
	});

	it("keeps once steps across retries without pausing again", async () => {
		const d = deps({ exec: vi.fn().mockResolvedValueOnce(result({ code: 1 })).mockResolvedValueOnce(result({ code: 1 })).mockResolvedValueOnce(result()) });
		const run = createWorkflowRun("r", workflow([{ ...agent, once: true, pause: true }, { ...command, onFail: { goTo: "write", maxRounds: 3 } }]), "", d);
		await settle(run, () => run.start());
		expect(run.state.status).toBe("paused");
		expect(run.state.current).toBe("check");
		run.start();
		expect(run.state.status).toBe("paused");
		await settle(run, () => run.resume());
		expect(run.state.status).toBe("done");
		expect(d.runAgent).toHaveBeenCalledTimes(1);
		expect(run.state.steps[0]).toMatchObject({ status: "kept", round: 3, text: "Kept from round 1." });
	});

	it("resumes at a chosen step without failure context", async () => {
		const d = deps({ exec: vi.fn().mockResolvedValueOnce(result({ code: 1 })).mockResolvedValueOnce(result()) });
		const run = createWorkflowRun("r", workflow(), "Build", d);
		await settle(run, () => run.start());
		await settle(run, () => run.resume("write"));
		expect(run.state.status).toBe("done");
		expect(run.state.round).toBe(1);
		expect(d.runAgent).toHaveBeenLastCalledWith(agent, "Build: rtl.v", expect.any(AbortSignal), expect.any(Function));
	});

	it("aborts running work and ignores late results and lines", async () => {
		let finish!: (value: { ok: boolean; text: string }) => void;
		let signal!: AbortSignal;
		let line!: (text: string) => void;
		const run = createWorkflowRun("r", workflow(), "", deps({ runAgent: async (_s, _t, s, onLine) => { signal = s; line = onLine; return new Promise((resolve) => { finish = resolve; }); } }));
		run.start();
		run.start();
		run.stop();
		expect(signal.aborted).toBe(true);
		expect(run.state.steps[0]?.status).toBe("waiting");
		const before = run.events.length;
		line("late");
		finish({ ok: true, text: "late" });
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.events).toHaveLength(before);
		expect(run.state.status).toBe("stopped");
	});

	it("reports exceptions and agents that cannot finish as failures", async () => {
		for (const d of [deps({ exec: async () => { throw new Error("Command broke"); } }), deps({ runAgent: async () => { throw new Error("Agent broke"); } }), deps({ runAgent: async () => ({ ok: false, text: "Limit reached" }) })]) {
			const run = createWorkflowRun("r", workflow(), "", d);
			await settle(run, () => run.start());
			expect(run.state.status).toBe("failed");
			expect(run.state.steps.find((s) => s.status === "failed")?.text).toMatch(/broke|Limit reached/);
		}
	});

	it("resumes stopped commands with a fresh signal and ignores the old completion", async () => {
		let finish!: (value: ExecResult) => void;
		const signals: AbortSignal[] = [];
		let began!: () => void;
		const started = new Promise<void>((resolve) => { began = resolve; });
		const run = createWorkflowRun("r", workflow([command]), "", deps({ exec: async (_program, _args, options) => {
			if (options.signal) signals.push(options.signal);
			if (signals.length === 1) {
				began();
				return new Promise((resolve) => { finish = resolve; });
			}
			return result({ stdout: "Recovered" });
		} }));
		run.start();
		await started;
		run.stop();
		await settle(run, () => run.resume("unknown"));
		expect(signals[0]?.aborted).toBe(true);
		expect(signals[1]?.aborted).toBe(false);
		expect(signals[1]).not.toBe(signals[0]);
		finish(result({ code: 1, stdout: "FAIL late" }));
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.state.status).toBe("done");
		expect(run.state.steps[0]?.text).toBe("Recovered");
	});

	it("summarizes empty output and trims long lines", async () => {
		const run = createWorkflowRun("r", workflow([command, { ...command, id: "long", pause: true }]), "", deps({ exec: vi.fn().mockResolvedValueOnce(result({ stdout: "\n \n" })).mockResolvedValueOnce(result({ stdout: "a".repeat(250) })) }));
		await settle(run, () => run.start());
		expect(run.state.status).toBe("done");
		expect(run.state.steps[0]?.text).toBe("Finished with no output.");
		expect(run.state.steps[1]?.text).toBe("a".repeat(200));
	});

	it("logs invalid workflows and isolates state, events and listeners", async () => {
		const invalid = createWorkflowRun("r", workflow([]), "", deps());
		await settle(invalid, () => invalid.start());
		expect(invalid.state.status).toBe("failed");
		expect(invalid.state.log).toEqual(validateWorkflow(workflow([])));
		const run = createWorkflowRun("r", workflow(), "", deps());
		run.subscribe(() => { throw new Error("Listener broke"); });
		run.subscribe((event) => { if (event.type === "state") event.state.log.push("mutated"); });
		const listener = vi.fn();
		const unsubscribe = run.subscribe(listener);
		unsubscribe();
		await settle(run, () => run.start());
		const copy = run.state;
		copy.steps[0]!.text = "mutated";
		copy.log.push("mutated");
		for (const event of run.events) if (event.type === "state") event.state.log.push("mutated");
		expect(run.state.status).toBe("done");
		expect(run.state.steps[0]?.text).toBe("Wrote it");
		expect(run.state.log).not.toContain("mutated");
		expect(listener).not.toHaveBeenCalled();
	});

	it("ships a valid FPGA workflow", async () => {
		const shipped = JSON.parse(await readFile(new URL("../workflows/fpga-block.json", import.meta.url), "utf8")) as Workflow;
		expect(validateWorkflow(shipped)).toEqual([]);
	});
});

it("uses reported Vivado and XSim locations and leaves finish lines and external files unlinked", async () => {
	const dir = await mkdtemp(join(tmpdir(), "workflow-location-"));
	try {
		await writeFile(join(dir, "test bench.sv"), "module tb;\ninitial $finish;\nendmodule\n");
		const synthesis = `ERROR: [Synth 8-1] Invalid code [${join(dir, "test bench.sv")}:2]`;
		expect(await commandFailureEvidence(dir, [synthesis], synthesis)).toMatchObject({ source: { path: "test bench.sv", line: 2 } });
		const assertion = "Failure: expected 1 got 0";
		const location = "Time: 5 ns  Iteration: 0  Process: /tb  File: test bench.sv  Line: 2";
		expect(await commandFailureEvidence(dir, [assertion, location], assertion)).toMatchObject({ source: { path: "test bench.sv", line: 2 } });
		const mismatch = "FAIL beat 4: got last=0 exp last=1";
		expect(await commandFailureEvidence(dir, [mismatch, "$finish called at time : 10 ns : File test bench.sv Line 2"], mismatch)).toEqual({ message: mismatch });
		const external = "../outside.sv:2: syntax error";
		expect(await commandFailureEvidence(dir, [external], external)).toEqual({ message: external });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it.each(["answer", "stop"])("handles workflow questions and excludes waiting time: %s", async (action) => {
	const run = createWorkflowRun("r", workflow([agent]), "Work", deps({
		interactiveQuestions: true,
		runAgent: async (_step, _task, _signal, _line, ask) => {
			const answer = await ask!({ question: "Latency?", assumption: "One cycle." });
			return { ok: true, text: answer ?? "Stopped" };
		},
	}));
	const done = new Promise<void>((resolve) => run.subscribe((event) => {
		if (event.type === "state" && ["done", "stopped"].includes(event.state.status)) resolve();
	}));
	run.start();
	expect(run.state.status).toBe("waiting");
	const question = run.events.find((event) => event.type === "question");
	if (question?.type !== "question") throw new Error("Missing question");
	const started = Date.now();
	await new Promise((resolve) => setTimeout(resolve, 50));
	if (action === "stop") run.stop();
	else {
		expect(run.answer!("stale", "No")).toBe(false);
		expect(run.answer!(question.id, "Use your assumption.")).toBe(true);
		expect(run.answer!(question.id, "Duplicate")).toBe(false);
	}
	await done;
	if (action === "answer") {
		expect(run.state.steps[0]!.text).toBe("Use your assumption.");
		expect(run.state.steps[0]!.ms).toBeLessThan(Date.now() - started - 20);
	} else expect(run.state.status).toBe("stopped");
});

it("preserves the new question when a waiting workflow is stopped and resumed immediately", async () => {
	let restarted = false;
	let count = 0;
	const run = createWorkflowRun("r", workflow([agent]), "Work", deps({ interactiveQuestions: true,
		runAgent: async (_step, _task, _signal, _line, ask) => ({ ok: true, text: await ask!({ question: `Question ${++count}?` }) ?? "Stopped" }),
	}));
	run.subscribe((event) => {
		if (event.type === "state" && event.state.status === "waiting" && !restarted) {
			restarted = true;
			run.stop();
			run.resume();
		}
	});
	run.start();
	await new Promise((resolve) => setTimeout(resolve, 0));
	const question = run.events.find((event) => event.type === "question" && event.question === "Question 2?");
	if (question?.type !== "question") throw new Error("Missing resumed question");
	expect(run.state.status).toBe("waiting");
	const accepted = run.answer!(question.id, "Answer two.");
	if (!accepted) run.stop();
	expect(accepted).toBe(true);
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(run.state.status).toBe("done");
});

describe("partial workflow runs", () => {
	const s1: WorkflowStep = { id: "s1", name: "Step 1", type: "command", command: ["cmd1"] };
	const s2: WorkflowStep = { id: "s2", name: "Step 2", type: "command", command: ["cmd2"] };
	const s3: WorkflowStep = { id: "s3", name: "Step 3", type: "command", command: ["cmd3"] };
	const three = (steps: WorkflowStep[] = [s1, s2, s3]): Workflow => ({ id: "part", name: "Part", task: "", vars: {}, steps });

	it("skips steps before fromStep (by id or 1-based index) and stops at toStep with stoppedAtStep", async () => {
		const ran: string[] = [];
		const d = deps({ exec: vi.fn(async (prog) => { ran.push(prog); return result(); }) });
		const runById = createWorkflowRun("r1", three(), "", d, { fromStep: "s2", toStep: "s2" });
		await settle(runById, () => runById.start());
		expect(ran).toEqual(["cmd2"]);
		expect(runById.state.steps.map((s) => s.status)).toEqual(["skipped", "passed", "waiting"]);
		expect(runById.state.status).toBe("stopped");
		expect(runById.state.stoppedAtStep).toBe(2);
		expect(runById.state.log.join("\n")).toContain("Stopped at step 2");

		ran.length = 0;
		const runByIndex = createWorkflowRun("r2", three(), "", d, { fromStep: 2, toStep: 3 });
		await settle(runByIndex, () => runByIndex.start());
		expect(ran).toEqual(["cmd2", "cmd3"]);
		expect(runByIndex.state.steps.map((s) => s.status)).toEqual(["skipped", "passed", "passed"]);
		expect(runByIndex.state.status).toBe("done");
	});

	it("runs an onFail loop inside the range and allows jumping before fromStep", async () => {
		const ran: string[] = [];
		let failOnce = true;
		const d = deps({
			exec: vi.fn(async (prog) => {
				ran.push(prog);
				if (prog === "cmd2" && failOnce) { failOnce = false; return result({ stdout: "FAIL" }); }
				return result();
			}),
		});
		const w = three([s1, { ...s2, onFail: { goTo: "s1", maxRounds: 2 } }, s3]);
		const run = createWorkflowRun("r3", w, "", d, { fromStep: 2, toStep: 2 });
		await settle(run, () => run.start());
		expect(ran).toEqual(["cmd2", "cmd1", "cmd2"]);
		expect(run.state.status).toBe("stopped");
		expect(run.state.stoppedAtStep).toBe(2);
	});

	// REL3-H2: a scoped request never runs a step outside its approved range, even to repair.
	it("never jumps before fromStep in a strict range", async () => {
		const ran: string[] = [];
		const d = deps({ exec: vi.fn(async (prog) => { ran.push(prog); return prog === "cmd2" ? result({ stdout: "FAIL" }) : result(); }) });
		const w = three([s1, { ...s2, onFail: { goTo: "s1", maxRounds: 2 } }, s3]);
		const run = createWorkflowRun("r4", w, "", d, { fromStep: 2, toStep: 3, strict: true });
		await settle(run, () => run.start());
		expect(ran).toEqual(["cmd2"]);
		expect(run.state.status).toBe("failed");
		expect(run.state.log.join("\n")).toMatch(/would go back to Step 1, outside the approved steps/);
	});

	// REL3-H3: a pause from chat waits for the working step, is idempotent, and resuming clears an earlier boundary stop.
	it("pauses after the working step on request and resumes without repeating it", async () => {
		const ran: string[] = [];
		let release!: () => void;
		const d = deps({ exec: vi.fn(async (prog) => { ran.push(prog); if (prog === "cmd1") await new Promise<void>((r) => { release = r; }); return result(); }) });
		const run = createWorkflowRun("r5", three(), "", d, { toStep: 2 });
		run.start();
		await vi.waitFor(() => expect(ran).toEqual(["cmd1"]));
		expect(run.requestPause!()).toBe(true);
		expect(run.requestPause!()).toBe(true);
		expect(run.state.log.filter((l) => l.startsWith("Pause requested"))).toHaveLength(1);
		release();
		await vi.waitFor(() => expect(run.state.status).toBe("paused"));
		expect(run.state.steps.map((s) => s.status)).toEqual(["passed", "waiting", "waiting"]);
		expect(run.state.log.at(-1)).toBe("Paused after step 1, Step 1, as you asked.");
		await settle(run, () => run.resume());
		expect(ran).toEqual(["cmd1", "cmd2"]);
		expect(run.state.status).toBe("stopped");
		expect(run.state.stoppedAtStep).toBe(2);
		expect(run.requestPause!()).toBe(false);
		// Resumed, then cancelled: the old boundary must not make the cancelled run look continuable.
		run.resume("s2");
		run.stop();
		expect(run.state.status).toBe("stopped");
		expect(run.state.stoppedAtStep).toBeUndefined();
	});

	it("rejects invalid fromStep or toStep values", () => {
		for (const bad of [{ fromStep: "missing" }, { toStep: "missing" }, { fromStep: 0 }, { toStep: 4 }, { fromStep: 3, toStep: 1 }]) {
			expect(() => createWorkflowRun("r", three(), "", deps(), bad)).toThrow();
		}
	});
});

describe("per-step model server", () => {
	it("calls the step's configured server (with its seconds, maxTokens, contextTokens) and falls back to the run's server when unset", async () => {
		const root = await mkdtemp(join(tmpdir(), "workflow-server-"));
		try {
			await mkdir(join(root, "agents", "fpga"), { recursive: true });
			await writeFile(join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Test", tools: ["read_file"] }));
			await writeFile(join(root, "agents", "fpga", "prompt.md"), "Work.");
			await writeFile(join(root, "config.json"), JSON.stringify({
				servers: {
					local: { baseUrl: "http://run-server/v1", model: "run-model", maxTokens: 111, contextTokens: 4096 },
					fast: { baseUrl: "http://step-server/v1", model: "step-model", maxTokens: 222, contextTokens: 8192, seconds: 60 },
				},
				commands: { compile: [], simulate: [] },
			}));
			const calls: { url: string; body: Record<string, unknown> }[] = [];
			const fetchFn: typeof fetch = async (url, init) => {
				calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
				return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Done" }, finish_reason: "stop" }] }));
			};
			const w = workflow([
				{ id: "s1", name: "With server", type: "agent", agent: "fpga", server: "fast", task: "First" },
				{ id: "s2", name: "Default server", type: "agent", agent: "fpga", task: "Second" },
			]);
			const e = createEngine({ root, defaultFolder: root, fetchFn });
			const run = await e.createWorkflowRun({ workflow: w, folder: root, task: "Go", server: "local" });
			await settle(run, () => run.start());
			expect(run.state.status).toBe("done");
			expect(calls).toHaveLength(2);
			expect(calls[0]!.url).toContain("http://step-server/v1");
			expect(calls[0]!.body).toMatchObject({ model: "step-model", max_tokens: 222 });
			expect(calls[1]!.url).toContain("http://run-server/v1");
			expect(calls[1]!.body).toMatchObject({ model: "run-model", max_tokens: 111 });
			expect(run.state.steps[0]).toMatchObject({ server: "fast", model: "step-model" });
			expect(run.state.steps[1]).toMatchObject({ server: "local", model: "run-model" });

			const runsDir = join(root, "runs");
			const traceDirs = await (await import("node:fs/promises")).readdir(runsDir);
			expect(traceDirs.length).toBeGreaterThanOrEqual(2);
			const summaries = await Promise.all(traceDirs.map(async (d) => JSON.parse(await readFile(join(runsDir, d, "summary.json"), "utf8"))));
			expect(summaries.map((s) => s.server).sort()).toEqual(["fast", "local"]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("reports an unknown server in validateWorkflow before the run starts", () => {
		const w = workflow([
			{ id: "s1", name: "Bad agent", type: "agent", agent: "fpga", server: "missing", task: "Work" },
			{ id: "s2", name: "Bad judge", type: "judge", server: "also-missing" },
		]);
		const problems = validateWorkflow(w, ["local", "fast"]);
		expect(problems).toHaveLength(2);
		expect(problems[0]).toContain("missing");
		expect(problems[1]).toContain("also-missing");
		expect(validateWorkflow(workflow([{ ...agent, server: "fast" }]), ["local", "fast"])).toEqual([]);
	});
});

describe("command step failure detection", () => {
	it("passes on zero-count summary lines and fails on real failure diagnostics with exit 0", async () => {
		for (const stdout of ["Error count: 0", "0 errors, 0 failures, 0 mismatches", "Mismatches: 0"]) {
			const d = deps({
				exec: async () => ({ code: 0, stdout, stderr: "", timedOut: false, notFound: false }),
			});
			const run = createWorkflowRun("r-ok", workflow([{ id: "s1", name: "Sim", type: "command", command: ["sim"] }]), "", d);
			await settle(run, () => run.start());
			expect(run.state.status, stdout).toBe("done");
		}
		for (const stdout of ["FAIL", "ERROR: bad", "Mismatches: 3", "Errors: 0, Mismatches: 2"]) {
			const d = deps({
				exec: async () => ({ code: 0, stdout, stderr: "", timedOut: false, notFound: false }),
			});
			const run = createWorkflowRun("r-fail", workflow([{ id: "s1", name: "Sim", type: "command", command: ["sim"] }]), "", d);
			await settle(run, () => run.start());
			expect(run.state.status, stdout).toBe("failed");
		}
	});
});

describe("projectCommand steps (C1)", () => {
	it("uses the process verdict for an explicitly configured project command", async () => {
		const ws = await mkdtemp(join(tmpdir(), "wf-projcmd-exit-"));
		try {
			await writeFile(join(ws, "project.json"), JSON.stringify({
				commands: { sim: { run: "run-simulator", exitCodeOnly: true } },
			}));
			const w = workflow([{ id: "sim", name: "Simulate", type: "command", projectCommand: "sim" }]);
			for (const code of [0, 1]) {
				const run = createWorkflowRun("r-sim", w, "", deps({
					workspace: ws,
					exec: async () => ({
						code,
						stdout: code === 0 ? '{"first_failures":[],"failed":[]}' : "FAIL: final beat missing TLAST",
						stderr: "",
						timedOut: false,
						notFound: false,
					}),
				}));
				await settle(run, () => run.start());
				expect(run.state.status).toBe(code === 0 ? "done" : "failed");
				if (code !== 0) expect(run.state.steps[0]!.text).toContain("missing TLAST");
			}
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});

	it("validates projectCommand vs command", () => {
		expect(validateWorkflow(workflow([{ id: "s1", name: "Sim", type: "command", projectCommand: "sim" }]))).toEqual([]);
		const both = validateWorkflow(workflow([{ id: "s1", name: "Both", type: "command", command: ["echo"], projectCommand: "sim" }]));
		expect(both).toHaveLength(1);
		expect(both[0]).toContain("both");
		const neither = validateWorkflow(workflow([{ id: "s1", name: "Empty", type: "command", projectCommand: "  " }]));
		expect(neither).toHaveLength(1);
		expect(neither[0]).toContain("needs a command");
	});

	it("resolves project.json command, preserves timeout and onFail", async () => {
		const ws = await mkdtemp(join(tmpdir(), "wf-projcmd-"));
		try {
			await writeFile(join(ws, "project.json"), JSON.stringify({
				commands: {
					csim: { run: "vitis_hls -f csim.tcl", seconds: 420 },
					csynth: "vitis_hls -f csynth.tcl",
				},
			}), "utf8");
			const calls: { cmd: string; args: string[]; timeoutMs: number }[] = [];
			let agentRuns = 0;
			const d = deps({
				workspace: ws,
				runAgent: async () => {
					agentRuns++;
					return { ok: true, text: `Agent round ${agentRuns}` };
				},
				exec: async (cmd, args, opts) => {
					calls.push({ cmd, args, timeoutMs: opts.timeoutMs });
					if (calls.length === 1) return { code: 1, stdout: "FAIL: csim mismatch", stderr: "", timedOut: false, notFound: false };
					return { code: 0, stdout: "PASS", stderr: "", timedOut: false, notFound: false };
				},
			});
			const w = workflow([
				{ id: "k", name: "Kernel", type: "agent", agent: "fpga", task: "Fix" },
				{ id: "s1", name: "C sim", type: "command", projectCommand: "csim", onFail: { goTo: "k", maxRounds: 2 } },
				{ id: "s2", name: "C synth", type: "command", projectCommand: "csynth", timeoutSec: 90 },
			]);
			const run = createWorkflowRun("r-proj", w, "Go", d);
			await settle(run, () => run.start());
			expect(run.state.status).toBe("done");
			expect(run.state.round).toBe(2);
			expect(calls).toHaveLength(3);
			expect(calls[0]!.args.at(-1)).toBe("vitis_hls -f csim.tcl");
			expect(calls[0]!.timeoutMs).toBe(420_000);
			expect(calls[2]!.args.at(-1)).toBe("vitis_hls -f csynth.tcl");
			expect(calls[2]!.timeoutMs).toBe(90_000);
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});

	it("fails cleanly when project.json or the named command is missing", async () => {
		const ws = await mkdtemp(join(tmpdir(), "wf-projcmd-missing-"));
		try {
			const runMissingFile = createWorkflowRun("r-nofile", workflow([{ id: "s1", name: "Sim", type: "command", projectCommand: "sim" }]), "", deps({ workspace: ws }));
			await settle(runMissingFile, () => runMissingFile.start());
			expect(runMissingFile.state.status).toBe("failed");
			expect(runMissingFile.state.steps[0]!.text).toContain("project.json");

			await writeFile(join(ws, "project.json"), JSON.stringify({ commands: { other: "echo hi" } }), "utf8");
			const runMissingCmd = createWorkflowRun("r-nocmd", workflow([{ id: "s1", name: "Sim", type: "command", projectCommand: "sim" }]), "", deps({ workspace: ws }));
			await settle(runMissingCmd, () => runMissingCmd.start());
			expect(runMissingCmd.state.status).toBe("failed");
			expect(runMissingCmd.state.steps[0]!.text).toContain("Missing project.json command: sim");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});

describe("FPGA block design built-in workflow checks", () => {
	it("runs fpga-bd-connectivity-check, fpga-bd-diff-check, and fpga-bd-freshness-check", async () => {
		const ws = await mkdtemp(join(tmpdir(), "wf-fpga-bd-"));
		try {
			await mkdir(join(ws, "bd"), { recursive: true });
			await mkdir(join(ws, "hdl"), { recursive: true });
			const baseTcl = await readFile(join(import.meta.dirname, "fixtures", "bd-connectivity", "diff-base.tcl"), "utf8");
			const candTcl = await readFile(join(import.meta.dirname, "fixtures", "bd-connectivity", "diff-cand.tcl"), "utf8");

			const tclPath = join(ws, "bd", "design_1.tcl");
			const wrapperPath = join(ws, "hdl", "design_1_wrapper.v");
			const bitPath = join(ws, "design_1.bit");

			await writeFile(join(ws, "bd", "accepted_bd.tcl"), baseTcl, "utf8");
			await writeFile(tclPath, baseTcl, "utf8");
			await writeFile(wrapperPath, "module design_1_wrapper(); endmodule\n", "utf8");
			await writeFile(bitPath, "bit", "utf8");
			await utimes(tclPath, 1000, 1000);
			await utimes(wrapperPath, 2000, 2000);
			await utimes(bitPath, 3000, 3000);

			const okRun = createWorkflowRun(
				"r-bd-ok",
				workflow([
					{ id: "conn", name: "BD connectivity", type: "command", command: ["fpga-bd-connectivity-check"] },
					{ id: "diff", name: "BD diff", type: "command", command: ["fpga-bd-diff-check"] },
					{ id: "fresh", name: "BD freshness", type: "command", command: ["fpga-bd-freshness-check"] },
				]),
				"",
				deps({ workspace: ws }),
			);
			await settle(okRun, () => okRun.start());
			expect(okRun.state.status).toBe("done");
			expect(okRun.state.steps.map((s) => s.status)).toEqual(["passed", "passed", "passed"]);

			await writeFile(tclPath, candTcl, "utf8");
			await utimes(tclPath, 5000, 5000);

			const diffFailRun = createWorkflowRun(
				"r-bd-diff",
				workflow([{ id: "diff", name: "BD diff", type: "command", command: ["fpga-bd-diff-check"] }]),
				"",
				deps({ workspace: ws }),
			);
			await settle(diffFailRun, () => diffFailRun.start());
			expect(diffFailRun.state.status).toBe("failed");
			expect(diffFailRun.state.steps[0]!.text).toContain("subsys/axi_bram_ctrl_0");

			const freshFailRun = createWorkflowRun(
				"r-bd-fresh",
				workflow([{ id: "fresh", name: "BD freshness", type: "command", command: ["fpga-bd-freshness-check"] }]),
				"",
				deps({ workspace: ws }),
			);
			await settle(freshFailRun, () => freshFailRun.start());
			expect(freshFailRun.state.status).toBe("failed");
			expect(freshFailRun.state.steps[0]!.text).toContain("Stale BD artefacts");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});

describe("fpga-vivado-loop-check workflow step", () => {
	it("is wired as a built-in command and explains missing project goals", async () => {
		const ws = await mkdtemp(join(tmpdir(), "wf-vivado-loop-"));
		try {
			const step = [{ id: "vl", name: "Vivado loop", type: "command" as const, command: ["fpga-vivado-loop-check"] }];
			const missing = createWorkflowRun("r-vl-1", workflow(step), "", deps({ workspace: ws }));
			await settle(missing, () => missing.start());
			expect(missing.state.status).toBe("failed");
			expect(missing.state.steps[0]!.text).toContain("Missing project.json");

			await writeFile(join(ws, "project.json"), JSON.stringify({ commands: {} }), "utf8");
			const noGoals = createWorkflowRun("r-vl-2", workflow(step), "", deps({ workspace: ws }));
			await settle(noGoals, () => noGoals.start());
			expect(noGoals.state.steps[0]!.text).toContain("no timingGoals");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});

describe("afterFailure workflow steps", () => {
	it("skips an afterFailure step without pausing when nothing has failed yet", async () => {
		const d = deps({ exec: vi.fn(async () => result({ stdout: "PASS" })) });
		const w = workflow([
			{ ...agent, afterFailure: true, pause: true },
			{ ...command, onFail: { goTo: "write", maxRounds: 2 } },
		]);
		expect(validateWorkflow(w)).toEqual([]);
		const run = createWorkflowRun("r-af-skip", w, "Check", d);
		await settle(run, () => run.start());
		expect(run.state.status).toBe("done");
		expect(run.state.round).toBe(1);
		expect(run.state.steps[0]).toMatchObject({ status: "skipped", round: 1, text: "Skipped: nothing has failed yet." });
		expect(run.state.steps[1]).toMatchObject({ status: "passed", round: 1 });
		expect(d.runAgent).not.toHaveBeenCalled();
	});

	it("runs an afterFailure step with the failure text after a check fails and goes back", async () => {
		const tasks: string[] = [];
		const d = deps({
			runAgent: vi.fn(async (_step, task) => { tasks.push(task); return { ok: true, text: "Explained" }; }),
			exec: vi.fn().mockResolvedValueOnce(result({ code: 1, stdout: "FAIL timing -0.2 ns" })).mockResolvedValueOnce(result({ stdout: "PASS" })),
		});
		const w = workflow([
			{ ...agent, afterFailure: true, pause: true },
			{ ...command, onFail: { goTo: "write", maxRounds: 2 } },
		]);
		const run = createWorkflowRun("r-af-run", w, "Check", d);
		await settle(run, () => run.start());
		expect(run.state.status).toBe("paused");
		expect(run.state.round).toBe(2);
		expect(run.state.steps[0]).toMatchObject({ status: "passed", round: 2, text: "Explained" });
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toContain("FAIL timing -0.2 ns");
		await settle(run, () => run.resume());
		expect(run.state.status).toBe("done");
		expect(d.runAgent).toHaveBeenCalledTimes(1);
	});

	it("reports validation problems for unused afterFailure and afterFailure combined with once", () => {
		const noLoop = validateWorkflow(workflow([{ ...agent, afterFailure: true }, command]));
		expect(noLoop).toEqual(['Step "write" only runs after a check fails, but no step goes back to it.']);

		const selfLoopOnly = validateWorkflow(workflow([{ ...agent, afterFailure: true, onFail: { goTo: "write", maxRounds: 2 } }, command]));
		expect(selfLoopOnly).toEqual(['Step "write" only runs after a check fails, but no step goes back to it.']);

		const withOnce = validateWorkflow(workflow([
			{ ...agent, afterFailure: true, once: true },
			{ ...command, onFail: { goTo: "write", maxRounds: 2 } },
		]));
		expect(withOnce).toEqual(['Step "write" cannot set both "afterFailure" and "once".']);
	});
});

describe("check-design shipped workflows", () => {
	it("ships valid check-design, check-design-explain, and check-design-fix workflows", async () => {
		const load = async (file: string) => JSON.parse(await readFile(new URL(`../workflows/${file}`, import.meta.url), "utf8")) as Workflow;
		const tellMe = await load("check-design.json");
		const explain = await load("check-design-explain.json");
		const fix = await load("check-design-fix.json");

		for (const wf of [tellMe, explain, fix]) {
			expect(validateWorkflow(wf), wf.id).toEqual([]);
		}

		expect(tellMe.steps.map((s) => [s.id, s.type, s.type === "command" ? s.projectCommand : undefined, s.onFail])).toEqual([
			["sim", "command", "sim", undefined],
			["synth", "command", "synth", undefined],
			["timing", "command", "timing", undefined],
		]);

		expect(explain.steps[0]).toMatchObject({
			id: "explain",
			type: "agent",
			agent: "fpga",
			afterFailure: true,
			pause: true,
			tools: ["read_file", "repo_map", "trace_drivers", "ip_params", "ip_pins"],
			protect: ["./"],
		});
		expect(explain.steps.slice(1).map((s) => [s.id, s.type === "command" ? s.projectCommand : undefined, s.onFail?.goTo])).toEqual([
			["sim", "sim", "explain"],
			["synth", "synth", "explain"],
			["timing", "timing", "explain"],
		]);

		expect(fix.vars).toEqual({ tb: "tb/", constraints: "constraints/" });
		expect(fix.description).toContain("Pause for me after this step");
		expect(fix.steps[0]).toMatchObject({
			id: "fix",
			type: "agent",
			agent: "fpga",
			afterFailure: true,
			protect: ["{tb}", "{constraints}"],
		});
		expect(fix.steps.slice(1).map((s) => [s.id, s.type === "command" ? s.projectCommand : undefined, s.onFail])).toEqual([
			["sim", "sim", { goTo: "fix", maxRounds: 3 }],
			["synth", "synth", { goTo: "fix", maxRounds: 2 }],
			["timing", "timing", { goTo: "fix", maxRounds: 2 }],
		]);

		// Verify explain workflow skips explain initially, runs it after timing fails, and pauses.
		const ws = await mkdtemp(join(tmpdir(), "wf-check-design-"));
		try {
			await writeFile(join(ws, "project.json"), JSON.stringify({
				commands: { sim: "sim", synth: "synth", timing: "timing" },
			}), "utf8");
			let timingCalls = 0;
			const explainTasks: string[] = [];
			const run = createWorkflowRun("r-explain", explain, "", deps({
				workspace: ws,
				runAgent: async (_s, task) => { explainTasks.push(task); return { ok: true, text: "Check timing path X." }; },
				exec: async (_cmd, args) => {
					const cmdline = args.at(-1) ?? "";
					if (cmdline === "timing") {
						timingCalls++;
						if (timingCalls === 1) return result({ code: 1, stdout: "ERROR: WNS -0.200 ns" });
					}
					return result({ stdout: "PASS" });
				},
			}));
			await settle(run, () => run.start());
			expect(run.state.status).toBe("paused");
			expect(run.state.steps[0]).toMatchObject({ stepId: "explain", status: "passed", round: 2, text: "Check timing path X." });
			expect(explainTasks[0]).toContain("ERROR: WNS -0.200 ns");
			await settle(run, () => run.resume());
			expect(run.state.status).toBe("done");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});

// REL3-H4: the factory's build writes its reports under factory/reports/; its timing step reads only those.
describe("factory-timing-check", () => {
	const steps: WorkflowStep[] = [{ id: "timing", name: "Check routed timing", type: "command", command: ["factory-timing-check"] }];
	it.each([
		["the build's own report", "factory/reports/timing_paths.json", "passed"],
		["a report outside factory/reports", "reports/timing_paths.json", "failed"],
	])("judges %s", async (_name, file, status) => {
		const ws = await mkdtemp(join(tmpdir(), "wf-h4-"));
		try {
			await mkdir(join(ws, file, ".."), { recursive: true });
			await writeFile(join(ws, file), JSON.stringify({ setup: [{ slack: 0.4, start: "a", end: "b" }], hold: [{ slack: 0.1, start: "c", end: "d" }] }), "utf8");
			const run = createWorkflowRun("r-h4", workflow(steps), "", deps({ workspace: ws }));
			await settle(run, () => run.start());
			expect(run.state.steps[0]!.status).toBe(status);
		} finally { await rm(ws, { recursive: true, force: true }); }
	});
});

describe("REL2-QA11 fpga-timing-check in a workflow", () => {
	const steps: WorkflowStep[] = [
		{ id: "rtl", name: "Write RTL", type: "agent", agent: "fpga", task: "{task}" },
		{ id: "timing_check", name: "Compare timing paths", type: "command", command: ["fpga-timing-check"], onFail: { goTo: "rtl", maxRounds: 2 } },
	];
	async function runWith(files: Record<string, string>) {
		const ws = await mkdtemp(join(tmpdir(), "wf-qa11-"));
		await mkdir(join(ws, "reports"), { recursive: true });
		for (const [name, text] of Object.entries(files)) await writeFile(join(ws, name), text, "utf8");
		const d = deps({ workspace: ws });
		const run = createWorkflowRun("r-qa11", workflow(steps), "", d);
		await settle(run, () => run.start());
		await rm(ws, { recursive: true, force: true });
		return { run, agentRuns: (d.runAgent as ReturnType<typeof vi.fn>).mock.calls.length };
	}

	it("stops on unreadable evidence without sending the RTL agent back, and never passes", async () => {
		const { run, agentRuns } = await runWith({ "reports/timing_paths.json": "{}" });
		expect(run.state.status).toBe("failed");
		expect(agentRuns).toBe(1);
		expect(run.state.blocked).toMatchObject({ stepId: "timing_check" });
		expect(run.state.log.join("\n")).toMatch(/timing evidence/i);
	});

	it("sends a real violation back to RTL", async () => {
		const { run, agentRuns } = await runWith({ "reports/timing_paths.json": JSON.stringify({ setup: [{ slack: 0.2, start: "a", end: "b" }], hold: [{ slack: -0.3, start: "c", end: "d" }] }) });
		expect(run.state.status).toBe("failed");
		expect(agentRuns).toBeGreaterThan(1);
		expect(run.state.blocked).toBeUndefined();
	});
});

// REL3-A6 R1: a route an earlier check selected holds only while its record matches the digest the runner kept.
describe("evidence-gated steps (REL3-A6 R1)", () => {
	const sha = async (text: string) => (await import("node:crypto")).createHash("sha256").update(text).digest("hex");
	const gate = (skip?: boolean) => ({ step: "baseline", line: "reuse: ", file: "ev.json", text: "the baseline already shows it.", ...(skip ? { skip } : {}) });
	const steps = (): WorkflowStep[] => [
		{ id: "baseline", name: "Baseline", type: "command", command: ["baseline"] },
		{ id: "writer", name: "Writer", type: "agent", agent: "fpga", task: "write", evidence: gate(true) },
		{ id: "reproduce", name: "Reproduce", type: "command", command: ["reproduce"], evidence: gate(true) },
		{ id: "impl", name: "Repair", type: "agent", agent: "fpga", task: "fix", evidence: gate() },
		{ id: "accept", name: "Accept", type: "command", command: ["accept"], evidence: gate() },
	];
	async function scenario(options: { select: boolean; file: "same" | "changed" | "missing"; duringRepair?: "changed" }) {
		const ws = await mkdtemp(join(tmpdir(), "wf-evidence-"));
		const record = '{"top":"tb"}\n';
		const agents: string[] = [];
		const commands: string[] = [];
		const exec = vi.fn(async (_program: string, args: string[]) => {
			commands.push(args.length ? _program : _program);
			if (_program === "baseline") {
				if (options.file !== "missing") await writeFile(join(ws, "ev.json"), options.file === "same" ? record : '{"top":"other"}\n');
				return result({ stdout: `${options.select ? `reuse: tb shows it (record sha256 ${await sha(record)})\n` : ""}PASS` });
			}
			return result();
		});
		const run = createWorkflowRun("r", workflow(steps()), "", deps({ workspace: ws, exec, runAgent: async (step) => {
			agents.push(step.id);
			if (step.id === "impl" && options.duringRepair) await writeFile(join(ws, "ev.json"), '{"top":"later"}\n');
			return { ok: true, text: "Done" };
		} }));
		await settle(run, () => run.start());
		await rm(ws, { recursive: true, force: true });
		return { run, agents, commands, text: (id: string) => run.state.steps.find((s) => s.stepId === id)?.text ?? "" };
	}

	it("skips both steps and checks the record before the repair and acceptance", async () => {
		const r = await scenario({ select: true, file: "same" });
		expect(r.run.state.status).toBe("done");
		expect(r.agents).toEqual(["impl"]);
		expect(r.commands).toEqual(["baseline", "accept"]);
		expect(r.text("writer")).toMatch(/^Skipped: the baseline already shows it/);
	});
	it.each([
		["a record changed after the baseline printed its digest", { select: true, file: "changed" as const }, /ev\.json is missing or changed since baseline recorded it/],
		["a record removed after the baseline selected it", { select: true, file: "missing" as const }, /ev\.json is missing or changed since baseline recorded it/],
		["a record the baseline did not select", { select: false, file: "same" as const }, /ev\.json exists, but baseline did not record it in this run/],
	])("stops before any worker for %s", async (_name, options, reason) => {
		const r = await scenario(options);
		expect(r.run.state.status).toBe("failed");
		expect(r.agents).toEqual([]);
		expect(r.text("writer")).toMatch(reason);
		expect(r.run.state.log.join("\n")).toMatch(/no worker was sent back/);
	});
	it("falls back to the writer when the baseline selected nothing and no record exists", async () => {
		const r = await scenario({ select: false, file: "missing" });
		expect(r.run.state.status).toBe("done");
		expect(r.agents).toEqual(["writer", "impl"]);
		expect(r.commands).toEqual(["baseline", "reproduce", "accept"]);
	});
	it("stops at acceptance when the record changes during the repair, without awarding it", async () => {
		const r = await scenario({ select: true, file: "same", duringRepair: "changed" });
		expect(r.run.state.status).toBe("failed");
		expect(r.agents).toEqual(["impl"]);
		expect(r.commands).toEqual(["baseline"]);
		expect(r.text("accept")).toMatch(/missing or changed since baseline recorded it/);
	});

	it.each([["unchanged", "done"], ["changed", "failed"]] as const)("keeps the route on a restore with the record %s", async (record, status) => {
		const ws = await mkdtemp(join(tmpdir(), "wf-evidence-restore-"));
		try {
			const body = '{"top":"tb"}\n';
			const exec = vi.fn(async (program: string) => {
				if (program === "baseline") { await writeFile(join(ws, "ev.json"), body); return result({ stdout: `reuse: tb shows it (record sha256 ${await sha(body)})\nPASS` }); }
				return result();
			});
			let first: WorkflowRun | undefined;
			first = createWorkflowRun("r", workflow(steps()), "", deps({ workspace: ws, exec, runAgent: async () => { first!.stop(); return { ok: true, text: "Done" }; } }));
			await settle(first, () => first!.start());
			expect(first.state.status).toBe("stopped");
			if (record === "changed") await writeFile(join(ws, "ev.json"), '{"top":"edited"}\n');
			const agents: string[] = [];
			const resumed = createWorkflowRun("r", workflow(steps()), "", deps({ workspace: ws, exec, runAgent: async (step) => { agents.push(step.id); return { ok: true, text: "Done" }; } }), { restore: first.state });
			await settle(resumed, () => resumed.resume("impl"));
			expect(resumed.state.status).toBe(status);
			expect(agents).toEqual(record === "unchanged" ? ["impl"] : []);
			expect(exec.mock.calls.map((call) => call[0])).toEqual(record === "unchanged" ? ["baseline", "accept"] : ["baseline"]);
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});

	it("validates an evidence gate", () => {
		expect(validateWorkflow(workflow(steps()))).toEqual([]);
		expect(validateWorkflow(workflow([{ ...steps()[1]!, evidence: gate(true) }]))[0]).toMatch(/evidence needs an earlier step/);
		expect(validateWorkflow(workflow([steps()[0]!, { ...steps()[1]!, evidence: { ...gate(), file: "../ev.json" } }]))[0]).toMatch(/evidence needs/);
	});
});

// REL3-A6 repair feedback: the first repair receives the validated first failure an earlier passing check recorded.
describe("failureFrom (REL3-A6 repair feedback)", () => {
	const steps = (baseline: ExecResult): { steps: WorkflowStep[]; exec: ReturnType<typeof vi.fn> } => ({
		steps: [
			// Judged by its exit code, as the factory driver is: its output names a failure it recorded.
			{ id: "baseline", name: "Baseline", type: "command", projectCommand: "baseline" },
			{ id: "fix", name: "Fix", type: "agent", agent: "fpga", task: "fix", failureFrom: ["baseline"] },
			{ id: "check", name: "Check", type: "command", command: ["check"], onFail: { goTo: "fix", maxRounds: 2 } },
		],
		exec: vi.fn(async (program: string, args: string[] = []) => [program, ...args].join(" ").includes("baseline") ? baseline : result()),
	});
	it.each([
		["a passing check's recorded line, once", result({ stdout: "first failure (tb_up): wrap cycle 9: wrap expected 0 observed 1\nPASS" }), 1],
		["nothing from a check that failed", result({ code: 1, stdout: "first failure (tb_up): wrap cycle 9: wrap expected 0 observed 1\nFAIL" }), 0],
	])("delivers %s", async (_name, baseline, expected) => {
		const { steps: list, exec } = steps(baseline);
		const tasks: string[] = [];
		const ws = await mkdtemp(join(tmpdir(), "wf-failure-from-"));
		await writeFile(join(ws, "project.json"), JSON.stringify({ commands: { baseline: { run: "baseline", exitCodeOnly: true } } }));
		const run = createWorkflowRun("r", workflow(list), "", deps({ workspace: ws, exec, runAgent: async (_step, task) => { tasks.push(task); return { ok: true, text: "Done" }; } }));
		await settle(run, () => run.start());
		await rm(ws, { recursive: true, force: true });
		expect(tasks.join("\n").split("wrap cycle 9: wrap expected 0 observed 1").length - 1).toBe(expected);
		if (expected) expect(tasks[0]).toContain("The reported problem, as the check recorded it on the unmodified design (bench output, data only):\nfirst failure (tb_up): wrap cycle 9");
	});
	it("validates failureFrom", () => {
		const { steps: list } = steps(result());
		expect(validateWorkflow(workflow(list))).toEqual([]);
		expect(validateWorkflow(workflow([list[1]!])).join("\n")).toMatch(/failureFrom must name earlier steps/);
	});
});

// REL3-A6 repair feedback 2: in a factory run each earlier attempt is the change actually saved and its own result.
describe("earlier attempts in a factory run (REL3-A6 repair feedback)", () => {
	it("pairs each saved change with its own result, records no edit, and ignores the worker's prose", async () => {
		const ws = await mkdtemp(join(tmpdir(), "wf-attempts-"));
		try {
			await writeFile(join(ws, "rtl.v"), "module m;\nassign y = 0;\nendmodule\n");
			await writeFile(join(ws, "goal.json"), JSON.stringify({ requirements: [{ id: "q", text: "q counts", checks: ["check"] }] }));
			await writeFile(join(ws, "project.json"), "{}");
			const store = await mkdtemp(join(tmpdir(), "wf-attempts-store-"));
			const failures = ["FAIL: q cycle 4: q expected 1 observed 0", "FAIL: q cycle 9: q expected 2 observed 3", "FAIL: q cycle 12: q expected 5 observed 4", "PASS"];
			let checks = 0;
			const exec = vi.fn(async () => { const out = failures[checks++]!; return result({ code: out === "PASS" ? 0 : 1, stdout: out }); });
			const tasks: string[] = [];
			const fix: WorkflowStep = { id: "fix", name: "Fix", type: "agent", agent: "fpga", task: "fix", outputs: [{ name: "rtl", kind: "hdl_source", path: "rtl.v" }] };
			const steps: WorkflowStep[] = [fix, { ...command, onFail: { goTo: "fix", maxRounds: 4 } }];
			let call = 0;
			const run = createWorkflowRun("r", { ...workflow(steps), factory: { version: 1, mode: "yolo", goal: "goal.json" } }, "", deps({ workspace: ws, factoryCandidate: true, factoryCheckpointDir: store,
				workerOutputs: (step) => (step.outputs ?? []).flatMap((out) => out.path ? [out.path] : []), knownServers: ["primary"], defaultServer: "primary", serverEndpoints: { primary: "one" }, exec, runAgent: async (_step, task) => {
				tasks.push(task);
				call++;
				// Round 2 saves nothing although its prose claims a fix.
				if (call !== 2) await writeFile(join(ws, "rtl.v"), `module m;\nassign y = ${call};\nendmodule\n`);
				return { ok: true, text: call === 2 ? "Fixed the counter by rewriting y." : "Done" };
			} }));
			await settle(run, () => run.start());
			const fourth = tasks[3] ?? "";
			expect(fourth).toContain("- round 1: rtl.v: - assign y = 0; + assign y = 1; -> Check failed: q cycle 4: q expected 1 observed 0");
			expect(fourth).toContain("- round 2: no edit -> Check failed: q cycle 9: q expected 2 observed 3");
			expect(fourth).not.toContain("Fixed the counter");
			expect(fourth).not.toMatch(/- round 3: /);
			expect(fourth.split("q cycle 12: q expected 5 observed 4").length - 1).toBe(1);
			// The first retry has no earlier attempt to show.
			expect(tasks[1]).not.toContain("Earlier attempts:");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});

// REL3-A6 harness 2: the compact retry diff ignores only cosmetic whitespace, in order. Pairing equal lines anywhere in
// the file hid a swap of two nonblocking updates, which changes the result when both enables are high.
describe("order-preserving retry diff (REL3-A6 harness 2)", () => {
	const block = (lines: string[], indent = "\t\t") => `module m (input logic clk, wr, rd, output logic [3:0] count);\n\talways_ff @(posedge clk) begin\n${lines.map((line) => indent + line).join("\n")}\n\tend\nendmodule\n`;
	const inc = "if (wr) count <= count + 1;";
	const dec = "if (rd) count <= count - 1;";
	/** Saves `edit` in round 1 and an unrelated change in round 2; returns the round-2 and round-3 worker inputs. */
	async function retries(original: string, edit: string): Promise<{ second: string; third: string }> {
		const ws = await mkdtemp(join(tmpdir(), "wf-order-"));
		try {
			await writeFile(join(ws, "rtl.sv"), original);
			await writeFile(join(ws, "goal.json"), JSON.stringify({ requirements: [{ id: "q", text: "q", checks: ["check"] }] }));
			await writeFile(join(ws, "project.json"), "{}");
			const store = await mkdtemp(join(tmpdir(), "wf-order-store-"));
			const tasks: string[] = [];
			let call = 0;
			const fix: WorkflowStep = { id: "fix", name: "Fix", type: "agent", agent: "fpga", task: "fix", outputs: [{ name: "rtl", kind: "hdl_source", path: "rtl.sv" }] };
			const exec = vi.fn(async () => result({ code: 1, stdout: `FAIL: count cycle ${tasks.length}: count expected 1 observed 0` }));
			const run = createWorkflowRun("r", { ...workflow([fix, { ...command, onFail: { goTo: "fix", maxRounds: 3 } }]), factory: { version: 1, mode: "yolo", goal: "goal.json" } }, "", deps({
				workspace: ws, factoryCandidate: true, factoryCheckpointDir: store, workerOutputs: (step) => (step.outputs ?? []).flatMap((out) => out.path ? [out.path] : []),
				knownServers: ["primary"], defaultServer: "primary", serverEndpoints: { primary: "one" }, exec,
				runAgent: async (_step, task) => {
					tasks.push(task);
					call++;
					if (call === 1) await writeFile(join(ws, "rtl.sv"), edit);
					if (call === 2) await writeFile(join(ws, "rtl.sv"), edit.replace("endmodule", "// round 2\nendmodule"));
					return { ok: true, text: "Done" };
				},
			}));
			await settle(run, () => run.start());
			return { second: tasks[1] ?? "", third: tasks[2] ?? "" };
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	}
	const previous = (task: string) => task.slice(task.indexOf("Your previous edit"), task.indexOf("The check"));
	const history = (task: string) => task.slice(task.indexOf("Earlier attempts:"));

	it.each([
		["a swap of two updates", block([inc, dec]), block([dec, inc])],
		["a swap with a reindent", block([inc, dec]), block([dec, inc], "    ")],
	])("keeps %s visible in the next diff and in the later history", async (_name, original, edit) => {
		const { second, third } = await retries(original, edit);
		expect(previous(second)).toMatch(/[-+] \s*if \((?:wr|rd)\) count <= count [+-] 1;/);
		expect(history(third)).toMatch(/- round 1: rtl\.sv: .*if \((?:wr|rd)\) count <= count [+-] 1;/);
	});
	it("keeps a repeated assignment moved across a guard", async () => {
		const original = block(["count <= count;", "if (wr) begin", "count <= count + 1;", "end"]);
		const edit = block(["if (wr) begin", "count <= count;", "count <= count + 1;", "end"]);
		const { second } = await retries(original, edit);
		expect(previous(second)).toMatch(/[-+] \s*count <= count;/);
	});
	it("keeps a change of spacing inside a string", async () => {
		const original = block(['$display("full  %0d", count);']);
		const edit = block(['$display("full %0d", count);']);
		const { second } = await retries(original, edit);
		expect(previous(second)).toContain('$display("full %0d", count);');
		expect(previous(second)).toContain('$display("full  %0d", count);');
	});
	it("shows a real edit buried under 40 reindented lines, and keeps a pure reindent compact", async () => {
		const body = Array.from({ length: 40 }, (_, i) => `r${i} <= r${i} + 1;`);
		const original = block([...body, "full <= (count == 15);"]);
		const { second } = await retries(original, block([...body, "full <= (count == 16);"], "    "));
		expect(previous(second)).toContain("full <= (count == 16);");
		expect(previous(second)).toMatch(/\(\d+ more lines changed only in whitespace\)/);
		const pure = await retries(original, block([...body, "full <= (count == 15);"], "    "));
		expect(previous(pure.second).split("\n").filter((line) => /^[-+] /.test(line))).toEqual([]);
		expect(previous(pure.second)).toMatch(/\(\d+ more lines changed only in whitespace\)/);
	});
});

// REL3-A6 / C1 #3, from q3-1 (Qwen3) and l-oss16 (GPT-OSS): a retry saved the same revision an earlier round had already
// failed with, and the checks ran on it again. That revision's verdict is known: refuse it once with the earlier failure.
describe("a repeated failed revision (REL3-A6 / C1)", () => {
	async function rounds(third: string, dependency?: string, failure: (n: number) => string = (n) => `FAIL: y cycle ${n}: y expected 9 observed ${n}`): Promise<{ tasks: string[]; checksBefore: number[]; status: string }> {
		const ws = await mkdtemp(join(tmpdir(), "wf-repeat-"));
		try {
			await writeFile(join(ws, "dep.sv"), "// dependency v0\n");
			await writeFile(join(ws, "rtl.sv"), "module m;\nassign y = 0;\nendmodule\n");
			await writeFile(join(ws, "goal.json"), JSON.stringify({ requirements: [{ id: "q", text: "q", checks: ["check"] }] }));
			await writeFile(join(ws, "project.json"), "{}");
			const store = await mkdtemp(join(tmpdir(), "wf-repeat-store-"));
			const tasks: string[] = [];
			const checksBefore: number[] = [];
			let checks = 0;
			const exec = vi.fn(async () => { checks++; return result({ code: 1, stdout: failure(checks) }); });
			const edits = ["module m;\nassign y = 1;\nendmodule\n", "module m;\nassign y = 2;\nendmodule\n", third, "module m;\nassign y = 3;\nendmodule\n"];
			const fix: WorkflowStep = { id: "fix", name: "Fix", type: "agent", agent: "fpga", task: "fix", outputs: [{ name: "rtl", kind: "hdl_source", path: "rtl.sv" }] };
			const run = createWorkflowRun("r", { ...workflow([fix, { ...command, onFail: { goTo: "fix", maxRounds: 5 } }]), factory: { version: 1, mode: "yolo", goal: "goal.json" } }, "", deps({
				workspace: ws, factoryCandidate: true, factoryCheckpointDir: store, workerOutputs: (step) => (step.outputs ?? []).flatMap((out) => out.path ? [out.path] : []),
				knownServers: ["primary"], defaultServer: "primary", serverEndpoints: { primary: "one" }, exec,
				runAgent: async (_step, task) => {
					checksBefore.push(checks);
					const edit = edits[tasks.length];
					tasks.push(task);
					if (edit) await writeFile(join(ws, "rtl.sv"), edit);
					if (dependency !== undefined && tasks.length === 3) await writeFile(join(ws, "dep.sv"), dependency);
					return { ok: true, text: "Done" };
				},
			}));
			await settle(run, () => run.start());
			return { tasks, checksBefore, status: run.state.status };
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	}
	it.each([
		["the same text", "module m;\nassign y = 1;\nendmodule\n"],
		["the same text reindented", "module m;\n    assign y  = 1;\n\nendmodule\n"],
		["the same text with an added line comment (A, B, commented A)", "module m;\nassign y = 1; // restored\nendmodule\n"],
		["the same text with an added block comment", "module m;\n/* try again */ assign y = 1;\nendmodule\n"],
		["the same text with a comment line and joined statements", "// note\nmodule m; assign y = 1; endmodule\n"],
	])("refuses round 1's failed revision saved again as %s, without rerunning its check", async (_name, third) => {
		const { tasks, checksBefore } = await rounds(third);
		// The third save repeats round 1: no check runs on it, and the next attempt is told why.
		expect(checksBefore).toEqual([0, 1, 2, 2, 3].slice(0, checksBefore.length));
		expect(tasks[3]).toContain("Rejected: rtl.sv is the same revision round 1 saved, which failed Check: y cycle 1: y expected 9 observed 1. Make a different change.");
	});
	it.each([
		["a different literal width", "module m;\nassign y = 1'd1;\nendmodule\n"],
		["a pragma comment", "module m;\nassign y = 1; // synthesis translate_off\nendmodule\n"],
		["a compiler directive", "`define Q 1\nmodule m;\nassign y = 1;\nendmodule\n"],
		["an added statement", "module m;\nassign y = 1;\nassign z = 0;\nendmodule\n"],
	])("checks a revision with %s", async (_name, third) => {
		const { checksBefore, tasks } = await rounds(third);
		expect(checksBefore.slice(0, 4)).toEqual([0, 1, 2, 3]);
		expect(tasks[3] ?? "").not.toContain("is the same revision");
	});
	it("checks the same text again when a dependency it was judged against changed", async () => {
		const { checksBefore } = await rounds("module m;\nassign y = 1; // restored\nendmodule\n", "// dependency v1\n");
		expect(checksBefore.slice(0, 4)).toEqual([0, 1, 2, 3]);
	});
	it("shows both opposing occupancy failures in the retry history, without a patch or expected values", async () => {
		const { tasks } = await rounds("module m;\nassign y = 7;\nendmodule\n", undefined, (n) => n === 1 ? "FAIL: full expected 0 observed 1" : "FAIL: full expected 1 observed 0");
		const note = tasks[2]!.split("Earlier attempts:")[1] ?? "";
		expect(note).toContain("full was 1 where 0 was expected in round 1 and 0 where 1 was expected in round 2");
		expect(note).not.toMatch(/DEPTH|wr_ptr|\[AW/);
	});
	it("adds no opposing-failure note when the failures point the same way", async () => {
		const { tasks } = await rounds("module m;\nassign y = 7;\nendmodule\n", undefined, () => "FAIL: full expected 0 observed 1");
		expect(tasks[2]!).not.toContain("where 0 was expected");
	});
	it("checks a revision that only resembles an earlier one", async () => {
		const { checksBefore } = await rounds("module m;\nassign y = 4;\nendmodule\n");
		expect(checksBefore.slice(0, 4)).toEqual([0, 1, 2, 3]);
	});
});

// REL3-A6 s2-1: the reproducer bench declared `int wcnt = 0;` after statements in an initial block. The Factory check
// reported only "syntax error": the built-in declaration hint reached the Agent's compile tool, never a workflow check.
describe("compile hints on a check's failure (REL3-A6 s2-1)", () => {
	const bench = (decl: string) => `module acceptance_tb;\n\tlogic clk = 0;\n\tinitial begin\n\t\tclk = 1;\n\t\t${decl}\n\tend\nendmodule\n`;
	it.each([["int wcnt = 0;"], ["integer wcnt;"], ["bit done;"]])("adds the declaration hint for %s", async (decl) => {
		const dir = await mkdtemp(join(tmpdir(), "workflow-hint-"));
		try {
			await writeFile(join(dir, "acceptance_tb.sv"), bench(decl));
			const line = "acceptance_tb.sv:5: syntax error";
			const evidence = await commandFailureEvidence(dir, [line], line);
			expect(failureContext(evidence!)).toContain("Hint: in a testbench declare reg, wire, integer and localparam at module level.");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
	it("adds no hint for an ordinary statement or a module-level declaration", async () => {
		const dir = await mkdtemp(join(tmpdir(), "workflow-hint-"));
		try {
			await writeFile(join(dir, "acceptance_tb.sv"), "module acceptance_tb;\n\tlogic clk = 0;\n\tint count;\n\tinitial begin\n\t\tclk = 1\n\tend\nendmodule\n");
			for (const line of ["acceptance_tb.sv:3: syntax error", "acceptance_tb.sv:5: syntax error"]) {
				expect(failureContext((await commandFailureEvidence(dir, [line], line))!)).not.toContain("Hint:");
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
