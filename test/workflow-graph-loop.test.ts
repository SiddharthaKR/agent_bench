import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkflowRun } from "../src/workflow.ts";
import { attachWorkflowRunSaver, readSavedWorkflowRun } from "../src/run-store.ts";
import { resolveWorkflowServer } from "../src/workflow-server.ts";
import type { Workflow, CommandStep, AgentStep } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";

async function finish(run: ReturnType<typeof createWorkflowRun>) {
	if (["done", "failed", "stopped", "paused"].includes(run.state.status)) return run.state;
	return await new Promise<typeof run.state>((r) => { const off = run.subscribe((e) => { if (e.type === "state" && ["done","failed","stopped","paused"].includes(e.state.status)) { off(); r(e.state); } }); });
}

const command = (id: string, dependsOn?: string[]): CommandStep => ({ id, name: id, type: "command", command: [id], dependsOn });
const worker = (id: string): AgentStep => ({ id, name: id, type: "agent", task: id, agent: "fpga" });
const flow = (steps: Workflow["steps"]): Workflow => ({ id: "review", name: "Review", task: "", vars: {}, steps });
const success = { code: 0, stdout: "PASS", stderr: "", timedOut: false, notFound: false };

it.each([
	{ steps: [command("a", ["b"]), command("b", ["a"])], diagnostic: /cycle.*a.*b/i },
	{ steps: [command("sim", ["missing"])], diagnostic: /sim.*missing/i },
])("rejects an invalid dependency graph before execution", async ({ steps, diagnostic }) => {
	const exec = vi.fn(async () => success);
	const run = createWorkflowRun("invalid", flow(steps), "", { workspace: process.cwd(), exec, runAgent: async () => ({ ok: true, text: "" }) });
	run.start();
	expect(await finish(run)).toMatchObject({ status: "failed", log: [expect.stringMatching(diagnostic)] });
	expect(exec).not.toHaveBeenCalled();
});

it("rejects unknown goal checks and does not verify an unrun required check", async () => {
	const deps = { workspace: process.cwd(), exec: async () => success, runAgent: async () => ({ ok: true, text: "" }) };
	const compile = { ...command("compile"), goalChecks: ["timing"] };
	const invalid = createWorkflowRun("invalid", flow([compile]), "", deps);
	invalid.start();
	expect(await finish(invalid)).toMatchObject({ status: "failed", log: [expect.stringContaining("timing")] });
	const partial = createWorkflowRun("partial", flow([compile, command("timing")]), "", deps, { toStep: "compile" });
	partial.start();
	expect((await finish(partial)).verifiedCandidate).toBeUndefined();
	const full = createWorkflowRun("full", flow([compile, command("timing")]), "", deps);
	full.start();
	expect((await finish(full)).verifiedCandidate).toEqual({ round: 1, checkStepIds: ["timing"] });
});

it("persists a question while a sibling finishes and continues the join after answering", async () => {
	const dir = await mkdtemp(join(tmpdir(), "workflow-question-"));
	const workflow = flow([worker("ask"), worker("sibling"), command("join", ["ask", "sibling"])]);
	const run = createWorkflowRun("parallel-question", workflow, "", {
		workspace: dir, interactiveQuestions: true, exec: async () => success,
		runAgent: async (step, _task, _signal, _line, ask) => {
			if (step.id === "ask") expect(await ask?.({ question: "Which clock?" })).toBe("100 MHz");
			return { ok: true, text: "ok" };
		},
	});
	const saver = attachWorkflowRunSaver(dir, { workflow, task: "", folder: dir, server: "local" }, run);
	try {
		run.start();
		await vi.waitFor(() => expect(run.state.steps[1]?.status).toBe("passed"));
		const pending = readSavedWorkflowRun(dir, run.id)?.state.pendingQuestions;
		expect(pending).toEqual([expect.objectContaining({ stepId: "ask", question: "Which clock?" })]);
		expect(run.answer?.(pending![0]!.id, "100 MHz")).toBe(true);
		expect(await finish(run)).toMatchObject({ status: "done", pendingQuestions: [] });
	} finally {
		run.stop();
		saver.unsubscribe();
		await rm(dir, { recursive: true, force: true });
	}
});

it("routes each worker to its selected endpoint and records the effective model", async () => {
	const servers = {
		first: { baseUrl: "http://first.test/v1", model: "fast" },
		second: { baseUrl: "http://second.test/v1", model: "default-review" },
	};
	const endpoints: string[] = [];
	const run = createWorkflowRun("routing", flow([worker("rtl"), { ...worker("review"), server: "second", model: "review" }]), "", {
		workspace: process.cwd(), exec: async () => success,
		runAgent: async step => {
			const route = resolveWorkflowServer(step, "first", servers.first, servers);
			endpoints.push(route.server.baseUrl);
			return { ok: true, text: "ok", server: route.id, model: route.server.model };
		},
	});
	run.start();
	expect((await finish(run)).steps).toMatchObject([{ server: "first", model: "fast" }, { server: "second", model: "review" }]);
	expect(endpoints).toEqual([servers.first.baseUrl, servers.second.baseUrl]);
});

describe("graph mode (dependsOn) loop and pause", () => {
	it("reruns the failed check after going back, and fails when rounds run out", async () => {
		const wf: Workflow = { id: "p", name: "p", task: "", vars: {}, steps: [
			{ id: "fix", name: "Fix", type: "command", command: ["fix"], afterFailure: true },
			{ id: "build", name: "Build", type: "command", command: ["build"] },
			{ id: "check", name: "Check", type: "command", command: ["check"], dependsOn: ["build"], onFail: { goTo: "fix", maxRounds: 3 } },
		] } as Workflow;
		const calls: string[] = [];
		const exec: Exec = async (prog) => { calls.push(prog); const ok = prog !== "check"; return { code: ok ? 0 : 1, stdout: ok ? "ok" : "FAIL", stderr: "", timedOut: false } as any; };
		const run = createWorkflowRun("r", wf, "", { workspace: process.cwd(), exec, runAgent: async () => ({ ok: true, text: "" }) } as any);
		run.start?.();
		const s = await finish(run);
		expect(s.status).toBe("failed");
		expect(calls).toEqual(["build","check","fix","build","check","fix","build","check"]);
	});
	it("honours Pause for me after this step", async () => {
		const wf: Workflow = { id: "q", name: "q", task: "", vars: {}, steps: [
			{ id: "a", name: "A", type: "command", command: ["a"], pause: true },
			{ id: "b", name: "B", type: "command", command: ["b"], dependsOn: ["a"] },
		] } as Workflow;
		const exec: Exec = async () => ({ code: 0, stdout: "ok", stderr: "", timedOut: false } as any);
		const run = createWorkflowRun("r2", wf, "", { workspace: process.cwd(), exec, runAgent: async () => ({ ok: true, text: "" }) } as any);
		run.start?.();
		const s = await finish(run);
		expect(s.status).toBe("paused");
		expect(s.steps.map((x) => x.status)).toEqual(["passed", "waiting"]);
		run.resume();
		const after = await finish(run);
		expect(after.status).toBe("done");
		expect(after.steps.map((x) => x.status)).toEqual(["passed", "passed"]);
	});
});
