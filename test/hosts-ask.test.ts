import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import { createWorkflowRun } from "../src/workflow.ts";
import { HostManager } from "../src/tools/hosts/index.ts";
import type { SessionEvent, Workflow } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "ab-hosts-ask-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	}
});

function sseResponse(events: string[]): Response {
	const stream = new ReadableStream({
		start(controller) {
			for (const chunk of events) controller.enqueue(new TextEncoder().encode(chunk));
			controller.close();
		},
	});
	return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function makeFakeFetch(replies: string[]): typeof fetch {
	let idx = 0;
	return async () => {
		const text = replies[idx++] ?? "Done.";
		const sse = [
			`data: ${JSON.stringify({ id: `c${idx}`, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`,
			`data: ${JSON.stringify({ id: `c${idx}`, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`,
			"data: [DONE]\n\n",
		];
		return sseResponse(sse);
	};
}

async function makeAgentDir(root: string): Promise<string> {
	const dir = path.join(root, "agent");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({
		name: "Test Net Agent",
		tools: ["host_run", "host_start", "host_stop"],
		maxTurns: 5,
	}));
	await writeFile(path.join(dir, "prompt.md"), "Test agent.");
	return dir;
}

describe("session host safety prompts and cleanup", () => {
	it("asks via proposal for non-measurement host_run commands and runs measurement commands without asking", async () => {
		const root = await makeTempDir();
		const ws = path.join(root, "ws");
		await mkdir(ws, { recursive: true });
		const agentDir = await makeAgentDir(root);
		const runsDir = path.join(root, "runs");

		const execCalls: string[] = [];
		const exec: Exec = async (_cmd, args) => {
			execCalls.push(args.join(" "));
			return { code: 0, stdout: "ok\n", stderr: "", timedOut: false, notFound: false };
		};

		const fetchFn = makeFakeFetch([
			"@tool host_run\nhost: srvA\ncmd: ping -c 1 10.0.0.2\n@end",
			"@tool host_run\nhost: srvA\ncmd: ./my_doca_app\n@end",
			"All done.",
		]);

		const session = await createSession({
			id: "s-host-1",
			agentDir,
			workspace: ws,
			server: { baseUrl: "http://127.0.0.1:1234", model: "test" },
			commands: { compile: [], simulate: [] },
			runsDir,
			askFirst: false,
			exec,
			fetchFn,
			hosts: { srvA: { ssh: "lab-a" } },
		} as Parameters<typeof createSession>[0]);

		const proposals: Extract<SessionEvent, { type: "proposal" }>[] = [];
		const done = new Promise<void>((resolve) => {
			session.subscribe((event) => {
				if (event.type === "proposal") {
					proposals.push(event);
					if (event.state === "pending") {
						queueMicrotask(() => session.resolve(event.id, true));
					}
				}
				if (event.type === "agent") resolve();
			});
		});

		session.send("Run ping then my_doca_app");
		await done;

		const pendingProposals = proposals.filter((p) => p.state === "pending");
		expect(pendingProposals.length).toBe(1);
		expect(pendingProposals[0]!.path).toContain("./my_doca_app");
		expect(execCalls.length).toBe(2);
		await session.close();
	});

	it("asks for measurement commands too when askRemote is true", async () => {
		const root = await makeTempDir();
		const ws = path.join(root, "ws");
		await mkdir(ws, { recursive: true });
		const agentDir = await makeAgentDir(root);
		const runsDir = path.join(root, "runs");

		const exec: Exec = async () => ({ code: 0, stdout: "ok\n", stderr: "", timedOut: false, notFound: false });
		const fetchFn = makeFakeFetch([
			"@tool host_run\nhost: srvA\ncmd: ping -c 1 10.0.0.2\n@end",
			"Done.",
		]);

		const session = await createSession({
			id: "s-host-2",
			agentDir,
			workspace: ws,
			server: { baseUrl: "http://127.0.0.1:1234", model: "test" },
			commands: { compile: [], simulate: [] },
			runsDir,
			askFirst: false,
			askRemote: true,
			exec,
			fetchFn,
			hosts: { srvA: { ssh: "lab-a" } },
		} as Parameters<typeof createSession>[0]);

		const proposals: Extract<SessionEvent, { type: "proposal" }>[] = [];
		const done = new Promise<void>((resolve) => {
			session.subscribe((event) => {
				if (event.type === "proposal") {
					proposals.push(event);
					if (event.state === "pending") {
						queueMicrotask(() => session.resolve(event.id, true));
					}
				}
				if (event.type === "agent") resolve();
			});
		});

		session.send("Ping");
		await done;

		const pendingProposals = proposals.filter((p) => p.state === "pending");
		expect(pendingProposals.length).toBe(1);
		expect(pendingProposals[0]!.path).toContain("ping -c 1 10.0.0.2");
		await session.close();
	});

	it("stops started host processes when session stops or closes", async () => {
		const root = await makeTempDir();
		const ws = path.join(root, "ws");
		await mkdir(ws, { recursive: true });
		const agentDir = await makeAgentDir(root);
		const runsDir = path.join(root, "runs");

		const stoppedScripts: string[] = [];
		const exec: Exec = async (_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("command -v tmux")) {
				return { code: 0, stdout: "BACKEND=tmux\n", stderr: "", timedOut: false, notFound: false };
			}
			if (script.includes("tmux kill-session")) {
				stoppedScripts.push(script);
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		};
		const fetchFn = makeFakeFetch([
			"@tool host_start\nhost: srvA\ncmd: iperf3 -s\nname: iperf-srv\n@end",
			"Started.",
		]);

		const session = await createSession({
			id: "s-host-3",
			agentDir,
			workspace: ws,
			server: { baseUrl: "http://127.0.0.1:1234", model: "test" },
			commands: { compile: [], simulate: [] },
			runsDir,
			askFirst: false,
			exec,
			fetchFn,
			hosts: { srvA: { ssh: "lab-a" } },
		} as Parameters<typeof createSession>[0]);

		await new Promise<void>((resolve) => {
			session.subscribe((event) => {
				if (event.type === "agent") resolve();
			});
			session.send("Start iperf3");
		});

		await session.close();
		// Give async stopAll a tick
		await new Promise((r) => setTimeout(r, 50));
		expect(stoppedScripts.length).toBe(1);
	});

	it("workflow run stops started host processes when it finishes", async () => {
		const ws = await makeTempDir();
		const stopped: string[] = [];
		const exec: Exec = async (_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("command -v tmux")) return { code: 0, stdout: "BACKEND=tmux\n", stderr: "", timedOut: false, notFound: false };
			if (script.includes("tmux kill-session")) stopped.push(script);
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		};
		const hostManager = new HostManager(ws);
		const workflow: Workflow = {
			id: "wf-host-1",
			name: "WF",
			task: "T",
			vars: {},
			steps: [{ id: "s1", type: "agent", name: "Run", agent: "fpga", task: "Do it" }],
		};
		const run = createWorkflowRun("r-host-1", workflow, "T", {
			workspace: ws,
			exec,
			hostManager,
			hosts: { srvA: { ssh: "lab-a" } },
			runAgent: async () => {
				await hostManager.start("srvA", "iperf3 -s", "wf-srv", {
					workspace: ws,
					exec,
					commands: { compile: [], simulate: [] },
					hosts: { srvA: { ssh: "lab-a" } },
					hostManager,
				});
				return { ok: true, text: "ok" };
			},
		} as Parameters<typeof createWorkflowRun>[3]);

		await new Promise<void>((resolve) => {
			run.subscribe((ev) => {
				if (ev.type === "state" && ev.state.status === "done") resolve();
			});
			run.start();
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(stopped.length).toBe(1);
	});
});
