import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { createAppServer } from "../src/server/http.ts";
import { createSession } from "../src/session.ts";
import type { CreateSessionRequest, RunWorkflowRequest } from "../src/shared/api.ts";
import type { Engine } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

const tempDirs: string[] = [];
const servers: ReturnType<typeof createAppServer>[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (servers.length > 0) {
		await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
	}
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("harness switches HTTP validation and forwarding", () => {
	it("rejects non-boolean harness switches on POST /api/sessions and POST /api/runs and forwards booleans", async () => {
		const seenSession: CreateSessionRequest[] = [];
		const seenRun: RunWorkflowRequest[] = [];
		const fakeEngine: Engine = {
			config: async () => ({ agents: [], servers: [], defaultFolder: process.cwd() }),
			createSession: async (req) => {
				seenSession.push(req);
				return {
					id: "s1",
					events: [],
					subscribe: () => () => {},
					send: async () => {},
					answer: () => false,
					stop: () => {},
					resolve: () => true,
					setAskFirst: () => {},
				};
			},
			listWorkflows: async () => [],
			saveWorkflow: async () => {},
			deleteWorkflow: async () => {},
			createWorkflowRun: async (req) => {
				seenRun.push(req);
				return {
					id: "r1",
					events: [],
					state: { status: "idle", round: 0, current: null, steps: [], log: [] },
					subscribe: () => () => {},
					start: () => {},
					resume: () => {},
					answer: () => false,
					stop: () => {},
				};
			},
		};
		const server = createAppServer(fakeEngine);
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		for (const field of ["ipPins", "compileAfterEdit", "vivadoLogDigest", "askRemote"] as const) {
			const badSession = await fetch(`${base}/api/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ agent: "fpga", folder: process.cwd(), server: "local", askFirst: false, [field]: "no" }),
			});
			expect(badSession.status).toBe(400);

			const badRun = await fetch(`${base}/api/runs`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					workflow: { id: "w", name: "W", task: "T", vars: {}, steps: [] },
					folder: process.cwd(),
					server: "local",
					task: "T",
					[field]: "no",
				}),
			});
			expect(badRun.status).toBe(400);
		}
		for (const field of ["projectContext", "verifyAfterEdit"] as const) {
			const response = await fetch(`${base}/api/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ agent: "fpga", folder: process.cwd(), server: "local", askFirst: false, [field]: "no" }),
			});
			expect(response.status).toBe(400);
		}

		const okSession = await fetch(`${base}/api/sessions`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agent: "fpga", folder: process.cwd(), server: "local", askFirst: false, ipPins: false, compileAfterEdit: false, vivadoLogDigest: false, projectContext: false, verifyAfterEdit: false }),
		});
		expect(okSession.status).toBe(200);
		expect(seenSession[0]).toMatchObject({ ipPins: false, compileAfterEdit: false, vivadoLogDigest: false, projectContext: false, verifyAfterEdit: false });

		const okRun = await fetch(`${base}/api/runs`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				workflow: { id: "w", name: "W", task: "T", vars: {}, steps: [] },
				folder: process.cwd(),
				server: "local",
				task: "T",
				ipPins: false,
				compileAfterEdit: false,
				vivadoLogDigest: false,
			}),
		});
		expect(okRun.status).toBe(200);
		expect(seenRun[0]).toMatchObject({ ipPins: false, compileAfterEdit: false, vivadoLogDigest: false });
	});
});

function sseText(text: string): Response {
	const body = [
		`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`,
		"data: [DONE]\n\n",
	].join("");
	return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function sseToolWrite(file: string, content: string): Response {
	const body = [
		`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "write_file", arguments: JSON.stringify({ path: file, content }) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`,
		"data: [DONE]\n\n",
	].join("");
	return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("global harness switches override agent and workflow step defaults", () => {
	it("turns off IP pins up front and compile-after-edit in a session even for fpga with agent.json true", async () => {
		const root = await makeTempDir("harness-sess-");
		const agentDir = path.join(root, "fpga");
		const workspace = path.join(root, "ws");
		const runsDir = path.join(root, "runs");
		await mkdir(agentDir, { recursive: true });
		await mkdir(workspace, { recursive: true });
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["write_file"], ipPins: true, compileAfterEdit: true }));
		await writeFile(path.join(agentDir, "prompt.md"), "You are FPGA.");
		await writeFile(path.join(workspace, "bd.tcl"), "create_bd_cell -vlnv xilinx.com:ip:axi_dma:7.1 dma\n");

		const seenBodies: { messages: { role: string; content: string }[] }[] = [];
		let call = 0;
		const fetchFn: typeof fetch = async (_url, init) => {
			seenBodies.push(JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] });
			call++;
			return call === 1 ? sseToolWrite("top.v", "module top; endmodule\n") : sseText("Done.");
		};
		const compileCalls: string[] = [];
		const exec: Exec = async (cmd, args) => {
			compileCalls.push([cmd, ...args].join(" "));
			return { code: 0, stdout: "", stderr: "", notFound: false, timedOut: false };
		};

		const session = await createSession({
			id: "s-off",
			agentDir,
			workspace,
			server: { baseUrl: "http://127.0.0.1:9", model: "m" },
			commands: { compile: ["iverilog", "-g2012", "-Wall", "{files}"], simulate: [] },
			vivadoRoot: path.resolve("test/fixtures/vivado"),
			runsDir,
			askFirst: false,
			ipPins: false,
			compileAfterEdit: false,
			exec,
			fetchFn,
		});
		const done = new Promise<void>((resolve) => {
			let worked = false;
			const off = session.subscribe((ev) => {
				if (ev.type === "status") {
					if (ev.state !== "idle") worked = true;
					else if (worked) { off(); resolve(); }
				}
			});
		});
		await session.send("Build axi_dma top.v");
		await done;
		const userMsg = seenBodies[0]?.messages.find((m) => m.role === "user")?.content ?? "";
		expect(userMsg).toBe("Build axi_dma top.v");
		expect(userMsg).not.toContain("IP pin reference");
		expect(compileCalls).toEqual([]);
	});

	it("turns off IP pins and compile-after-edit in a workflow run even when the step sets them true", async () => {
		const root = await makeTempDir("harness-wf-");
		const agentDir = path.join(root, "agents", "fpga");
		const workspace = path.join(root, "ws");
		const runsDir = path.join(root, "runs");
		const workflowsDir = path.join(root, "workflows");
		await mkdir(agentDir, { recursive: true });
		await mkdir(workspace, { recursive: true });
		await mkdir(workflowsDir, { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers: { local: { baseUrl: "http://127.0.0.1:9", model: "m" } },
			commands: { compile: ["iverilog", "-g2012", "-Wall", "{files}"], simulate: [] },
			vivado: { root: path.resolve("test/fixtures/vivado") },
		}));
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["write_file"], ipPins: true, compileAfterEdit: true }));
		await writeFile(path.join(agentDir, "prompt.md"), "You are FPGA.");
		await writeFile(path.join(workspace, "bd.tcl"), "create_bd_cell -vlnv xilinx.com:ip:axi_dma:7.1 dma\n");

		const seenBodies: { messages: { role: string; content: string }[] }[] = [];
		let call = 0;
		const fetchFn: typeof fetch = async (_url, init) => {
			seenBodies.push(JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] });
			call++;
			return call === 1 ? sseToolWrite("top.v", "module top; endmodule\n") : sseText("Done.");
		};
		const compileCalls: string[] = [];
		const exec: Exec = async (cmd, args) => {
			compileCalls.push([cmd, ...args].join(" "));
			return { code: 0, stdout: "", stderr: "", notFound: false, timedOut: false };
		};

		const engine = createEngine({
			root,
			agentsDirs: [path.join(root, "agents")],
			defaultFolder: workspace,
			exec,
			fetchFn,
		});
		const run = await engine.createWorkflowRun({
			workflow: {
				id: "w1",
				name: "W1",
				task: "Build axi_dma",
				vars: {},
				steps: [{ id: "s1", name: "S1", type: "agent", agent: "fpga", task: "{task}", ipPins: true, compileAfterEdit: true }],
			},
			folder: workspace,
			server: "local",
			task: "Build axi_dma",
			ipPins: false,
			compileAfterEdit: false,
		});
		await new Promise<void>((resolve) => {
			const unsub = run.subscribe((ev) => {
				if (ev.type === "state" && ev.state.status !== "running") {
					unsub();
					resolve();
				}
			});
			run.start();
		});
		const userMsg = seenBodies[0]?.messages.find((m) => m.role === "user")?.content ?? "";
		expect(userMsg).toBe("Build axi_dma");
		expect(userMsg).not.toContain("IP pin reference");
		expect(compileCalls).toEqual([]);
	});

	it("enables compile-after-edit for fpga in a workflow run when global switch is true and step/agent omit it, and keeps it off when global is undefined", async () => {
		const root = await makeTempDir("harness-wf-on-");
		const agentDir = path.join(root, "agents", "fpga");
		const workspace = path.join(root, "ws");
		await mkdir(agentDir, { recursive: true });
		await mkdir(workspace, { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers: { local: { baseUrl: "http://127.0.0.1:9", model: "m" } },
			commands: { compile: ["iverilog", "-g2012", "-Wall", "{files}"], simulate: [] },
		}));
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["write_file"] }));
		await writeFile(path.join(agentDir, "prompt.md"), "You are FPGA.");

		const runWithGlobal = async (compileAfterEdit: boolean | undefined) => {
			let call = 0;
			const fetchFn: typeof fetch = async () => {
				call++;
				return call === 1 ? sseToolWrite("top.v", "module top; endmodule\n") : sseText("Done.");
			};
			const compileCalls: string[] = [];
			const exec: Exec = async (cmd, args) => {
				compileCalls.push([cmd, ...args].join(" "));
				return { code: 0, stdout: "", stderr: "", notFound: false, timedOut: false };
			};
			const engine = createEngine({ root, agentsDirs: [path.join(root, "agents")], defaultFolder: workspace, exec, fetchFn });
			const run = await engine.createWorkflowRun({
				workflow: { id: "w1", name: "W1", task: "Build", vars: {}, steps: [{ id: "s1", name: "S1", type: "agent", agent: "fpga", task: "{task}" }] },
				folder: workspace,
				server: "local",
				task: "Build",
				compileAfterEdit,
			});
			await new Promise<void>((resolve) => {
				const unsub = run.subscribe((ev) => {
					if (ev.type === "state" && ev.state.status !== "running") { unsub(); resolve(); }
				});
				run.start();
			});
			return compileCalls;
		};

		expect(await runWithGlobal(true)).toHaveLength(1);
		expect(await runWithGlobal(undefined)).toEqual([]);
	});
});
