import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { parseProjectConfig } from "../src/project.ts";
import { validateWorkflow } from "../src/workflow.ts";

it("ships a valid empty factory template", async () => {
	const dir = "examples/factory/template/";
	const project = parseProjectConfig(await readFile(dir + "project.json", "utf8"));
	expect(project.ok).toBe(true);
	expect(validateWorkflow(JSON.parse(await readFile(dir + "workflow.json", "utf8")))).toEqual([]);
	const goal = JSON.parse(await readFile(dir + "factory/goal.json", "utf8"));
	expect(goal.goalChecks).toEqual(["simulation", "implementation"]);
});
