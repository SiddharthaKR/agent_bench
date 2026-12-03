import { describe, expect, it } from "vitest";
import { createWorkflowRun } from "../src/workflow.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";

async function finish(run: ReturnType<typeof createWorkflowRun>) {
	if (["done", "failed", "stopped", "paused"].includes(run.state.status)) return run.state;
	return await new Promise<typeof run.state>((r) => { const off = run.subscribe((e) => { if (e.type === "state" && ["done","failed","stopped","paused"].includes(e.state.status)) { off(); r(e.state); } }); });
}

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
