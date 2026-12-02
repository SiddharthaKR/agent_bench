import { readFileSync } from "node:fs";
import { createEngine } from "../src/engine.ts";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "project-test-"));
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });

it("saves an override in user data and reveals the shipped workflow after deletion", async () => {
	const dataDir = path.join(root, "user");
	const engine = createEngine({ root, dataDir, defaultFolder: root });
	const shipped = { id: "flow", name: "Shipped", task: "", vars: {}, steps: [] };
	const edited = { ...shipped, name: "Edited" };
	mkdirSync(path.join(root, "workflows"));
	const installed = path.join(root, "workflows/flow.json");
	writeFileSync(installed, JSON.stringify(shipped));
	await engine.saveWorkflow(edited);
	expect(JSON.parse(readFileSync(installed, "utf8"))).toEqual(shipped);
	expect(await engine.listWorkflows()).toEqual([{ ...edited, group: "yours" }]);
	await engine.deleteWorkflow("flow");
	expect(await engine.listWorkflows()).toEqual([{ ...shipped, group: "starters" }]);
});

it("assigns group from workflow source folder, ignores group in JSON, and omits group when saving", async () => {
	const dataDir = path.join(root, "user");
	const starterDir = path.join(root, "workflows");
	const exampleDir = path.join(root, "examples", "zcu208");
	const evalDir = path.join(root, "examples", "eval", "workflows");
	const userDir = path.join(dataDir, "workflows");
	mkdirSync(starterDir, { recursive: true });
	mkdirSync(exampleDir, { recursive: true });
	mkdirSync(evalDir, { recursive: true });
	mkdirSync(userDir, { recursive: true });

	writeFileSync(path.join(starterDir, "s.json"), JSON.stringify({ id: "s", name: "Starter", task: "", vars: {}, steps: [], group: "yours" }));
	writeFileSync(path.join(exampleDir, "ex.json"), JSON.stringify({ id: "ex", name: "Example", task: "", vars: {}, steps: [], group: "evaluation" }));
	writeFileSync(path.join(evalDir, "ev.json"), JSON.stringify({ id: "ev", name: "Eval", task: "", vars: {}, steps: [], group: "starters" }));
	writeFileSync(path.join(userDir, "u.json"), JSON.stringify({ id: "u", name: "User", task: "", vars: {}, steps: [], group: "examples" }));

	const engine = createEngine({
		root,
		dataDir,
		extraWorkflowDirs: [exampleDir, evalDir],
		defaultFolder: root,
	});

	const loaded = await engine.listWorkflows();
	expect(loaded.map((w) => [w.id, w.group])).toEqual([
		["ev", "evaluation"],
		["ex", "examples"],
		["s", "starters"],
		["u", "yours"],
	]);

	await engine.saveWorkflow({ id: "ex", name: "Example copy", task: "", vars: {}, steps: [], group: "examples" });
	const savedJson = JSON.parse(readFileSync(path.join(userDir, "ex.json"), "utf8")) as Record<string, unknown>;
	expect("group" in savedJson).toBe(false);

	const afterSave = await engine.listWorkflows();
	expect(afterSave.find((w) => w.id === "ex")?.group).toBe("yours");
});

it("groups generated evaluation workflows with the other evaluation workflows", async () => {
	const dataDir = path.join(root, "user");
	const generatedEvalDir = path.join(dataDir, "runs", "eval-workflows");
	mkdirSync(path.join(root, "workflows"), { recursive: true });
	mkdirSync(generatedEvalDir, { recursive: true });
	writeFileSync(path.join(generatedEvalDir, "model-hardware.json"), JSON.stringify({
		id: "model-hardware", name: "Evaluate model and hardware performance", task: "", vars: {}, steps: [],
	}));

	const engine = createEngine({ root, dataDir, extraWorkflowDirs: [generatedEvalDir], defaultFolder: root });
	expect((await engine.listWorkflows()).find((workflow) => workflow.id === "model-hardware")?.group).toBe("evaluation");
});
