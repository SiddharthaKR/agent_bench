import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import type { Workflow } from "../src/shared/api.ts";
import { validateWorkflow } from "../src/workflow.ts";

const docaPath = "examples/network/doca-flow-test.json";
const netnsPath = "examples/network/one-server-netns.json";

it.skipIf(!existsSync(docaPath))("loads the DOCA Flow test workflow and loops back to start_app at most 2 rounds", async () => {
	const raw = await readFile(docaPath, "utf8");
	const workflow: Workflow = JSON.parse(raw);
	expect(validateWorkflow(workflow)).toEqual([]);
	expect(workflow.vars).toMatchObject({
		sender: expect.any(String),
		receiver: expect.any(String),
		dpu: expect.any(String),
		iface: expect.any(String),
		app_cmd: expect.any(String),
		app_ready: expect.any(String),
		seconds: "10",
		expect: expect.any(String),
	});
	const startApp = workflow.steps.find((s) => s.id === "start_app");
	expect(startApp).toMatchObject({ id: "start_app", type: "agent", agent: "dpu" });
	if (startApp?.type === "agent") {
		expect(startApp.retry?.skills).toContain("doca-flow-test");
	}
	const expectStep = workflow.steps.find((s) => s.id === "expect");
	expect(expectStep?.onFail).toEqual({ goTo: "start_app", maxRounds: 2 });
});

it.skipIf(!existsSync(netnsPath))("loads the single-server netns workflow", async () => {
	const raw = await readFile(netnsPath, "utf8");
	const workflow: Workflow = JSON.parse(raw);
	expect(validateWorkflow(workflow)).toEqual([]);
	const stepIds = workflow.steps.map((s) => s.id);
	expect(stepIds).toContain("setup_netns");
	expect(stepIds).toContain("iperf");
	expect(stepIds).toContain("cleanup_netns");
});

it("finds both network example workflows on disk", () => {
	expect(existsSync(docaPath)).toBe(true);
	expect(existsSync(netnsPath)).toBe(true);
});
