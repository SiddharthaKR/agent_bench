import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readAgentDetail } from "../src/agent-store.ts";
import { loadAgent } from "../src/agent.ts";
import { createEngine } from "../src/engine.ts";
import type { SessionEvent } from "../src/shared/api.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("propose_workflow tool", () => {
	it("is listed for general and fpga agents but off by default", async () => {
		const agentsDir = path.resolve("agents");
		const general = await readAgentDetail(agentsDir, "general");
		const fpga = await readAgentDetail(agentsDir, "fpga");
		expect(general.tools.find((t) => t.name === "propose_workflow")?.enabled).toBe(false);
		expect(fpga.tools.find((t) => t.name === "propose_workflow")?.enabled).toBe(false);
	});

	it("calls the draft path without saving or running, and attaches workflowDraft to the step event", async () => {
		const root = await makeTempDir("ab-pw-root-");
		const project = await makeTempDir("ab-pw-proj-");
		await mkdir(path.join(root, "agents", "helper"), { recursive: true });
		await writeFile(path.join(root, "agents", "helper", "agent.json"), JSON.stringify({
			name: "Helper",
			tools: ["read_file", "propose_workflow"],
		}));
		await writeFile(path.join(root, "agents", "helper", "prompt.md"), "Help.");
		await mkdir(path.join(root, "workflows"), { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers: {
				fast: { baseUrl: "http://127.0.0.1:19999/v1", model: "fast-model" },
				big: { baseUrl: "http://127.0.0.1:19999/v1", model: "big-model" },
			},
			draftServer: "big",
			commands: {},
		}));

		// Workflow agent steps must exclude propose_workflow
		const loaded = await loadAgent(path.join(root, "agents", "helper"));
		expect(loaded.specs.map((s) => s.name)).not.toContain("propose_workflow");

		let callCount = 0;
		const draftJson = JSON.stringify({
			id: "proposed-flow",
			name: "Proposed flow",
			task: "Run check",
			vars: {},
			steps: [{ id: "s1", name: "Check", type: "agent", agent: "helper", task: "{task}" }],
		});
		const fetchFn = (async () => {
			callCount++;
			if (callCount === 1) {
				return new Response(JSON.stringify({
					choices: [{ message: { content: "@tool propose_workflow\ngoal: Run a check\n@end" } }],
				}), { status: 200, headers: { "content-type": "application/json" } });
			}
			if (callCount === 2) {
				return new Response(JSON.stringify({
					choices: [{ message: { content: draftJson } }],
				}), { status: 200, headers: { "content-type": "application/json" } });
			}
			return new Response(JSON.stringify({
				choices: [{ message: { content: "Draft is ready." } }],
			}), { status: 200, headers: { "content-type": "application/json" } });
		}) as typeof fetch;

		const engine = createEngine({ root, defaultFolder: project, fetchFn });
		const session = await engine.createSession({
			agent: "helper",
			folder: project,
			server: "fast",
			askFirst: false,
		});

		const done = new Promise<void>((resolve) => {
			const off = session.subscribe((event) => {
				if (event.type === "status" && event.state === "idle") {
					off();
					resolve();
				}
			});
		});
		session.send("Please propose a workflow");
		await done;

		const step = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> =>
			e.type === "step" && e.tool === "propose_workflow" && e.status === "ok");
		expect(step).toBeDefined();
		expect(step?.workflowDraft?.ok).toBe(true);
		expect(step?.workflowDraft?.workflow.id).toBe("proposed-flow");
		// Never saved to workflows/
		expect(await readdir(path.join(root, "workflows"))).toEqual([]);
	});
});
