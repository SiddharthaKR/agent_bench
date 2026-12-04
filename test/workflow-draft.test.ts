import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { createAppServer } from "../src/server/http.ts";
import { draftWorkflow } from "../src/workflow-draft.ts";
import type { ServerConfig } from "../src/model.ts";
import type { Workflow } from "../src/shared/api.ts";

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

function fakeFetch(replies: string[], seenBodies?: Record<string, unknown>[]): typeof fetch {
	let index = 0;
	return (async (_url, init) => {
		if (seenBodies && typeof init?.body === "string") {
			seenBodies.push(JSON.parse(init.body) as Record<string, unknown>);
		}
		const content = replies[Math.min(index, replies.length - 1)] ?? "";
		index++;
		return new Response(JSON.stringify({
			choices: [{ message: { content } }],
		}), { status: 200, headers: { "content-type": "application/json" } });
	}) as typeof fetch;
}

const servers: Record<string, ServerConfig> = {
	fast: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen-7b" },
	big: { baseUrl: "http://127.0.0.1:11435/v1", model: "gpt-oss-120b" },
};

const sampleWorkflows: Workflow[] = [
	{
		id: "vivado-feature",
		name: "Vivado feature",
		task: "Implement feature",
		vars: { rtl: "top.sv" },
		steps: [
			{ id: "rtl", name: "Write RTL", type: "agent", agent: "fpga", task: "{task}" },
			{ id: "sim", name: "Simulate", type: "command", projectCommand: "sim", onFail: { goTo: "rtl", maxRounds: 3 } },
		],
	},
	{
		id: "hls-kernel",
		name: "HLS kernel",
		task: "Build HLS kernel",
		vars: {},
		steps: [
			{ id: "hls", name: "Write HLS", type: "agent", agent: "fpga", task: "{task}" },
			{ id: "csim", name: "C sim", type: "command", projectCommand: "csim" },
		],
	},
	{
		id: "notes-only",
		name: "Notes only",
		task: "Summarize",
		vars: {},
		steps: [
			{ id: "sum", name: "Summarize", type: "agent", agent: "general", task: "{task}" },
		],
	},
];

describe("draftWorkflow", () => {
	it("returns a valid draft and builds a prompt under 8k tokens with project commands, agents, and examples", async () => {
		const folder = await makeTempDir("ab-draft-");
		await writeFile(path.join(folder, "project.json"), JSON.stringify({
			commands: {
				sim: { run: "iverilog -g2012 -o sim.out *.v && vvp sim.out", label: "Simulate" },
			},
		}), "utf8");
		const bodies: Record<string, unknown>[] = [];
		const validReply = JSON.stringify({
			id: "counter-flow",
			name: "Counter flow",
			task: "Build a counter",
			vars: { rtl: "counter.v" },
			steps: [
				{ id: "write", name: "Write RTL", type: "agent", agent: "fpga", task: "{task} in {rtl}" },
				{ id: "sim", name: "Run sim", type: "command", projectCommand: "sim", onFail: { goTo: "write", maxRounds: 3 } },
			],
		});
		const result = await draftWorkflow({
			goal: "Write RTL and simulate until it passes",
			folder,
			servers,
			draftServer: "big",
			sessionServer: "fast",
			agents: [{ id: "fpga", name: "FPGA agent", tools: ["read_file", "write_file"], skills: ["verilog-rules"] }],
			examples: sampleWorkflows,
			fetchFn: fakeFetch([validReply], bodies),
		});

		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error("expected ok");
		expect(result.server).toBe("big");
		expect(result.notice).toBeUndefined();
		expect(result.workflow.id).toBe("counter-flow");
		expect(result.workflow.steps).toHaveLength(2);
		expect(result.newCommands).toEqual([]);

		const messages = bodies[0]?.messages as { role: string; content: string }[];
		const promptText = messages.map((m) => m.content).join("\n");
		expect(promptText).toContain("iverilog");
		expect(promptText).toContain("fpga");
		expect(promptText).toContain("verilog-rules");
		expect(promptText).toContain("onFail");
		expect(promptText.length).toBeLessThan(32000);
	});

	it("falls back to session server with a notice when draftServer is unset", async () => {
		const folder = await makeTempDir("ab-draft-");
		const validReply = JSON.stringify({
			id: "simple",
			name: "Simple",
			task: "Do task",
			vars: {},
			steps: [{ id: "s1", name: "Work", type: "agent", agent: "general", task: "{task}" }],
		});
		const result = await draftWorkflow({
			goal: "Do a simple task",
			folder,
			servers,
			sessionServer: "fast",
			agents: [{ id: "general", name: "General", tools: ["read_file"], skills: [] }],
			examples: sampleWorkflows,
			fetchFn: fakeFetch([validReply]),
		});
		expect(result.ok).toBe(true);
		expect(result.server).toBe("fast");
		expect(result.notice).toBe("Set a big model for drafts in config (draftServer)");
	});

	it("strips markdown code fences from the model reply", async () => {
		const folder = await makeTempDir("ab-draft-");
		const fenced = "```json\n" + JSON.stringify({
			id: "fenced-flow",
			name: "Fenced flow",
			task: "Check",
			vars: {},
			steps: [{ id: "s1", name: "Step 1", type: "agent", agent: "general", task: "{task}" }],
		}) + "\n```";
		const result = await draftWorkflow({
			goal: "Check code",
			folder,
			servers,
			draftServer: "big",
			agents: [{ id: "general", name: "General", tools: ["read_file"], skills: [] }],
			examples: [],
			fetchFn: fakeFetch([fenced]),
		});
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.workflow.id).toBe("fenced-flow");
	});

	it("sends parse or validation errors back to the model once and accepts the fixed second reply", async () => {
		const folder = await makeTempDir("ab-draft-");
		const bodies: Record<string, unknown>[] = [];
		const badFirst = JSON.stringify({
			id: "bad-first",
			name: "Bad first",
			task: "Test",
			vars: {},
			steps: [{ id: "s1", name: "Step 1", type: "agent", agent: "general", task: "{task}", onFail: { goTo: "missing", maxRounds: 2 } }],
		});
		const fixedSecond = JSON.stringify({
			id: "fixed-second",
			name: "Fixed second",
			task: "Test",
			vars: {},
			steps: [{ id: "s1", name: "Step 1", type: "agent", agent: "general", task: "{task}", onFail: { goTo: "s1", maxRounds: 2 } }],
		});
		const result = await draftWorkflow({
			goal: "Retry until fixed",
			folder,
			servers,
			draftServer: "big",
			agents: [{ id: "general", name: "General", tools: ["read_file"], skills: [] }],
			examples: [],
			fetchFn: fakeFetch([badFirst, fixedSecond], bodies),
		});
		expect(bodies).toHaveLength(2);
		const secondMessages = bodies[1]?.messages as { role: string; content: string }[];
		expect(secondMessages.map((m) => m.content).join("\n")).toContain("missing");
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.workflow.id).toBe("fixed-second");
	});

	it("returns errors and raw reply when the second reply is still invalid", async () => {
		const folder = await makeTempDir("ab-draft-");
		const bodies: Record<string, unknown>[] = [];
		const result = await draftWorkflow({
			goal: "Broken",
			folder,
			servers,
			draftServer: "big",
			agents: [{ id: "general", name: "General", tools: ["read_file"], skills: [] }],
			examples: [],
			fetchFn: fakeFetch(["not json", "still not json"], bodies),
		});
		expect(bodies).toHaveLength(2);
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("expected failure");
		expect(result.errors.length).toBeGreaterThan(0);
		expect(result.raw).toBe("still not json");
	});

	it("returns invented commands in newCommands and points command steps to them", async () => {
		const folder = await makeTempDir("ab-draft-");
		const replyWithNewCmd = JSON.stringify({
			workflow: {
				id: "lint-flow",
				name: "Lint flow",
				task: "Lint RTL",
				vars: { rtl: "top.sv" },
				steps: [
					{ id: "write", name: "Write RTL", type: "agent", agent: "fpga", task: "{task}" },
					{ id: "lint", name: "Lint", type: "command", projectCommand: "verilator_lint", onFail: { goTo: "write", maxRounds: 2 } },
				],
			},
			newCommands: [
				{ name: "verilator_lint", command: "verilator --lint-only {rtl}", description: "Lint SystemVerilog with Verilator" },
			],
		});
		const result = await draftWorkflow({
			goal: "Write RTL and lint with verilator",
			folder,
			servers,
			draftServer: "big",
			agents: [{ id: "fpga", name: "FPGA agent", tools: ["read_file"], skills: [] }],
			examples: [],
			fetchFn: fakeFetch([replyWithNewCmd]),
		});
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error("expected ok");
		expect(result.newCommands).toEqual([
			{ name: "verilator_lint", command: "verilator --lint-only {rtl}", description: "Lint SystemVerilog with Verilator" },
		]);
		expect(result.workflow.steps[1]).toMatchObject({ type: "command", projectCommand: "verilator_lint" });
	});

	it("serves planning chat without generating a workflow until an explicit draft request", async () => {
		const root = await makeTempDir("ab-srv-");
		const project = await makeTempDir("ab-proj-");
		await mkdir(path.join(root, "agents", "general"), { recursive: true });
		await writeFile(path.join(root, "agents", "general", "agent.json"), JSON.stringify({ name: "General", tools: ["read_file"] }));
		await writeFile(path.join(root, "agents", "general", "prompt.md"), "Be helpful.");
		await mkdir(path.join(root, "workflows"), { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers,
			draftServer: "big",
			commands: {},
		}));
		const reply = JSON.stringify({
			id: "http-draft",
			name: "HTTP Draft",
			task: "Do it",
			vars: {},
			steps: [{ id: "s1", name: "Step 1", type: "agent", agent: "general", task: "{task}" }],
		});
		await writeFile(path.join(project, "project.json"), JSON.stringify({ commands: { sim: "node simulate.js" } }));
		const requests: Record<string, unknown>[] = [];
		const engine = createEngine({ root, defaultFolder: project, fetchFn: fakeFetch(["Use the sim command.", "Start with lint, then use sim.", reply], requests) });
		const server = createAppServer(engine);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
		const addr = server.address();
		const port = typeof addr === "object" && addr ? addr.port : 0;
		try {
			const postPlan = (messages: { role: string; content: string }[]) => fetch(`http://127.0.0.1:${port}/api/workflows/plan`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder: project, server: "fast", messages, context: "Existing RTL draft" }),
			});
			const goal = { role: "user", content: "How can I check simulation?" };
			const plan = await postPlan([goal]);
			expect(await plan.json()).toEqual({ reply: "Use the sim command.", server: "big" });
			const next = await postPlan([goal, { role: "assistant", content: "Use the sim command." }, { role: "user", content: "Add lint first." }]);
			expect(await next.json()).toEqual({ reply: "Start with lint, then use sim.", server: "big" });
			expect(requests[1]!.messages).toEqual([
				{ role: "system", content: expect.stringContaining("Only describe the plan in prose") },
				{ role: "user", content: expect.stringContaining("node simulate.js") },
				{ role: "assistant", content: "Use the sim command." },
				{ role: "user", content: "Add lint first." },
			]);
			expect(requests[1]?.tools).toBeUndefined();
			expect(await engine.listWorkflows()).toEqual([]);
			expect((await postPlan([{ role: "assistant", content: "Invalid first role" }])).status).toBe(400);
			const res = await fetch(`http://127.0.0.1:${port}/api/workflows/draft`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ goal: "Start with lint, then use sim.", folder: project, server: "fast" }),
			});
			expect(res.status).toBe(200);
			const data = await res.json() as { ok: boolean; workflow: Workflow; server: string };
			expect(data.ok).toBe(true);
			expect(data.server).toBe("big");
			expect(data.workflow.id).toBe("http-draft");
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("does not abort slow workflow drafting when the request body completes", async () => {
		const root = await makeTempDir("ab-srv-");
		const project = await makeTempDir("ab-proj-");
		await mkdir(path.join(root, "agents", "general"), { recursive: true });
		await writeFile(path.join(root, "agents", "general", "agent.json"), JSON.stringify({ name: "General", tools: ["read_file"] }));
		await writeFile(path.join(root, "agents", "general", "prompt.md"), "Be helpful.");
		await mkdir(path.join(root, "workflows"), { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers, draftServer: "big", commands: {} }));
		const engine = createEngine({ root, defaultFolder: project, fetchFn: fakeFetch(["unused"]) });
		let sawAbort = false;
		engine.draftWorkflow = async (_input, signal) => {
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(resolve, 40);
				signal?.addEventListener("abort", () => {
					sawAbort = true;
					clearTimeout(timer);
					reject(new Error("aborted"));
				}, { once: true });
			});
			return { ok: true, workflow: { id: "slow", name: "Slow", task: "Wait", vars: {}, steps: [] }, newCommands: [], server: "big" };
		};
		const server = createAppServer(engine);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
		const addr = server.address();
		const port = typeof addr === "object" && addr ? addr.port : 0;
		try {
			const res = await fetch(`http://127.0.0.1:${port}/api/workflows/draft`, {
				method: "POST", headers: { "content-type": "application/json" },
				body: JSON.stringify({ goal: "Make a workflow", folder: project }),
			});
			expect(res.status).toBe(200);
			expect(sawAbort).toBe(false);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("aborts workflow drafting when the client disconnects after sending the body", async () => {
		const root = await makeTempDir("ab-srv-");
		const project = await makeTempDir("ab-proj-");
		await mkdir(path.join(root, "agents", "general"), { recursive: true });
		await writeFile(path.join(root, "agents", "general", "agent.json"), JSON.stringify({ name: "General", tools: ["read_file"] }));
		await writeFile(path.join(root, "agents", "general", "prompt.md"), "Be helpful.");
		await mkdir(path.join(root, "workflows"), { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers, draftServer: "big", commands: {} }));
		const engine = createEngine({ root, defaultFolder: project, fetchFn: fakeFetch(["unused"]) });
		let notifyStarted!: () => void;
		const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
		let sawAbort = false;
		engine.draftWorkflow = async (_input, signal) => {
			notifyStarted();
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, 100);
				signal?.addEventListener("abort", () => {
					sawAbort = true;
					clearTimeout(timer);
					resolve();
				}, { once: true });
			});
			return { ok: true, workflow: { id: "slow", name: "Slow", task: "Wait", vars: {}, steps: [] }, newCommands: [], server: "big" };
		};
		const server = createAppServer(engine);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
		const addr = server.address();
		const port = typeof addr === "object" && addr ? addr.port : 0;
		const controller = new AbortController();
		try {
			const pending = fetch(`http://127.0.0.1:${port}/api/workflows/draft`, {
				method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
				body: JSON.stringify({ goal: "Make a workflow", folder: project }),
			}).catch(() => undefined);
			await started;
			controller.abort();
			await pending;
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(sawAbort).toBe(true);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
