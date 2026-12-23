import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.ts";
import { createEngine } from "../src/engine.ts";
import { checkServerReachable, isCheckTool } from "../src/escalate.ts";
import type { ServerConfig } from "../src/model.ts";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";

const tempDirs: string[] = [];
const httpServers: http.Server[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

async function makeAgentDir(base: string, escalate?: string[]): Promise<string> {
	const dir = path.join(base, "agent");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({
		name: "FPGA",
		tools: ["read_file", "write_file", "compile", "run_sim"],
		maxTurns: 15,
		...(escalate !== undefined ? { escalate } : {}),
	}));
	await writeFile(path.join(dir, "prompt.md"), "You are an FPGA agent.");
	return dir;
}

interface FakeModelRequest {
	model: string;
	messages: { role: string; content: string }[];
}

async function startFakeModelServer(options: {
	models: string[];
	onChat: (req: FakeModelRequest, callIndex: number) => string;
}): Promise<{ baseUrl: string; requests: FakeModelRequest[] }> {
	const requests: FakeModelRequest[] = [];
	const server = http.createServer(async (req, res) => {
		if (req.method === "GET" && req.url === "/v1/models") {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ object: "list", data: options.models.map((id) => ({ id })) }));
			return;
		}
		if (req.method === "POST" && req.url === "/v1/chat/completions") {
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(chunk as Buffer);
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as FakeModelRequest;
			const idx = requests.length;
			requests.push(body);
			const content = options.onChat(body, idx);
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({
				choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
				usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
			}));
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	httpServers.push(server);
	const { port } = server.address() as AddressInfo;
	return { baseUrl: `http://127.0.0.1:${port}/v1`, requests };
}

afterEach(async () => {
	while (httpServers.length > 0) {
		await new Promise<void>((resolve) => httpServers.pop()!.close(() => resolve()));
	}
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("isCheckTool", () => {
	it("recognises built-in check tools, Vivado commands, timing, and project command tools", () => {
		expect(isCheckTool("compile")).toBe(true);
		expect(isCheckTool("run_sim")).toBe(true);
		expect(isCheckTool("lint")).toBe(true);
		expect(isCheckTool("check")).toBe(true);
		expect(isCheckTool("judge")).toBe(true);
		expect(isCheckTool("timing")).toBe(true);
		expect(isCheckTool("synth")).toBe(true);
		expect(isCheckTool("vivado_synth")).toBe(true);
		expect(isCheckTool("my_custom_check", new Set(["my_custom_check"]))).toBe(true);
		expect(isCheckTool("read_file")).toBe(false);
		expect(isCheckTool("write_file")).toBe(false);
	});
});

describe("checkServerReachable", () => {
	it("returns true when /models lists the server model, and false when not loaded or unreachable", async () => {
		const fake = await startFakeModelServer({ models: ["big-model"], onChat: () => "ok" });
		expect((await checkServerReachable({ baseUrl: fake.baseUrl, model: "big-model" })).ok).toBe(true);
		const notLoaded = await checkServerReachable({ baseUrl: fake.baseUrl, model: "missing-model" });
		expect(notLoaded.ok).toBe(false);
		const down = await checkServerReachable({ baseUrl: "http://127.0.0.1:1/v1", model: "big-model" });
		expect(down.ok).toBe(false);
	});
});

describe("escalation in runAgent", () => {
	it("escalates after the second failed check, passes full history, stays on the big server, and records switch", async () => {
		const dir = await makeTempDir("esc-agent-");
		const workspace = path.join(dir, "proj");
		const runsDir = path.join(dir, "runs");
		await mkdir(workspace, { recursive: true });
		await writeFile(path.join(workspace, "a.v"), "module a; endmodule\n");
		const agentDir = await makeAgentDir(dir, ["big"]);

		const small = await startFakeModelServer({
			models: ["small-model"],
			onChat: (_req, idx) => {
				if (idx === 0) return "@tool compile\nfiles: a.v\n@end";
				if (idx === 1) return "@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end";
				if (idx === 2) return "@tool compile\nfiles: a.v\n@end";
				return "small should not be called again";
			},
		});
		const big = await startFakeModelServer({
			models: ["big-model"],
			onChat: (_req, idx) => {
				if (idx === 0) return "@tool compile\nfiles: a.v\n@end";
				return "Fixed and compiled on big model.";
			},
		});

		let compileAttempts = 0;
		const exec: Exec = async () => {
			compileAttempts++;
			if (compileAttempts <= 2) return { code: 1, stdout: "", stderr: "a.v:1: syntax error", timedOut: false, notFound: false };
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		};

		const servers: Record<string, ServerConfig> = {
			small: { baseUrl: small.baseUrl, model: "small-model" },
			big: { baseUrl: big.baseUrl, model: "big-model" },
		};
		const steps: string[] = [];
		const result = await runAgent({
			agentDir,
			workspace,
			task: "Fix a.v",
			server: servers.small!,
			serverName: "small",
			servers,
			escalate: true,
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			exec,
			onStep: (line) => steps.push(line),
		});

		expect(result.reason).toBe("done");
		expect(result.server).toBe("big");
		expect(result.model).toBe("big-model");
		expect(small.requests).toHaveLength(3);
		expect(big.requests).toHaveLength(2);
		// Full history passed to big server on its first request (system + user + 3 assistant + 3 tool results = 8).
		expect(big.requests[0]!.messages.length).toBeGreaterThanOrEqual(8);
		expect(steps).toContain("Moved to big (big-model) after 2 failed checks");

		const traceRaw = await readFile(path.join(result.traceDir, "trace.jsonl"), "utf8");
		const traceEvents = traceRaw.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
		expect(traceEvents.some((e) => e.type === "escalate" && e.toServer === "big" && e.toModel === "big-model")).toBe(true);
		const summary = JSON.parse(await readFile(path.join(result.traceDir, "summary.json"), "utf8")) as Record<string, unknown>;
		expect(summary.server).toBe("big");
		expect(summary.model).toBe("big-model");
	});

	it("skips an unreachable server with one log line and moves to the next reachable one", async () => {
		const dir = await makeTempDir("esc-skip-");
		const workspace = path.join(dir, "proj");
		const runsDir = path.join(dir, "runs");
		await mkdir(workspace, { recursive: true });
		await writeFile(path.join(workspace, "a.v"), "module a; endmodule\n");
		const agentDir = await makeAgentDir(dir, ["down", "big"]);

		const small = await startFakeModelServer({
			models: ["small-model"],
			onChat: (_req, idx) => {
				if (idx === 0) return "@tool compile\nfiles: a.v\n@end";
				if (idx === 1) return "@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end";
				return "@tool compile\nfiles: a.v\n@end";
			},
		});
		const big = await startFakeModelServer({
			models: ["big-model"],
			onChat: () => "Done on big.",
		});

		const exec: Exec = async () => ({ code: 1, stdout: "", stderr: "error", timedOut: false, notFound: false });
		const servers: Record<string, ServerConfig> = {
			small: { baseUrl: small.baseUrl, model: "small-model" },
			down: { baseUrl: "http://127.0.0.1:1/v1", model: "down-model" },
			big: { baseUrl: big.baseUrl, model: "big-model" },
		};
		const steps: string[] = [];
		const result = await runAgent({
			agentDir,
			workspace,
			task: "Fix a.v",
			server: servers.small!,
			serverName: "small",
			servers,
			escalate: true,
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			exec,
			onStep: (line) => steps.push(line),
		});

		expect(result.server).toBe("big");
		expect(result.model).toBe("big-model");
		expect(steps.some((s) => s.includes("down") && /skip/i.test(s))).toBe(true);
		expect(steps).toContain("Moved to big (big-model) after 2 failed checks");
	});

	it("does not escalate when the switch is off or the escalate list is empty", async () => {
		const dir = await makeTempDir("esc-off-");
		const workspace = path.join(dir, "proj");
		const runsDir = path.join(dir, "runs");
		await mkdir(workspace, { recursive: true });
		await writeFile(path.join(workspace, "a.v"), "module a; endmodule\n");
		const agentWithList = await makeAgentDir(dir, ["big"]);
		const agentEmpty = path.join(dir, "agent-empty");
		await mkdir(agentEmpty, { recursive: true });
		await writeFile(path.join(agentEmpty, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["compile"], escalate: [] }));
		await writeFile(path.join(agentEmpty, "prompt.md"), "You are an FPGA agent.");

		const small = await startFakeModelServer({
			models: ["small-model"],
			onChat: (_req, idx) => (idx < 2 ? "@tool compile\nfiles: a.v\n@end" : "Finished on small."),
		});
		const big = await startFakeModelServer({
			models: ["big-model"],
			onChat: () => "Should not be called.",
		});

		const exec: Exec = async () => ({ code: 1, stdout: "", stderr: "error", timedOut: false, notFound: false });
		const servers: Record<string, ServerConfig> = {
			small: { baseUrl: small.baseUrl, model: "small-model" },
			big: { baseUrl: big.baseUrl, model: "big-model" },
		};

		const offResult = await runAgent({
			agentDir: agentWithList,
			workspace,
			task: "Fix a.v",
			server: servers.small!,
			serverName: "small",
			servers,
			escalate: false,
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			exec,
		});
		expect(offResult.model).toBe("small-model");
		expect(big.requests).toHaveLength(0);

		const emptyResult = await runAgent({
			agentDir: agentEmpty,
			workspace,
			task: "Fix a.v",
			server: servers.small!,
			serverName: "small",
			servers,
			escalate: true,
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			exec,
		});
		expect(emptyResult.model).toBe("small-model");
		expect(big.requests).toHaveLength(0);
	});
});

describe("escalation in chat session and workflow", () => {
	it("escalates in a chat session and emits feed note and summary with finishing model", async () => {
		const dir = await makeTempDir("esc-sess-");
		const workspace = path.join(dir, "proj");
		const runsDir = path.join(dir, "runs");
		await mkdir(workspace, { recursive: true });
		await writeFile(path.join(workspace, "a.v"), "module a; endmodule\n");
		const agentDir = await makeAgentDir(dir, ["big"]);

		const small = await startFakeModelServer({
			models: ["small-model"],
			onChat: (_req, idx) => {
				if (idx === 0) return "@tool compile\nfiles: a.v\n@end";
				if (idx === 1) return "@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end";
				return "@tool compile\nfiles: a.v\n@end";
			},
		});
		const big = await startFakeModelServer({
			models: ["big-model"],
			onChat: () => "Done on big.",
		});
		const servers: Record<string, ServerConfig> = {
			small: { baseUrl: small.baseUrl, model: "small-model" },
			big: { baseUrl: big.baseUrl, model: "big-model" },
		};
		const session = await createSession({
			id: "s1",
			agentDir,
			workspace,
			server: servers.small!,
			serverName: "small",
			servers,
			escalate: true,
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			askFirst: false,
			exec: async () => ({ code: 1, stdout: "", stderr: "error", timedOut: false, notFound: false }),
		});
		const events: SessionEvent[] = [];
		const done = new Promise<void>((resolve) => {
			session.subscribe((ev) => {
				events.push(ev);
				if (ev.type === "status" && ev.state === "idle" && events.some((e) => e.type === "user")) resolve();
			});
		});
		session.send("Fix a.v");
		await done;

		expect(events.some((e) => e.type === "note" && e.text === "Moved to big (big-model) after 2 failed checks")).toBe(true);
		// The small model's only write was byte-identical, so "Fix a.v" changed nothing: Daily H8 asks the big model once more.
		expect(big.requests).toHaveLength(2);
		expect(big.requests[0]!.messages.length).toBeGreaterThanOrEqual(6);
		expect(JSON.stringify(big.requests[1])).toContain("no project file has been changed");
	});

	it("escalates in a workflow agent step and records finishing server and model in StepRun", async () => {
		const dir = await makeTempDir("esc-wf-");
		const workspace = path.join(dir, "proj");
		const agentsDir = path.join(dir, "agents");
		const fpgaDir = path.join(agentsDir, "fpga");
		const runsDir = path.join(dir, "runs");
		await mkdir(workspace, { recursive: true });
		await mkdir(fpgaDir, { recursive: true });
		await writeFile(path.join(workspace, "a.v"), "module a; endmodule\n");
		await writeFile(path.join(fpgaDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["write_file", "compile"] }));
		await writeFile(path.join(fpgaDir, "prompt.md"), "You are an FPGA agent.");

		const small = await startFakeModelServer({
			models: ["small-model"],
			onChat: (_req, idx) => {
				if (idx === 0) return "@tool compile\nfiles: a.v\n@end";
				if (idx === 1) return "@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end";
				return "@tool compile\nfiles: a.v\n@end";
			},
		});
		const big = await startFakeModelServer({
			models: ["big-model"],
			onChat: (_req, idx) => (idx === 0 ? "@tool compile\nfiles: a.v\n@end" : "Done on big."),
		});

		const configPath = path.join(dir, "config.json");
		await writeFile(configPath, JSON.stringify({
			servers: {
				small: { baseUrl: small.baseUrl, model: "small-model" },
				big: { baseUrl: big.baseUrl, model: "big-model" },
			},
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
		}));

		let compiles = 0;
		const engine = createEngine({
			root: dir,
			defaultFolder: workspace,
			exec: async () => {
				compiles++;
				return compiles <= 2
					? { code: 1, stdout: "", stderr: "error", timedOut: false, notFound: false }
					: { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
			},
		});

		const run = await engine.createWorkflowRun({
			workflow: {
				id: "w1",
				name: "Test",
				task: "Fix a.v",
				vars: {},
				steps: [{ id: "s1", name: "Fix", type: "agent", agent: "fpga", task: "{task}", escalate: ["big"] }],
			},
			folder: workspace,
			server: "small",
			task: "Fix a.v",
			escalate: true,
		});

		const lines: string[] = [];
		const done = new Promise<void>((resolve) => {
			run.subscribe((ev) => {
				if (ev.type === "line") lines.push(ev.text);
				if (ev.type === "state" && (ev.state.status === "done" || ev.state.status === "failed")) resolve();
			});
		});
		run.start();
		await done;

		expect(run.state.status).toBe("done");
		expect(run.state.steps[0]?.server).toBe("big");
		expect(run.state.steps[0]?.model).toBe("big-model");
		expect(lines).toContain("Moved to big (big-model) after 2 failed checks");
	});

	it("stays on the big server after a pass and keeps going on current when list is exhausted", async () => {
		const dir = await makeTempDir("esc-stay-");
		const workspace = path.join(dir, "proj");
		const runsDir = path.join(dir, "runs");
		await mkdir(workspace, { recursive: true });
		await writeFile(path.join(workspace, "a.v"), "module a; endmodule\n");
		const agentDir = await makeAgentDir(dir, ["big"]);

		const small = await startFakeModelServer({
			models: ["small-model"],
			onChat: (_req, idx) => {
				if (idx === 0) return "@tool compile\nfiles: a.v\n@end";
				if (idx === 1) return "@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end";
				return "@tool compile\nfiles: a.v\n@end";
			},
		});
		const big = await startFakeModelServer({
			models: ["big-model"],
			onChat: (_req, idx) => {
				if (idx === 0) return "@tool compile\nfiles: a.v\n@end";
				if (idx === 1) return "@tool read_file\npath: a.v\n@end";
				return "Passed and stayed on big.";
			},
		});
		let compiles = 0;
		const exec: Exec = async () => {
			compiles++;
			return compiles <= 2
				? { code: 1, stdout: "", stderr: "error", timedOut: false, notFound: false }
				: { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		};
		const servers: Record<string, ServerConfig> = {
			small: { baseUrl: small.baseUrl, model: "small-model" },
			big: { baseUrl: big.baseUrl, model: "big-model" },
		};
		const stayed = await runAgent({
			agentDir,
			workspace,
			task: "Fix a.v",
			server: servers.small!,
			serverName: "small",
			servers,
			escalate: true,
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			exec,
		});
		expect(stayed.server).toBe("big");
		expect(stayed.model).toBe("big-model");
		expect(big.requests).toHaveLength(3);

		// Exhausted list: unreachable server -> keeps going on small.
		const agentDown = await makeAgentDir(path.join(dir, "down-agent"), ["down"]);
		const small2 = await startFakeModelServer({
			models: ["small-model"],
			onChat: (_req, idx) => {
				if (idx === 0) return "@tool compile\nfiles: a.v\n@end";
				if (idx === 1) return "@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end";
				if (idx === 2) return "@tool compile\nfiles: a.v\n@end";
				return "Continued on small.";
			},
		});
		const exhausted = await runAgent({
			agentDir: agentDown,
			workspace,
			task: "Fix a.v",
			server: { baseUrl: small2.baseUrl, model: "small-model" },
			serverName: "small",
			servers: {
				small: { baseUrl: small2.baseUrl, model: "small-model" },
				down: { baseUrl: "http://127.0.0.1:1/v1", model: "down-model" },
			},
			escalate: true,
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			exec: async () => ({ code: 1, stdout: "", stderr: "error", timedOut: false, notFound: false }),
		});
		expect(exhausted.reason).toBe("done");
		expect(exhausted.model).toBe("small-model");
	});
});
