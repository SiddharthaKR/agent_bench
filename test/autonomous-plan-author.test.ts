import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { analyzeRun } from "../src/autonomous/analyze.ts";
import { createModelHooks } from "../src/autonomous/agent-hooks.ts";
import { createRun } from "../src/autonomous/create-run.ts";
import { validatePlan, validatePlanShape, type DesignPlan } from "../src/autonomous/plan.ts";
import { runWorkflow, type RunWorkflowOptions } from "../src/index.ts";

vi.mock("../src/index.ts", () => ({ runWorkflow: vi.fn() }));

it.each(["file", "reply", "repair"])("authors a plan via %s in isolation and binds it to approved requirements", async mode => {
	const root = resolve(import.meta.dirname, "..");
	const runDir = await mkdtemp(join(tmpdir(), "plan-author-"));
	try {
		const run = await createRun({ benchmarkDir: join(root, "examples/autonomous/led-pattern"), outDir: runDir, tools: {} });
		const control = JSON.parse(await readFile(join(root, "test/fixtures/autonomous/led-pattern-plan.json"), "utf8")) as DesignPlan;
		const inputs = await readdir(run.workspace);
		let calls = 0;
		vi.mocked(runWorkflow).mockImplementation(async (options: RunWorkflowOptions) => {
			calls++;
			expect(options.folder).not.toBe(run.workspace);
			expect(await readdir(options.folder)).toEqual(calls === 1 ? ["requirements.json", "spec"] : ["previous-plan.json", "requirements.json", "spec", "stray.txt"]);
			if (typeof options.workflow === "string") throw new Error("Expected an inline plan workflow.");
			expect(options.workflow.steps[0]).toMatchObject({ tools: ["read_file", "write_file"], protect: ["requirements.json", "spec/", "previous-plan.json"] });
			if (calls === 1) {
				// Field names the validator reads must be spelled out, or a worker invents its own.
				expect(options.workflow.task).toContain('"pins": ["<pin fact ID>"');
				expect(options.workflow.task).toContain('"ioStandard": "<I/O standard reference from requirements.json>"');
				expect(options.workflow.task).toContain("clocks[].name in requirements.json");
			}
			await writeFile(join(options.folder, "stray.txt"), "must remain isolated");
			const draft = JSON.stringify({
				...control, requirementsHash: "untrusted", traceability: control.traceability.map(row => ({ ...row, contentHash: "untrusted" })),
			});
			const traceDir = join(options.runsDir!, "worker");
			await mkdir(traceDir, { recursive: true });
			if (mode === "repair" && calls === 1) await writeFile(join(options.folder, "plan.json"), JSON.stringify({ ...control, top: "" }));
			else if (mode === "file") await writeFile(join(options.folder, "plan.json"), draft);
			else await writeFile(join(traceDir, "trace.jsonl"), JSON.stringify({
				type: "run_end", reason: "done", finalText: "```json\n" + draft + "\n```",
			}) + "\n");
			return { status: "done", round: 1, current: null, log: [], steps: [{
				stepId: "plan", status: "passed", round: 1, text: "", ms: 1, agentContext: { traceDir, skills: [] },
			}] };
		});
		const hooks = createModelHooks({ root, server: "test" });
		expect(hooks.authorPlan).toBeTypeOf("function");
		await hooks.authorPlan!({ runDir, workspace: run.workspace, manifest: run.manifest, remainingSeconds: 60 });
		expect(await readdir(run.workspace)).toEqual([...inputs, "design"].sort());
		const plan = JSON.parse(await readFile(join(run.workspace, "design/plan.json"), "utf8")) as DesignPlan;
		const analysis = await analyzeRun(runDir);
		expect(validatePlanShape(plan)).toEqual([]);
		expect(validatePlan(plan, { parsed: analysis.parsed!, status: analysis.status }).ok).toBe(true);
		expect(plan.requirementsHash).toBe(control.requirementsHash);
		expect(calls).toBe(mode === "repair" ? 2 : 1);
	} finally {
		await rm(runDir, { force: true, recursive: true });
	}
});
