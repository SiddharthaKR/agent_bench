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
	expect(await engine.listWorkflows()).toEqual([edited]);
	await engine.deleteWorkflow("flow");
	expect(await engine.listWorkflows()).toEqual([shipped]);
});
