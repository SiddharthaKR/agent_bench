import { expect, it, vi } from "vitest";
import { parseWorkflowArgs, workflowMain } from "../src/cli-workflow.ts";
import { runWorkflow } from "../src/index.ts";
import type { AgentStep } from "../src/shared/api.ts";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const required = ["--workflow", "flow.json", "--folder", "project", "--task", "Build it"];
it("parses protected paths", () => {
	expect(parseWorkflowArgs([...required, "--protect", "tb/a.v, spec.md"]).protect).toEqual(["tb/a.v", "spec.md"]);
});
it("parses required arguments and defaults", () => {
	expect(parseWorkflowArgs(required)).toEqual({ workflow: "flow.json", folder: "project", task: "Build it", server: "local", noPause: false, vars: {} });
});
it("parses repeated overrides, optional settings and a time limit", () => {
	expect(parseWorkflowArgs([...required, "--var", "design=old", "--var", "design=rtl/a=b.v", "--var", "empty=", "--server", "lab", "--model", "small", "--no-pause", "--max-seconds", "2.5"])).toMatchObject({ server: "lab", model: "small", noPause: true, maxSeconds: 2.5, vars: { design: "rtl/a=b.v", empty: "" } });
});
it("parses the error hint switches and leaves them unset by default", () => {
	expect(parseWorkflowArgs(required)).not.toHaveProperty("errorLibraryHints");
	expect(parseWorkflowArgs([...required, "--error-hints"]).errorLibraryHints).toBe(true);
	expect(parseWorkflowArgs([...required, "--no-error-hints"]).errorLibraryHints).toBe(false);
});
it("rejects missing values, malformed variables, unknown options and invalid limits", () => {
	for (const args of [[], [...required, "--model"], [...required, "--var", "bad"], [...required, "--var", "=x"], [...required, "--wrong", "x"], ...["0", "-1", "NaN", "Infinity"].map((value) => [...required, "--max-seconds", value])]) expect(() => parseWorkflowArgs(args)).toThrow();
});

it("runs command steps, applies vars, and automatically continues pauses", async () => {
	const folder = await mkdtemp(path.join(os.tmpdir(), "workflow-cli-"));
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		const file = path.join(folder, "flow.json");
		await writeFile(file, JSON.stringify({ id: "test", name: "Test", task: "Task", vars: { value: "old" }, steps: [
			{ id: "one", name: "Compile", type: "command", command: [process.execPath, "-e", "console.log(process.argv[1])", "{value}"], pause: true },
			{ id: "two", name: "Check", type: "command", command: [process.execPath, "-e", "process.exit(process.argv[1] === 'new' ? 0 : 1)", "{value}"] },
		] }));
		expect(await workflowMain(["--workflow", file, "--folder", folder, "--task", "Task", "--no-pause", "--var", "value=new"])).toBe(0);
		const stdout = log.mock.calls.map((call) => call.join(" ")).join("\n");
		expect(stdout).toContain("round 1 · step 1 Compile · passed");
		expect(stdout).toContain("\n  new\n");
		expect(stdout).toContain("round 1 · step 2 Check · passed");
		expect(stdout).toContain("round 1 · done");
		expect(await workflowMain(["--workflow", file, "--folder", folder, "--task", "Task"])).toBe(1);
		expect(log.mock.calls.some((call) => String(call[0]).includes("Paused."))).toBe(true);
	} finally { log.mockRestore(); await rm(folder, { recursive: true, force: true }); }
}, 30_000);

it.each([
	{ label: "another model on the same endpoint", retry: { model: "larger" }, server: "local", model: "larger" },
	{ label: "a specific model on the backup endpoint", retry: { server: "backup", model: "larger" }, server: "backup", model: "larger" },
	{ label: "the backup endpoint's default model", retry: { server: "backup" }, server: "backup", model: "backup-default" },
])("uses $label after a worker times out without a reply", async ({ retry, server, model }) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "factory-cli-fallback-"));
	try {
		const folder = path.join(root, "project");
		const primaryUrl = "http://primary.example/v1";
		const backupUrl = "http://backup.example/v1";
		await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await mkdir(path.join(folder, "checks"), { recursive: true });
		const files = {
			"config.json": JSON.stringify({ servers: { local: { baseUrl: primaryUrl, model: "primary-default" }, backup: { baseUrl: backupUrl, model: "backup-default" } } }),
			"agents/fpga/agent.json": JSON.stringify({ name: "FPGA", tools: ["write_file"] }),
			"agents/fpga/prompt.md": "Implement the change.",
			"project/counter.sv": "module counter; endmodule",
			"project/project.json": JSON.stringify({ commands: { acceptance: "node checks/pass.mjs" } }),
			"project/goal.json": JSON.stringify({ requirements: [{ id: "check", text: "Acceptance passes", checks: ["acceptance"] }] }),
			"project/checks/pass.mjs": "import { readFileSync } from 'node:fs'; process.exitCode = readFileSync('counter.sv','utf8').includes('assign count = 1;') ? 0 : 1;",
		};
		await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(root, file), text)));
		const requests: Array<{ url: string; model: string }> = [];
		const fetchFn: typeof fetch = async (url, init) => {
			const route = { url: String(url), model: JSON.parse(String(init?.body)).model as string };
			requests.push(route);
			if (route.model === "small") {
				const signal = init!.signal!;
				await new Promise<never>((_, reject) => {
					if (signal.aborted) reject(signal.reason);
					else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
				});
			}
			return new Response(JSON.stringify({
				choices: [{ message: { role: "assistant", content: "module counter(output wire count); assign count = 1; endmodule" }, finish_reason: "stop" }],
			}));
		};
		const worker: AgentStep = {
			id: "repair", name: "Repair", type: "agent", agent: "fpga", task: "{task}", model: "small",
			maxSeconds: 0.4, retry: { ...retry, maxSeconds: 5 },
			outputs: [{ name: "design", kind: "hdl_source", path: "counter.sv", required: true }], takeover: "default",
			// A timeout with no saved change fails the step without running checks (af9fcc6); the step retries itself on the fallback.
			onFail: { goTo: "repair", maxRounds: 2 },
		};
		const state = await runWorkflow({
			root, folder, task: "Drive the count output.", fetchFn,
			workflow: {
				id: "test", name: "Factory fallback", task: "", vars: {}, factory: { version: 1, mode: "yolo", goal: "goal.json" },
				steps: [worker, { id: "acceptance", name: "Acceptance", type: "command", projectCommand: "acceptance", onFail: { goTo: "repair", maxRounds: 2 } }],
			},
		});
		expect(state.status, state.log.join("\n")).toBe("done");
		expect(state.log).toContain("Repair: no change saved to its output files.");
		expect(state.log).toContain("Repair: recovered code from the reply into counter.sv.");
		expect(requests[0]).toEqual({ url: primaryUrl + "/chat/completions", model: "small" });
		expect(requests.length).toBeGreaterThan(1);
		for (const request of requests.slice(1)) {
			expect(request).toEqual({ url: (server === "local" ? primaryUrl : backupUrl) + "/chat/completions", model });
		}
		expect(state.factory?.attempts.map(attempt => [attempt.server, attempt.model])).toEqual([["local", "small"], [server, model]]);
		// No check runs on the unchanged timed-out design; acceptance runs once, on the fallback's saved change.
		expect(state.factory?.checks.map(check => check.passed)).toEqual([true]);
		expect(state.verifiedCandidate?.checkStepIds).toEqual(["acceptance"]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 20_000);

it("carries model request counts into factory evidence through the CLI adapter", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "factory-cli-count-"));
	try {
		const folder = path.join(root, "project");
		const agent = path.join(root, "agents", "fpga");
		await mkdir(agent, { recursive: true });
		await mkdir(path.join(folder, "checks"), { recursive: true });
		const files = {
			"config.json": JSON.stringify({ servers: { local: { baseUrl: "http://model.example/v1", model: "test-model" } } }),
			"agents/fpga/agent.json": JSON.stringify({ name: "FPGA", tools: ["read_file"] }),
			"agents/fpga/prompt.md": "Inspect the project.",
			"project/project.json": JSON.stringify({ commands: { acceptance: "node checks/pass.mjs" } }),
			"project/goal.json": JSON.stringify({ requirements: [{ id: "check", text: "Acceptance passes", checks: ["acceptance"] }] }),
			"project/checks/pass.mjs": "console.log('PASS');",
		};
		await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(root, file), text)));
		const fetchFn = vi.fn(async () => new Response(JSON.stringify({
			choices: [{ message: { role: "assistant", content: "Done" }, finish_reason: "stop" }],
		})));
		const state = await runWorkflow({
			root, folder, task: "Inspect the project", fetchFn,
			workflow: {
				id: "test", name: "Factory CLI", task: "", vars: {}, factory: { version: 1, mode: "yolo", goal: "goal.json" },
				steps: [
					{ id: "inspect", name: "Inspect", type: "agent", agent: "fpga", task: "{task}" },
					{ id: "acceptance", name: "Acceptance", type: "command", projectCommand: "acceptance" },
				],
			},
		});
		expect(state.status, state.log.join("\n")).toBe("done");
		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(state.factory?.attempts[0]?.modelCalls).toBe(1);
		expect(state.factory?.modelCalls).toBe(1);
	} finally { await rm(root, { recursive: true, force: true }); }
});

it.each([
	{ label: "by default", flags: {}, hinted: true },
	{ label: "unless errorLibraryHints is false", flags: { errorLibraryHints: false }, hinted: false },
])("shows the timing hint under a failing factory check $label", async ({ flags, hinted }) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "factory-cli-hints-"));
	try {
		const folder = path.join(root, "project");
		await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await mkdir(path.join(folder, "checks"), { recursive: true });
		const files = {
			"config.json": JSON.stringify({ servers: { local: { baseUrl: "http://model.example/v1", model: "test-model" } } }),
			"agents/fpga/agent.json": JSON.stringify({ name: "FPGA", tools: ["read_file"] }),
			"agents/fpga/prompt.md": "Inspect the project.",
			"project/project.json": JSON.stringify({ commands: { acceptance: "node checks/fail.mjs" } }),
			"project/goal.json": JSON.stringify({ requirements: [{ id: "check", text: "Acceptance passes", checks: ["acceptance"] }] }),
			"project/checks/fail.mjs": "for (const [t, e, g] of [[5, 1, 0], [6, 2, 1], [7, 3, 2]]) console.log(`cycle ${t}: q expected ${e}, got ${g}`); process.exitCode = 1;",
		};
		await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(root, file), text)));
		const fetchFn: typeof fetch = async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
		const state = await runWorkflow({
			root, folder, task: "Drive q.", fetchFn, ...flags,
			workflow: {
				id: "test", name: "Factory hints", task: "", vars: {}, factory: { version: 1, mode: "yolo", goal: "goal.json" },
				steps: [{ id: "repair", name: "Repair", type: "agent", agent: "fpga", task: "{task}" }, { id: "acceptance", name: "Acceptance", type: "command", projectCommand: "acceptance", onFail: { goTo: "repair", maxRounds: 1 } }],
			},
		});
		const text = JSON.stringify(state);
		expect(text.includes("late by 1 clock cycle")).toBe(hinted);
		expect(text).toContain("expected 1, got 0");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 20_000);

async function factoryFixture(prefix: string, project: object, check: string) {
	const root = await mkdtemp(path.join(os.tmpdir(), prefix));
	const folder = path.join(root, "project");
	await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
	await mkdir(path.join(folder, "checks"), { recursive: true });
	const files = {
		"config.json": JSON.stringify({ servers: { local: { baseUrl: "http://model.example/v1", model: "test-model", timeScale: 1 } } }),
		"agents/fpga/agent.json": JSON.stringify({ name: "FPGA", tools: ["read_file"] }),
		"agents/fpga/prompt.md": "Inspect the project.",
		"project/project.json": JSON.stringify(project),
		"project/goal.json": JSON.stringify({ requirements: [{ id: "check", text: "Acceptance passes", checks: ["acceptance"] }] }),
		"project/checks/check.mjs": check,
	};
	await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(root, file), text)));
	return { root, folder };
}
const factorySteps = [{ id: "repair", name: "Repair", type: "agent" as const, agent: "fpga", task: "{task}" }, { id: "acceptance", name: "Acceptance", type: "command" as const, projectCommand: "acceptance", onFail: { goTo: "repair", maxRounds: 1 } }];
const hintCheck = "for (const [t, e, g] of [[5, 1, 0], [6, 2, 1], [7, 3, 2]]) console.log(`cycle ${t}: q expected ${e}, got ${g}`); process.exitCode = 1;";

it.each([
	{ label: "workflow errorHints false turns hints off", factory: { errorHints: false }, flags: {}, hinted: false },
	{ label: "workflow errorHints unset keeps hints on", factory: {}, flags: {}, hinted: true },
	{ label: "the CLI switch wins over the workflow", factory: { errorHints: false }, flags: { errorLibraryHints: true }, hinted: true },
])("$label", async ({ factory, flags, hinted }) => {
	const { root, folder } = await factoryFixture("factory-hints-override-", { commands: { acceptance: "node checks/check.mjs" } }, hintCheck);
	try {
		const fetchFn: typeof fetch = async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
		const state = await runWorkflow({
			root, folder, task: "Drive q.", fetchFn, ...flags,
			workflow: { id: "test", name: "Hints", task: "", vars: {}, factory: { version: 1, mode: "yolo", goal: "goal.json", ...factory }, steps: factorySteps },
		});
		expect(JSON.stringify(state).includes("late by 1 clock cycle")).toBe(hinted);
	} finally { await rm(root, { recursive: true, force: true }); }
}, 20_000);

it("lets the workflow disable thinking and scale time over the server profile", async () => {
	const { root, folder } = await factoryFixture("factory-model-override-", { factory: { wallSeconds: 30 }, commands: { acceptance: "node checks/check.mjs" } }, "console.log('PASS');");
	try {
		const bodies: Record<string, unknown>[] = [];
		const fetchFn: typeof fetch = async (_url, init) => {
			bodies.push(JSON.parse(String(init?.body)));
			return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
		};
		const run = (factory: object) => runWorkflow({
			root, folder, task: "Go", fetchFn,
			workflow: { id: "test", name: "Model", task: "", vars: {}, factory: { version: 1, mode: "yolo", goal: "goal.json", ...factory }, steps: factorySteps.slice(0, 2) },
		});
		const scaled = await run({ think: false, timeScale: 4 });
		expect(bodies[0]).toMatchObject({ think: false });
		expect(scaled.factory!.deadline - Date.now()).toBeGreaterThan(100_000);
		const plain = await run({});
		expect(bodies.at(-1)).not.toHaveProperty("think");
		expect(plain.factory!.deadline - Date.now()).toBeLessThan(40_000);
	} finally { await rm(root, { recursive: true, force: true }); }
}, 20_000);
