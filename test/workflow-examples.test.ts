import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import type { Workflow } from "../src/shared/api.ts";
import { validateWorkflow } from "../src/workflow.ts";

it("ships a portable, read-only code review workflow that verifies findings in one step", async () => {
	const workflow: Workflow = JSON.parse(await readFile("examples/workflows/code-review.json", "utf8"));
	expect(validateWorkflow(workflow)).toEqual([]);
	expect(workflow.steps).toHaveLength(1);
	for (const step of workflow.steps) {
		expect(step.type).toBe("agent");
		if (step.type === "agent") {
			expect(step.agent).toBe("general");
			expect(step.task).toMatch(/reread each candidate/i);
			expect(step.task).toMatch(/do not (edit|change|modify)/i);
			expect(step.tools).toEqual(["read_file", "repo_map"]);
		}
	}
});

it("explains that the review example must be copied and deliberately run", async () => {
	const readme = await readFile("examples/workflows/README.md", "utf8");
	expect(readme).toContain("Copy");
	expect(readme).toContain("one-step");
	expect(readme).toContain("rereads and checks");
	expect(readme).toMatch(/select.*Run|Run.*select/i);
	expect(readme).toMatch(/does not run automatically|does not run (?:it )?on its own/i);
});
