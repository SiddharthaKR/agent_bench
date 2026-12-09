import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { parseProjectConfig } from "../src/project.ts";
import { applyStarter } from "../src/starters/index.ts";
import { validateWorkflow } from "../src/workflow.ts";

const execFileAsync = promisify(execFile);
let dir = "";

beforeAll(async () => {
	dir = await mkdtemp(path.join(os.tmpdir(), "factory-starter-"));
	await applyStarter(dir, "factory-project", {});
});
afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

async function hasIverilog(): Promise<boolean> {
	try {
		await execFileAsync("iverilog", ["-V"]);
		return true;
	} catch {
		return false;
	}
}

it("the factory starter writes a valid empty factory project", async () => {
	const project = parseProjectConfig(await readFile(path.join(dir, "project.json"), "utf8"));
	expect(project.ok).toBe(true);
	expect(validateWorkflow(JSON.parse(await readFile(path.join(dir, "workflow.json"), "utf8")))).toEqual([]);
	const goal = JSON.parse(await readFile(path.join(dir, "factory/goal.json"), "utf8"));
	expect(goal.goalChecks).toEqual(["simulation", "implementation"]);
});

it("the starter placeholders simulate with Icarus", async () => {
	if (!(await hasIverilog())) return;
	const { stdout } = await execFileAsync(process.execPath, ["checks/simulate.mjs"], { cwd: dir });
	expect(stdout).toContain("PASS");
}, 60_000);
