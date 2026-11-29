import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseProjectConfig } from "../src/project.ts";
import { validateWorkflow } from "../src/workflow.ts";
import { TUTORIAL_FILES, TUTORIAL_STEPS, freeTutorialFolder, tutorialWorkflow } from "../web/src/workflows/tutorial.ts";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function hasIverilog(): boolean {
	try { execFileSync("iverilog", ["-V"], { stdio: "ignore" }); return true; } catch { return false; }
}

function simulate(counter: string): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), "ab-tut-"));
	dirs.push(dir);
	for (const [name, text] of Object.entries(TUTORIAL_FILES)) writeFileSync(path.join(dir, name), text);
	writeFileSync(path.join(dir, "counter.v"), counter);
	execFileSync("iverilog", ["-g2012", "-o", "sim.out", "counter.v", "tb_counter.v"], { cwd: dir });
	return execFileSync("vvp", ["-l", "sim.log", "sim.out"], { cwd: dir, encoding: "utf8" });
}

const good = "module counter(input clk, input rst, input en, output reg [7:0] q);\nalways @(posedge clk) if (rst) q <= 0; else if (en) q <= q + 1;\nendmodule\n";
const noHold = "module counter(input clk, input rst, input en, output reg [7:0] q);\nalways @(posedge clk) if (rst) q <= 0; else q <= q + 1;\nendmodule\n";

it.runIf(hasIverilog())("the tutorial testbench passes a correct counter", () => {
	const out = simulate(good);
	expect(out).toContain("PASS");
	expect(out).not.toContain("FAIL");
});

it.runIf(hasIverilog())("the tutorial testbench catches a counter that ignores enable", () => {
	const out = simulate(noHold);
	expect(out).toContain("FAIL");
	expect(out).not.toContain("PASS");
});

it("the finished tutorial workflow is valid and uses the project's sim command", () => {
	const workflow = tutorialWorkflow();
	expect(validateWorkflow(workflow)).toEqual([]);
	expect(workflow.steps.map((s) => s.id)).toEqual(["rtl", "sim", "explain"]);
	expect(workflow.protect).toEqual(["{tb}"]);
	const project = parseProjectConfig(TUTORIAL_FILES["project.json"]!);
	expect(project.ok && project.config.commands.map((c) => c.name)).toEqual(["sim"]);
	// Step 3 cannot see step 2 output, so the sim command saves it to sim.log for step 3 to read.
	expect(project.ok && project.config.commands[0]!.run).toContain("vvp -l sim.log");
	expect(JSON.stringify(workflow.steps[2])).toContain("sim.log");
});

it("uses agents that ship with the app, and keeps each tour step short", async () => {
	const { existsSync } = await import("node:fs");
	for (const step of tutorialWorkflow().steps) if (step.type === "agent") expect(existsSync(path.join("agents", step.agent, "agent.json"))).toBe(true);
	for (const step of TUTORIAL_STEPS) expect(step.body.length).toBeLessThan(320);
});

it("points each workflow lesson at the exact control or step it explains", () => {
	expect(TUTORIAL_STEPS.map((step) => step.target ?? null)).toEqual([
		null,
		null,
		"workflow-selector",
		"task",
		"variables",
		"protect",
		"step:rtl",
		"step:sim",
		"step:explain",
		"run-button",
	]);
});

it("never reuses a folder that exists", () => {
	expect(freeTutorialFolder(() => false)).toBe("workflow-tutorial");
	expect(freeTutorialFolder((n) => n === "workflow-tutorial" || n === "workflow-tutorial-2")).toBe("workflow-tutorial-3");
});
