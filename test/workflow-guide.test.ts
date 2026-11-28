import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseProjectConfig } from "../src/project.ts";
import { validateWorkflow } from "../src/workflow.ts";

const guide = readFileSync(new URL("../docs/WORKFLOW-GUIDE.md", import.meta.url), "utf8");

// The guide's examples must stay valid as the code changes.
it("the workflow example in docs/WORKFLOW-GUIDE.md is a valid workflow", () => {
	const block = /```json workflow-example\n([\s\S]*?)```/.exec(guide);
	expect(block).not.toBeNull();
	expect(validateWorkflow(JSON.parse(block![1]!))).toEqual([]);
});

it("the project.json example in the guide parses and has a sim command", () => {
	const block = /```json\n(\{\s*"commands"[\s\S]*?)```/.exec(guide);
	const result = parseProjectConfig(block![1]!);
	expect(result.ok && result.config.commands.map((c) => c.name)).toEqual(["sim"]);
});

it("names only buttons and fields that exist in the workflow editor", () => {
	const ui = readFileSync(new URL("../web/src/workflows/StepCard.tsx", import.meta.url), "utf8") + readFileSync(new URL("../web/src/workflows/WorkflowsScreen.tsx", import.meta.url), "utf8");
	for (const label of ["New workflow", "Task for this run", "Add variable", "Add step", "Agent step, uses the model", "Command step, no model", "Command from project.json", "Project command name", "If it fails", "Most rounds", "Pause for me after this step", "Run only once, keep the result in later rounds", "Start from", "Stop after", "Custom command"]) {
		expect(ui, label).toContain(label);
	}
});
