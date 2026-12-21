import { cp, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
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

// REL3-A1: an explicitly requested factory task from Work with no saved workflow, project.json or goal file.
const fifoFixture = path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-nested");
async function sendOnce(engine: ReturnType<typeof createEngine>, project: string, text: string, responseLanguage?: "ja") {
	const session = await engine.createSession({ agent: "helper", server: "local", folder: project, askFirst: false, ...(responseLanguage ? { responseLanguage } : {}) });
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send(text);
	await idle;
	return session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "run_workflow");
}
function scripted(call: string) {
	let calls = 0;
	return {
		count: () => calls,
		fetchFn: async () => {
			calls++;
			const content = calls === 1 ? call : "Done.";
			return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
		},
	};
}

it.each([
	["English", "Run the factory to change FIFO depth from 16 to 32. Preserve width and latency.", undefined],
	["Japanese", "ファクトリーで FIFO の深さを 16 から 32 に変更してください。", "ja" as const],
])("prepares a factory task from the open Vivado project when no workflow id is given (%s)", async (_locale, request, language) => {
	await cp(fifoFixture, folder, { recursive: true });
	const model = scripted(`@tool run_workflow\ntask: ${request}\n@end`);
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const step = await sendOnce(engine, folder, request, language);
	expect(step?.result).toContain("Vivado project: hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr");
	expect(step?.result).toContain("Target: sync_fifo in hw/rtl/sync_fifo.sv; instances stream_top.u_fifo");
	expect(step?.result).not.toContain("Unknown workflow");
	expect(step?.result).toMatch(/^Candidate: .+candidate$/m);
	expect(step?.result).toContain("Not applied to the open project.");
	const savedDirs = await readdir(path.join(root, "runs", "workflow-runs"));
	expect(savedDirs).toHaveLength(1);
	const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", savedDirs[0]!, "run.json"), "utf8")) as { workflow: { id: string }; task: string };
	expect(saved.workflow.id).toBe("auto-factory");
	expect(saved.task).toBe(request);
	// The open project gains no setup files.
	await expect(readFile(path.join(folder, "project.json"), "utf8")).rejects.toThrow();
	await expect(readFile(path.join(folder, "factory", "goal.json"), "utf8")).rejects.toThrow();
}, 60000);

it("lists the Vivado projects and starts no worker when the folder holds several", async () => {
	await cp(fifoFixture, folder, { recursive: true });
	await mkdir(path.join(folder, "alt", "b"), { recursive: true });
	await writeFile(path.join(folder, "alt", "b", "b.xpr"), "<Project/>");
	const model = scripted("@tool run_workflow\ntask: Change the FIFO depth to 32.\n@end");
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const step = await sendOnce(engine, folder, "Run the factory to change the FIFO depth to 32.");
	expect(step?.status).toBe("error");
	expect(step?.result).toContain("alt/b/b.xpr");
	expect(step?.result).toContain("hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr");
	expect(model.count()).toBe(2);
	await expect(readdir(path.join(root, "runs", "workflow-runs"))).rejects.toThrow();
});

it("does not run a saved factory workflow whose goal file the project lacks", async () => {
	await cp(fifoFixture, folder, { recursive: true });
	await writeFile(path.join(root, "workflows", "fpga-factory.json"), await readFile(path.resolve("workflows", "fpga-factory.json"), "utf8"));
	const model = scripted("@tool run_workflow\nworkflow: fpga-factory\ntask: Change the FIFO depth to 32.\n@end");
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const step = await sendOnce(engine, folder, "Run the factory to change the FIFO depth to 32.");
	expect(step?.status).toBe("error");
	expect(step?.result).toContain("factory/goal.json");
	expect(step?.result).toMatch(/[Oo]mit the workflow/);
	expect(model.count()).toBe(2);
});

it.each([
	["English", "Change the FIFO depth from 16 to 32.", undefined],
	["Japanese", "FIFO の深さを 16 から 32 に変更してください。", "ja" as const],
])("continues with the project the user picked among several (%s)", async (_locale, request, language) => {
	await cp(fifoFixture, folder, { recursive: true });
	await mkdir(path.join(folder, "alt", "b"), { recursive: true });
	await writeFile(path.join(folder, "alt", "b", "b.xpr"), "<Project/>");
	const model = scripted(`@tool run_workflow\ntask: ${request}\nproject: hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr\n@end`);
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const step = await sendOnce(engine, folder, request, language);
	expect(step?.result).toContain("Vivado project: hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr");
	expect(step?.result).not.toContain("alt/b/b.xpr");
}, 60000);

it.each([
	["English", "Verify sync_fifo without editing it.", undefined],
	["Japanese", "sync_fifo を編集せずに検証してください。", "ja" as const],
])("runs a verification-only request with no editing worker (%s)", async (_locale, request, language) => {
	await cp(fifoFixture, folder, { recursive: true });
	const prompts: string[] = [];
	let calls = 0;
	const engine = createEngine({
		root, defaultFolder: folder,
		fetchFn: async (_url, init) => {
			calls++;
			const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
			prompts.push(body.messages.map((m) => m.content).join("\n"));
			const content = calls === 1 ? `@tool run_workflow\ntask: ${request}\n@end` : "Done.";
			return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
		},
	});
	// REL3-A6 K1: in an ordinary Work session a request that rules out edits turns workflow tools off, so nothing runs.
	const work = await sendOnce(engine, folder, request, language);
	expect(work?.status).not.toBe("ok");
	await expect(readdir(path.join(root, "runs", "workflow-runs"))).rejects.toThrow();
	// REL3-G: in FPGA Factory the harness routes the verify request to run_workflow and shows the plan for approval first.
	prompts.length = 0;
	const session = await engine.createSession({ agent: "helper", factory: true, server: "local", folder, askFirst: false, ...(language ? { responseLanguage: language } : {}) } as Parameters<typeof engine.createSession>[0]);
	const cards: Extract<SessionEvent, { type: "proposal" }>[] = [];
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "proposal" && event.state === "pending") { cards.push(event); session.resolve(event.id, true); }
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send(request);
	await idle;
	expect(cards.map((c) => c.label)).toEqual(["Run factory task"]);
	// The card is in the session language; the run record the model reads keeps the English plan.
	expect(cards[0]!.command).toContain(language ? "変更してよいファイル: なし（検証のみ）" : "May change: nothing (verification only)");
	const step = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "run_workflow");
	expect(step?.result).toContain("May change: nothing (verification only)");
	expect(step?.result).toContain("Changed files: none");
	expect(step?.result).not.toContain("Published snapshot");
	// No worker prompt asks for an edit.
	expect(prompts.some((p) => p.includes("Make exactly this change"))).toBe(false);
}, 60000);

// REL3-A3: the prepared plan is shown for approval before any worker starts, and the approved plan is the one that runs.
async function withApproval(project: string, request: string, decide: (proposal: Extract<SessionEvent, { type: "proposal" }>) => Promise<boolean>, language?: "ja") {
	const model = scripted(`@tool run_workflow\ntask: ${request}\n@end`);
	const engine = createEngine({ root, defaultFolder: project, fetchFn: model.fetchFn });
	const session = await engine.createSession({ agent: "helper", server: "local", folder: project, askFirst: true, ...(language ? { responseLanguage: language } : {}) });
	const cards: Extract<SessionEvent, { type: "proposal" }>[] = [];
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "proposal" && event.state === "pending") {
				cards.push(event);
				void decide(event).then((ok) => session.resolve(event.id, ok));
			}
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send(request);
	await idle;
	const step = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "run_workflow");
	return { step, cards, calls: model.count() };
}

it.each([
	["English", "Run the factory to change FIFO depth from 16 to 32.", undefined],
	["Japanese", "ファクトリーで FIFO の深さを 16 から 32 に変更してください。", "ja" as const],
])("shows the factory plan for approval and runs nothing when the user declines (%s)", async (_locale, request, language) => {
	await cp(fifoFixture, folder, { recursive: true });
	const { step, cards, calls } = await withApproval(folder, request, async () => false, language);
	expect(cards).toHaveLength(1);
	expect(cards[0]).toMatchObject({ kind: "command", label: "Run factory task" });
	// UI check 2026-12-21: the Japanese card was English; names and paths stay verbatim.
	expect(cards[0]!.command).toContain(language ? "対象: hw/rtl/sync_fifo.sv の sync_fifo" : "Target: sync_fifo in hw/rtl/sync_fifo.sv");
	expect(cards[0]!.command).toContain(language ? "変更してよいファイル: hw/rtl/sync_fifo.sv, hw/rtl/stream_top.sv" : "May change: hw/rtl/sync_fifo.sv, hw/rtl/stream_top.sv");
	if (language) expect(cards[0]!.command).not.toMatch(/^(?:Target|May change|Checks|Limit):/m);
	expect(step?.status).toBe("rejected");
	expect(calls).toBe(2);
	await expect(readdir(path.join(root, "runs", "workflow-runs"))).rejects.toThrow();
});

it("runs nothing when the project changes after the plan was approved", async () => {
	await cp(fifoFixture, folder, { recursive: true });
	const { step } = await withApproval(folder, "Run the factory to change FIFO depth from 16 to 32.", async () => {
		await writeFile(path.join(folder, "hw", "rtl", "stream_top.sv"), (await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")) + "\n// edited\n");
		return true;
	});
	expect(step?.result).toContain("changed after the plan was approved");
	await expect(readdir(path.join(root, "runs", "workflow-runs"))).rejects.toThrow();
});

// REL3-A4.5: a verified change is applied to the open project only after the user approves the reviewed diff.
const icarusEnv = withIcarusOnPath();
const hasIcarus = spawnSync("iverilog", ["-V"], { env: icarusEnv }).status === 0;
const acceptanceBench = `module accept_depth_tb;
	logic clk = 0, rst = 1, in_valid = 0, out_ready = 0;
	logic [7:0] in_data = 0;
	wire in_ready, out_valid;
	wire [7:0] out_data;
	int n = 0;
	stream_top dut (.*);
	always #5 clk = ~clk;
	initial begin
		repeat (2) @(posedge clk);
		#1 rst = 0;
		in_valid = 1;
		while (in_ready && n < 64) begin in_data = n[7:0]; @(posedge clk); #1 n++; end
		if (n != 32) $fatal(1, "FAIL: depth %0d", n);
		$display("PASS: depth 32");
		$finish;
	end
endmodule`;
interface ChatOptions { depth?: string; beforeApply?: () => Promise<void>; japanese?: boolean; claim?: string }
async function verifiedFactoryChat(accept: boolean, request = "Run the factory to change FIFO depth from 16 to 32.", options: ChatOptions = {}) {
	await cp(fifoFixture, folder, { recursive: true });
	for (const agent of ["fpga", "factory-testbench", "verifier"]) await cp(path.resolve("agents", agent), path.join(root, "agents", agent), { recursive: true });
	const top = await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8");
	const seen = new Set<string>();
	let afterResult = 0;
	const fetchFn = async (_url: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
		const all = body.messages.map((m) => m.content).join("\n");
		const first = (key: string) => !seen.has(key) && (seen.add(key), true);
		// REL3-A6: a model reply after the run that contradicts it, as l-oss10 ("already applied") and l-oss11 (a rejected edit).
		const last = body.messages.at(-1);
		const postRun = last?.role === "tool" && /Verified candidate|Not verified/.test(last.content);
		if (postRun) afterResult++;
		let content = postRun && options.claim ? options.claim : "Done.";
		if (all.includes("Make exactly this change") && (options.depth || first("implement"))) content = `@tool write_file\npath: hw/rtl/stream_top.sv\n---\n${top.replace(".DEPTH(16)", `.DEPTH(${options.depth ?? "32"})`).trimEnd()}\n@end`;
		else if (all.includes("Write one self-checking SystemVerilog bench") && first("bench")) content = `@tool write_file\npath: factory/tests/acceptance_tb.sv\n---\n${acceptanceBench}\n@end`;
		else if (!all.includes("Make exactly this change") && !all.includes("Write one self-checking") && !all.includes("report residual risks") && first("chat")) content = `@tool run_workflow\ntask: ${request}\n@end`;
		return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
	};
	const engine = createEngine({ root, defaultFolder: folder, fetchFn });
	const session = await engine.createSession({ agent: "helper", server: "local", folder, askFirst: true, ...(options.japanese ? { responseLanguage: "ja" as const } : {}) });
	const cards: Extract<SessionEvent, { type: "proposal" }>[] = [];
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "proposal" && event.state === "pending") {
				cards.push(event);
				if (event.label === "Apply verified changes" && options.beforeApply) void options.beforeApply().then(() => session.resolve(event.id, accept));
				else session.resolve(event.id, event.label === "Apply verified changes" ? accept : true);
			}
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send(request);
	await idle;
	const step = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "run_workflow");
	const replies = session.events.filter((e): e is Extract<SessionEvent, { type: "agent" }> => e.type === "agent");
	return { step, cards, top, session, afterResult, reply: replies.at(-1)?.text ?? "", replies: replies.length };
}

describe.skipIf(!hasIcarus)("applying a verified factory change from chat", () => {
	beforeEach(() => {
		const key = Object.keys(icarusEnv).find((k) => k.toLowerCase() === "path")!;
		vi.stubEnv(key, icarusEnv[key]);
	});
	afterEach(() => { vi.unstubAllEnvs(); });

	it("applies only the reviewed source change after approval", async () => {
		const { step, cards } = await verifiedFactoryChat(true);
		expect(step?.result, step?.result).toContain("Verified candidate: regression, acceptance passed on the final revision.");
		const apply = cards.find((c) => c.label === "Apply verified changes");
		expect(apply?.command).toContain("- modified hw/rtl/stream_top.sv (+1 -1)");
		expect(apply?.command).not.toContain("acceptance_tb.sv");
		expect(step?.result).toContain("Applied to the open project: hw/rtl/stream_top.sv");
		expect(await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")).toContain(".DEPTH(32)");
		await expect(readFile(path.join(folder, "factory", "tests", "acceptance_tb.sv"), "utf8")).rejects.toThrow();
		await expect(readFile(path.join(folder, "project.json"), "utf8")).rejects.toThrow();
	}, 120000);

	it("does not offer to apply or call complete a mixed request whose software half was not done", async () => {
		const { step, cards, top } = await verifiedFactoryChat(true, "Run the factory to change FIFO depth from 16 to 32 and update the Python driver in sw/fifo_driver.py.");
		expect(step?.result).toContain("Not complete: the request also needs software changes (sw/fifo_driver.py), which this route does not make.");
		expect(cards.some((c) => c.label === "Apply verified changes")).toBe(false);
		expect(await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(top);
	}, 120000);

	it("leaves the project untouched when the user declines", async () => {
		const { step, top } = await verifiedFactoryChat(false);
		expect(step?.result).toContain("Verified candidate");
		expect(step?.result).toContain("Not applied to the open project.");
		expect(await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(top);
	}, 120000);

	// REL3-A6: the final answer is the recorded result; no model reply after the run can contradict it.
	const claim = "The requested change has already been applied and synthesis was performed. You could also use assign full = (wr_ptr - rd_ptr) >= DEPTH;";
	it.each([
		["verified, apply declined", false, {}, /^Factory run \S+: verified, not applied\. The open project is unchanged\./, "Not applied to the open project."],
		["verified and applied", true, {}, /^Factory run \S+: verified, and applied to the open project\./, "Applied to the open project: hw/rtl/stream_top.sv"],
		["apply refused after the project changed", true, { beforeApply: async () => { await writeFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "// changed by the user\n"); } }, /^Factory run \S+: verified, but the apply was refused\. The open project is unchanged\./, "Apply refused:"],
		["checks failed", false, { depth: "24" }, /^Factory run \S+: failed, not verified\. Nothing was applied; the open project is unchanged\./, "First failure ("],
		// REL3-A6 Qwen3 LM4 Factory probe: the Japanese lead kept the English status word ("failed。").
		["checks failed, in Japanese", false, { depth: "24", japanese: true }, /^ファクトリー実行 \S+: 失敗しました。検証されていません。何も適用していません。開いているプロジェクトは変更されていません。/, "最初の失敗（"],
		["verified, apply declined, in Japanese", false, { japanese: true }, /^ファクトリー実行 \S+: 検証済みです。適用していません。開いているプロジェクトは変更されていません。/, "開いているプロジェクトには適用していません。"],
	] as const)("ends the turn with the recorded result when %s", async (_name, accept, options, lead, line) => {
		const { reply, afterResult, session, replies, top } = await verifiedFactoryChat(accept, undefined, { ...options, claim });
		expect(reply).toMatch(lead);
		expect(reply).toContain(line);
		expect(reply).not.toContain("already been applied");
		expect(reply).not.toContain(">= DEPTH");
		expect(afterResult).toBe(0);
		expect(replies).toBe(1);
		if (!(accept && !("beforeApply" in options))) {
			const now = await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8");
			expect(now).toBe("beforeApply" in options ? "// changed by the user\n" : top);
		}
		// The saved transcript holds the same answer.
		expect(JSON.stringify(session.events)).not.toContain("already been applied");
	}, 240000);

	it("reports a run stopped as asked, then still answers an ordinary follow-up", async () => {
		const { reply, afterResult, session, top } = await verifiedFactoryChat(false, "Run the factory to change FIFO depth from 16 to 32, and stop after the edit.", { claim });
		expect(reply).toMatch(/^Factory run \S+: stopped, not verified\. Nothing was applied; the open project is unchanged\./);
		expect(reply).toMatch(/Stopped after .* as requested\. Not run yet: /);
		expect(afterResult).toBe(0);
		expect(await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(top);
		const idle = new Promise<void>((resolve) => { const off = session.subscribe((e) => { if (e.type === "status" && e.state === "idle") { off(); resolve(); } }); });
		session.send("Thanks. What does the FIFO depth parameter control?");
		await idle;
		const answers = session.events.filter((e) => e.type === "agent");
		expect(answers).toHaveLength(2);
		expect((answers.at(-1) as { text: string }).text).toBe("Done.");
	}, 240000);
});
