import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Workflow } from "../src/shared/api.ts";
import { createWorkflowRun } from "../src/workflow.ts";

const file = resolve(import.meta.dirname, "../examples/eval/workflows/factory-rtl-repair-e4-escalate.json");

/** Run the staged arm's step graph with stub workers and a scripted check; returns the status of every step. */
async function run(opts: { quickPasses: boolean; targetedOk: boolean; laterChecksPass: boolean }) {
	const dir = await mkdtemp(join(tmpdir(), "e4-wire-"));
	try {
		const workflow = JSON.parse(await readFile(file, "utf8")) as Workflow;
		delete workflow.factory;
		workflow.steps = workflow.steps.map(step => step.type === "command" ? { ...step, projectCommand: undefined, command: ["check"] } as typeof step : step);
		let checks = 0;
		const called: string[] = [];
		const wf = createWorkflowRun("w", workflow, "", {
			workspace: dir,
			exec: async () => { checks++; const pass = checks === 1 ? opts.quickPasses : opts.laterChecksPass; return { code: pass ? 0 : 1, stdout: pass ? "PASS" : "FAIL: wrong", stderr: "", timedOut: false, notFound: false }; },
			runAgent: async step => { called.push(step.id); return step.id === "targeted" && !opts.targetedOk ? { ok: false, text: "Timed out." } : { ok: true, text: "edited" }; },
		});
		await new Promise<void>(done => { wf.subscribe(event => { if (event.type === "state" && ["done", "failed", "stopped"].includes(event.state.status)) done(); }); wf.start(); });
		return { called, status: Object.fromEntries(wf.state.steps.map(s => [s.stepId, s.status])) };
	} finally { await rm(dir, { recursive: true, force: true }); }
}

describe("e4 escalate arm wiring", () => {
	it("escalates when the targeted worker fails or times out", async () => {
		const r = await run({ quickPasses: false, targetedOk: false, laterChecksPass: true });
		expect(r.called).toContain("escalate");
	});
	it("escalates when the targeted repair is checked and still fails", async () => {
		const r = await run({ quickPasses: false, targetedOk: true, laterChecksPass: false });
		expect(r.called).toEqual(expect.arrayContaining(["targeted", "escalate"]));
	});
	it("does not call later workers when the first check passes", async () => {
		const r = await run({ quickPasses: true, targetedOk: true, laterChecksPass: true });
		expect(r.called).toEqual(["cheap"]);
	});
});
