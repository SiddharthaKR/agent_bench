import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { loadAgent } from "../src/agent.ts";
import type { SessionEvent } from "../src/shared/api.ts";

let root: string;
let folder: string;
let agentDir: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "run-wf-tool-"));
	folder = path.join(root, "project");
	await mkdir(folder, { recursive: true });
	agentDir = path.join(root, "agents", "helper");
	await mkdir(agentDir, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Helper", tools: ["read_file", "run_workflow"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are a helper.");
	await mkdir(path.join(root, "workflows"), { recursive: true });
	await writeFile(path.join(root, "config.json"), JSON.stringify({
		commands: { compile: ["echo"], simulate: ["echo"] },
		servers: { local: { model: "test-model", baseUrl: "http://fake" } },
	}));
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

it("runs a fake workflow and returns status, one-line step results, and first failing step text capped at 40 lines", async () => {
	const longError = Array.from({ length: 60 }, (_, i) => `FAIL line ${i + 1}`).join("\n");
	await writeFile(path.join(root, "workflows", "wf-pass.json"), JSON.stringify({
		id: "wf-pass",
		name: "Pass WF",
		task: "default",
		vars: {},
		steps: [
			{ id: "s1", name: "Build", type: "command", command: ["echo", "pass"] },
			{ id: "s2", name: "Sim", type: "command", command: ["echo", "fail"] },
		],
	}));

	let callCount = 0;
	const engine = createEngine({
		root,
		defaultFolder: folder,
		exec: async (_cmd, args) => {
			if (args.includes("fail")) return { code: 1, stdout: longError, stderr: "", timedOut: false, notFound: false };
			return { code: 0, stdout: "built ok\n", stderr: "", timedOut: false, notFound: false };
		},
		fetchFn: async () => {
			callCount++;
			if (callCount === 1) {
				return Response.json({
					choices: [{
						message: {
							content: "@tool run_workflow\nworkflow: wf-pass\ntask: run it\n@end",
						},
						finish_reason: "stop",
					}],
				});
			}
			return Response.json({ choices: [{ message: { content: "Done." }, finish_reason: "stop" }] });
		},
	});

	const session = await engine.createSession({ agent: "helper", server: "local", folder, askFirst: false });
	const done = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send("Please run wf-pass");
	await done;

	const stepEvent = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "run_workflow");
	expect(stepEvent).toBeDefined();
	expect(stepEvent!.status).toBe("error");
	expect(stepEvent!.result).toContain("Status: failed");
	expect(stepEvent!.result).toContain("Build (passed):");
	expect(stepEvent!.result).toContain("Sim (failed):");
	const failLines = stepEvent!.result.split("First failure (Sim):\n")[1]?.trim().split("\n") ?? [];
	expect(failLines.length).toBeLessThanOrEqual(40);

	// Also appears in Past runs
	const savedDirs = await readdir(path.join(root, "runs", "workflow-runs"));
	expect(savedDirs).toHaveLength(1);
	const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", savedDirs[0]!, "run.json"), "utf8")) as { workflow: { id: string } };
	expect(saved.workflow.id).toBe("wf-pass");
});

it("stops the workflow run when session.stop() is called", async () => {
	await writeFile(path.join(root, "workflows", "wf-slow.json"), JSON.stringify({
		id: "wf-slow",
		name: "Slow WF",
		task: "default",
		vars: {},
		steps: [{ id: "s1", name: "Slow", type: "command", command: ["echo", "slow"] }],
	}));

	let execStarted = false;
	let execAborted = false;
	const engine = createEngine({
		root,
		defaultFolder: folder,
		exec: (_cmd, _args, opts) => new Promise((resolve) => {
			execStarted = true;
			opts.signal?.addEventListener("abort", () => {
				execAborted = true;
				resolve({ code: null, stdout: "", stderr: "", timedOut: false, notFound: false });
			}, { once: true });
		}),
		fetchFn: async () => Response.json({
			choices: [{
				message: { content: "@tool run_workflow\nworkflow: wf-slow\ntask: wait\n@end" },
				finish_reason: "stop",
			}],
		}),
	});

	const session = await engine.createSession({ agent: "helper", server: "local", folder, askFirst: false });
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send("Run slow");
	await expect.poll(() => execStarted).toBe(true);
	session.stop();
	await expect.poll(() => execAborted).toBe(true);
	await idle;
});

it("excludes run_workflow in plan mode and inside workflow agent steps", async () => {
	const prompts: string[] = [];
	const engine = createEngine({
		root,
		defaultFolder: folder,
		fetchFn: async (_url, init) => {
			const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
			prompts.push(body.messages.find((m) => m.role === "system")?.content ?? "");
			return Response.json({ choices: [{ message: { content: "Plan." }, finish_reason: "stop" }] });
		},
	});

	const session = await engine.createSession({ agent: "helper", server: "local", folder, askFirst: false, mode: "plan" } as Parameters<typeof engine.createSession>[0]);
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send("Make a plan");
	await idle;
	expect(prompts[0]).not.toContain("@tool run_workflow");

	// Workflow agent steps use loadAgent, which must exclude run_workflow
	const loaded = await loadAgent(agentDir);
	expect(loaded.specs.map((s) => s.name)).not.toContain("run_workflow");
});

it("returns a clear error for an unknown workflow id", async () => {
	let callCount = 0;
	const engine = createEngine({
		root,
		defaultFolder: folder,
		fetchFn: async () => {
			callCount++;
			if (callCount === 1) {
				return Response.json({
					choices: [{
						message: { content: "@tool run_workflow\nworkflow: no-such-wf\ntask: test\n@end" },
						finish_reason: "stop",
					}],
				});
			}
			return Response.json({ choices: [{ message: { content: "Okay." }, finish_reason: "stop" }] });
		},
	});

	const session = await engine.createSession({ agent: "helper", server: "local", folder, askFirst: false });
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send("Run missing");
	await idle;

	const stepEvent = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "run_workflow");
	expect(stepEvent?.status).toBe("error");
	expect(stepEvent?.result).toContain("Unknown workflow");
});
