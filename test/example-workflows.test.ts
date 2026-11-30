import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import type { Workflow } from "../src/shared/api.ts";
import { validateWorkflow } from "../src/workflow.ts";

const examples = ["example-network-packet-monitor.json", "example-rtl-waveform.json"];

it("ships runnable example workflows whose limited tools belong to their agent", async () => {
	for (const filename of examples) {
		const workflow = JSON.parse(fs.readFileSync(path.join(process.cwd(), "workflows", filename), "utf8")) as Workflow;
		expect(validateWorkflow(workflow), filename).toEqual([]);
		for (const step of workflow.steps) {
			if (step.type !== "agent" || !step.tools) continue;
			await expect(loadAgent(path.join(process.cwd(), "agents", step.agent), { overrides: { tools: step.tools } }), `${filename}: ${step.id}`).resolves.toBeDefined();
		}
	}
});
