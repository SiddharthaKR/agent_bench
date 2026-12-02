import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { listWorkflowStarters } from "../src/workflow-starters.ts";
import { validateWorkflow } from "../src/workflow.ts";

const roots: string[] = [];
async function setup() {
	const root = await mkdtemp(path.join(tmpdir(), "workflow-starters-"));
	roots.push(root);
	const dataDir = path.join(root, "user");
	await mkdir(path.join(root, "workflows"), { recursive: true });
	return { root, dataDir, engine: createEngine({ root, dataDir, defaultFolder: root }) };
}
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

describe("workflow starters", () => {
	it("keeps validated templates outside the normal workflow list until explicitly added", async () => {
		const { engine } = await setup();
		const starters = listWorkflowStarters();
		expect(starters.map((item) => item.id)).toEqual(["debug-reproduce-fix", "debug-output-wrong-zero"]);
		for (const starter of starters) expect(validateWorkflow(starter.workflow)).toEqual([]);
		expect(await engine.listWorkflows()).toEqual([]);
		expect((await engine.listWorkflowStarters!()).map((item) => item.id)).toEqual(starters.map((item) => item.id));
		expect(await engine.listWorkflows()).toEqual([]);
	});

	it("adds an idempotent user copy, supports deletion, and leaves the catalog available", async () => {
		const { dataDir, engine } = await setup();
		const added = await engine.addWorkflowStarter!("debug-reproduce-fix");
		expect(added.group).toBe("yours");
		expect(added.starterId).toBe("debug-reproduce-fix");
		expect((await engine.addWorkflowStarter!("debug-reproduce-fix")).id).toBe(added.id);
		expect((await engine.listWorkflows()).map((item) => [item.id, item.group])).toEqual([[added.id, "yours"]]);
		const saved = JSON.parse(await readFile(path.join(dataDir, "workflows", `${added.id}.json`), "utf8"));
		expect(saved.group).toBeUndefined();
		expect(saved.starterId).toBe("debug-reproduce-fix");
		await engine.deleteWorkflow(added.id);
		expect(await engine.listWorkflows()).toEqual([]);
		expect((await engine.listWorkflowStarters!()).some((item) => item.id === "debug-reproduce-fix")).toBe(true);
	});

	it("uses a collision-safe id without overwriting a user's workflow", async () => {
		const { dataDir, engine } = await setup();
		await mkdir(path.join(dataDir, "workflows"), { recursive: true });
		const existing = { id: "debug-reproduce-fix", name: "Mine", task: "", vars: {}, steps: [] };
		await writeFile(path.join(dataDir, "workflows", "debug-reproduce-fix.json"), JSON.stringify(existing));
		const added = await engine.addWorkflowStarter!("debug-reproduce-fix");
		expect(added.id).toBe("debug-reproduce-fix-2");
		expect(JSON.parse(await readFile(path.join(dataDir, "workflows", "debug-reproduce-fix.json"), "utf8"))).toEqual(existing);
	});

	it("orders the reproduce/fix gates before repair, regression, and optional Vivado", () => {
		const workflow = listWorkflowStarters().find((item) => item.id === "debug-reproduce-fix")!.workflow;
		const ids = workflow.steps.map((step) => step.id);
		const proof = workflow.steps.find((step) => step.id === "prove-failure");
		expect(proof?.type === "command" && proof.expectFailure).toBe(true);
		expect(ids.indexOf("prove-failure")).toBeLessThan(ids.indexOf("repair"));
		expect(ids.indexOf("regression")).toBeLessThan(ids.indexOf("vivado"));
		expect(workflow.vars.reproducer).toMatch(/^sim\//);
		const reproduce = workflow.steps.find((step) => step.id === "reproducer");
		expect(reproduce?.type).toBe("agent");
		if (reproduce?.type === "agent") {
			expect(reproduce.agent).toBe("testbench");
			expect(reproduce.skills).toBeUndefined();
			expect(reproduce.task).toMatch(/^THIS STEP IS REPRODUCTION ONLY/);
			expect(reproduce.task).toContain("Stop after confirming that failure");
			expect(reproduce.task).toContain("do not accidentally accept another transaction");
			expect(reproduce.tools).toEqual(["read_file", "tb_skeleton", "tb_checks", "run_sim", "calc_numbers"]);
		}
		expect(workflow.steps.find((step) => step.id === "vivado")?.enabled).toBe(false);
	});
});
