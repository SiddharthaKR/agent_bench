import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import type { Workflow } from "../src/shared/api.ts";
import { validateWorkflow } from "../src/workflow.ts";

const samplePath = "examples/rfsoc/rfsoc-asg-scope.json";

it.skipIf(!existsSync(samplePath))("loads the RFSoC board ASG/scope workflow and retries failed checks", async () => {
	const sample = await readFile(samplePath, "utf8");
	const workflow: Workflow = JSON.parse(sample);
	expect(validateWorkflow(workflow)).toEqual([]);
	const [edit, ...checks] = workflow.steps;
	expect(edit).toMatchObject({ id: "edit", type: "agent", skills: ["rfsoc-asg-scope", "vivado-batch"] });
	expect(checks.map(step => step.type === "command" && step.projectCommand)).toEqual([
		"xsim_asg", "xsim_scope", "validate_bd", "ooc_timing",
	]);
	for (const step of checks) expect(step.onFail).toEqual({ goTo: "edit", maxRounds: 2 });
});
