import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeLibraryContext } from "../src/error-library/index.ts";
import type { Workflow } from "../src/shared/api.ts";
import { createWorkflowRun } from "../src/workflow.ts";

/** A failing check whose output holds an unknown value, which the simulation hints can read. */
const failing = { code: 1, stdout: "ERROR: mismatch got x wanted 1\n", stderr: "", timedOut: false, notFound: false };
const workflow: Workflow = { id: "w", name: "W", task: "", vars: {}, steps: [
	{ id: "fix", type: "agent", name: "Fix", agent: "a", task: "Fix the design." },
	{ id: "check", type: "command", name: "Check", command: ["sim"], onFail: { goTo: "fix", maxRounds: 2 } },
] };

async function run(agent: (prompt: string, call: number) => { modelCalls?: number }) {
	const dir = await mkdtemp(join(tmpdir(), "hint-funnel-"));
	const library = await mkdtemp(join(tmpdir(), "hint-lib-"));
	const prompts: string[] = [];
	try {
		const workflowRun = createWorkflowRun("funnel", workflow, "", {
			workspace: dir, exec: async () => failing, errorLibrary: makeLibraryContext({ hints: true, dir: library }),
			runAgent: async (_step, prompt) => { prompts.push(prompt); return { ok: true, text: "done", ...agent(prompt, prompts.length) }; },
		});
		await new Promise<void>(done => { workflowRun.subscribe(event => { if (event.type === "state" && ["done", "failed", "stopped"].includes(event.state.status)) done(); }); workflowRun.start(); });
		return { funnel: workflowRun.state.hintFunnel!, prompts };
	} finally {
		await rm(dir, { recursive: true, force: true });
		await rm(library, { recursive: true, force: true });
	}
}

describe("workflow hint funnel", () => {
	it("counts a hint as delivered only when the model request that carried it was sent", async () => {
		const { funnel, prompts } = await run((_prompt, call) => ({ modelCalls: call === 1 ? 1 : 2 }));
		expect(prompts[1]).toContain("Hint:");
		// The last failure ends the run with no further worker, so its hint is generated only.
		expect(funnel).toMatchObject({ generated: 2, attached: 1, delivered: 1 });
	});

	it("attaches a hint but does not deliver it when the run was cancelled before any request was sent", async () => {
		const { funnel, prompts } = await run((_prompt, call) => ({ modelCalls: call === 1 ? 1 : 0 }));
		expect(prompts[1]).toContain("Hint:");
		expect(funnel).toMatchObject({ generated: 2, attached: 1, delivered: 0 });
	});

	it("leaves delivery unconfirmed, not counted, when the worker reports no request count", async () => {
		const { funnel } = await run(() => ({}));
		expect(funnel.attached).toBe(1);
		expect(funnel.delivered).toBe(0);
	});
});

describe("hint delivery on a conditional (on_fail) repair step", () => {
	it("keeps the check's hints and counts them as attached and delivered", async () => {
		const dir = await mkdtemp(join(tmpdir(), "hint-dag-"));
		const library = await mkdtemp(join(tmpdir(), "hint-lib-"));
		const prompts: string[] = [];
		const dag: Workflow = { id: "w", name: "W", task: "", vars: {}, steps: [
			{ id: "check", type: "command", name: "Check", command: ["sim"], dependsOn: [] },
			{ id: "fix", type: "agent", name: "Fix", agent: "a", task: "Fix the design.", dependsOn: ["check"], condition: "on_fail" },
		] };
		try {
			const workflowRun = createWorkflowRun("dag-funnel", dag, "", {
				workspace: dir, exec: async () => failing, errorLibrary: makeLibraryContext({ hints: true, dir: library }),
				runAgent: async (_step, prompt) => { prompts.push(prompt); return { ok: true, text: "done", modelCalls: 1 }; },
			});
			await new Promise<void>(done => { workflowRun.subscribe(event => { if (event.type === "state" && ["done", "failed", "stopped"].includes(event.state.status)) done(); }); workflowRun.start(); });
			expect(prompts).toHaveLength(1);
			expect(prompts[0]).toContain("Hint:");
			expect(workflowRun.state.hintFunnel).toMatchObject({ generated: 1, attached: 1, delivered: 1 });
		} finally {
			await rm(dir, { recursive: true, force: true });
			await rm(library, { recursive: true, force: true });
		}
	});
});
