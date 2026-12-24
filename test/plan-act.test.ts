import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.ts";
import { createEngine } from "../src/engine.ts";
import { createAppServer } from "../src/server/http.ts";
import type { Session } from "../src/shared/engine.ts";

let root: string;
let workspace: string;
let server: Server;
let base: string;
let live: Session[];
let prompts: { role: string; content: string }[][];
let replies: string[];

async function start() {
	let idx = 0;
	const engine = createEngine({
		root,
		defaultFolder: workspace,
		fetchFn: async (_url, init) => {
			prompts.push(JSON.parse(String(init?.body)).messages);
			const content = replies[idx++] ?? "Done.";
			return Response.json({
				choices: [{ message: { content }, finish_reason: "stop" }],
				usage: { prompt_tokens: 20, completion_tokens: 5 },
			});
		},
	});
	server = createAppServer({
		...engine,
		async createSession(request) {
			const session = await engine.createSession(request);
			live.push(session);
			return session;
		},
	}, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing server address.");
	base = `http://127.0.0.1:${address.port}/api/sessions`;
}

async function close() {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "plan-act-test-"));
	workspace = path.join(root, "project");
	await mkdir(workspace, { recursive: true });
	const dir = path.join(root, "agents", "coder");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "Coder", tools: ["read_file", "write_file", "replace_lines", "compile", "ask_user"] }));
	await writeFile(path.join(dir, "prompt.md"), "You are a coder.");
	await writeFile(path.join(root, "config.json"), JSON.stringify({ commands: { compile: ["echo"] }, servers: { local: { model: "test", baseUrl: "http://fake" } } }));
	live = [];
	prompts = [];
	replies = [];
	await start();
});

afterEach(async () => {
	await close();
	await rm(root, { recursive: true, force: true });
});

function call(route: string, method = "GET", body?: unknown) {
	return fetch(base + route, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

async function create(mode?: "plan" | "act"): Promise<string> {
	const res = await call("", "POST", { agent: "coder", server: "local", folder: workspace, askFirst: false, ...(mode ? { mode } : {}) });
	expect(res.status).toBe(200);
	return ((await res.json()) as { id: string }).id;
}

async function sendTurn(id: string, text: string) {
	const session = live.at(-1)!;
	const done = new Promise<void>((resolve) => {
		let worked = false;
		const off = session.subscribe((event) => {
			if (event.type === "status") {
				if (event.state !== "idle") worked = true;
				else if (worked) { off(); resolve(); }
			}
		});
	});
	expect((await call(`/${id}/message`, "POST", { text })).status).toBe(200);
	await done;
}

describe("plan and act modes", () => {
	it("plan mode exposes no writing or command tools in the system prompt", async () => {
		const id = await create("plan");
		replies = ["1. Read a.v\n2. Edit a.v"];
		await sendTurn(id, "Make a plan");
		const sys = prompts[0]![0]!.content;
		const toolsSection = sys.split("Tools:")[1] ?? "";
		expect(toolsSection).toContain("read_file");
		expect(toolsSection).toContain("ask_user");
		expect(toolsSection).not.toContain("write_file");
		expect(toolsSection).not.toContain("replace_lines");
		expect(toolsSection).not.toContain("compile");
		expect(toolsSection).not.toContain("update_notes");
		expect(sys).toContain("numbered task list");
	});

	it("refuses a write attempted in plan mode with a clear message", async () => {
		const id = await create("plan");
		replies = [
			"@tool write_file\npath: a.v\n---\nmodule a;\nendmodule\n@end",
			"1. Create a.v",
		];
		await sendTurn(id, "Plan creating a.v");
		await expect(stat(path.join(workspace, "a.v"))).rejects.toThrow();
		const step = live.at(-1)!.events.find((e) => e.type === "step");
		expect(step).toBeDefined();
		expect(step).toMatchObject({ tool: "write_file", status: "blocked" });
		expect((step as { result: string }).result).toContain("Plan mode is read-only; switch to Act mode");
	});

	it("switching to act mode restores write tools and allows writing", async () => {
		const id = await create("plan");
		replies = ["1. Create a.v"];
		await sendTurn(id, "Plan");
		expect((await call(`/${id}/mode`, "POST", { mode: "act" })).status).toBe(200);
		replies.push("@tool write_file\npath: a.v\n---\nmodule a;\nendmodule\n@end", "Done.");
		await sendTurn(id, "Carry out the approved plan above.");
		expect((await stat(path.join(workspace, "a.v"))).isFile()).toBe(true);
	});

	it("persists the mode across a server restart", async () => {
		const id = await create("plan");
		await close();
		await start();
		const infoRes = await call(`/${id}`);
		expect(infoRes.status).toBe(200);
		expect(await infoRes.json()).toMatchObject({ mode: "plan" });

		replies = ["1. Plan only"];
		await sendTurn(id, "Plan after restart");
		const sys = prompts[0]![0]!.content;
		const toolsSection = sys.split("Tools:")[1] ?? "";
		expect(toolsSection).not.toContain("write_file");
	});

	it("leaves runAgent (workflow and eval) unchanged", async () => {
		let system = "";
		let callCount = 0;
		const result = await runAgent({
			agentDir: path.join(root, "agents", "coder"),
			workspace,
			task: "Write a.v",
			server: { baseUrl: "http://fake", model: "test" },
			commands: { compile: ["echo"], simulate: ["echo"] },
			exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
			runsDir: path.join(root, "runs"),
			fetchFn: async (_url, init) => {
				callCount++;
				const msgs = JSON.parse(String(init?.body)).messages as { role: string; content: string }[];
				if (callCount === 1) system = msgs[0]!.content;
				const content = callCount === 1
					? "@tool write_file\npath: a.v\n---\nmodule a;\nendmodule\n@end"
					: "Done.";
				return Response.json({
					choices: [{ message: { content }, finish_reason: "stop" }],
					usage: { prompt_tokens: 10, completion_tokens: 5 },
				});
			},
		});
		expect(system).toContain("write_file");
		expect(system).not.toContain("numbered task list");
		expect(result.reason).toBe("done");
	});
});
