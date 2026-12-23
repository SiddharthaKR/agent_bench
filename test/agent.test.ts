import { FINAL_CHECK_FAILED, SAVE_REMINDER, loadAgent } from "../src/agent.ts";
import { NO_TESTBENCH } from "../src/tools/edit_policy.ts";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAgent } from "../src/agent.ts";
import { TRIMMED_NOTE_EN } from "../src/context.ts";
import type { ChatMessage } from "../src/model.ts";
import type { Exec, ExecResult } from "../src/types.ts";

/** A model that answers from a script and records what it was sent. */
function fakeModel(replies: string[] | ((n: number) => string)) {
	const requests: { messages: ChatMessage[]; stop?: string[] }[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		const body = JSON.parse(String(init?.body));
		requests.push(body);
		const n = requests.length;
		const content = typeof replies === "function" ? replies(n) : (replies[n - 1] ?? "Done.");
		return new Response(
			JSON.stringify({
				choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
				usage: { prompt_tokens: 100 * n, completion_tokens: 20, total_tokens: 100 * n + 20 },
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }) satisfies ExecResult;

it("keeps read specs across tool context copies", async () => {
	await writeFile(path.join(workspace, "spec.md"), "```\nmodule m(input a);\n```");
	await writeFile(path.join(workspace, "m.v"), "module m(input b); endmodule");
	const model = fakeModel([
		"@tool read_file\npath: spec.md\n@end",
		"@tool compile\nfiles: m.v\n@end",
		"Done.",
	]);
	await run(model);
	expect(JSON.stringify(model.requests)).toContain("Missing: a. Extra: b.");
});

let root: string;
let agentDir: string;
let workspace: string;
let runsDir: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "agentbench-"));
	agentDir = path.join(root, "agents", "fpga");
	workspace = path.join(root, "work");
	runsDir = path.join(root, "runs");
	await mkdir(agentDir, { recursive: true });
	await mkdir(workspace, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "replace_lines", "compile", "run_sim"], maxTurns: 20 }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are an FPGA engineer.\n");
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

function run(model: ReturnType<typeof fakeModel>, exec: Exec = okExec, compileAfterEdit?: boolean, excludedMcpServers?: string[]) {
	return runAgent({
		agentDir,
		workspace,
		task: "Write a gain block.",
		server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
		runsDir,
		compileAfterEdit,
		excludedMcpServers,
		exec,
		fetchFn: model.fetchFn,
	});
}

async function traceEvents(dir: string) {
	const text = await readFile(path.join(dir, "trace.jsonl"), "utf8");
	return text.trim().split("\n").map((line) => JSON.parse(line) as { type: string; [k: string]: unknown });
}

describe("runAgent with a scripted model", () => {
	it("exposes repo_map in direct and terminal agent runs", async () => {
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Coder", tools: ["read_file", "repo_map"], maxTurns: 5 }));
		await writeFile(path.join(workspace, "feature.ts"), "export const feature = true;\n");
		const model = fakeModel(["@tool repo_map\nquery: feature\n@end", "Done."]);
		const result = await run(model);
		expect(result.toolCalls).toBe(1);
		expect(model.requests[0]!.messages[0]!.content).toContain("repo_map");
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("feature.ts");
	});

	it("blocks generated HDL testbench tools when the task forbids a testbench", async () => {
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Coder", tools: ["tb_skeleton", "tb_checks"], maxTurns: 5 }));
		const model = fakeModel(["@tool tb_skeleton\npath: tb_new.v\nmodule: dut\n@end", "Done."]);
		await runAgent({
			agentDir,
			workspace,
			task: "Write the design. Do not create or change any testbench.",
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		expect(model.requests[1]!.messages.at(-1)!.content).toContain(NO_TESTBENCH);
		await expect(readFile(path.join(workspace, "tb_new.v"), "utf8")).rejects.toThrow();
	});

	it("keeps Qwen reasoning in the trace and replays only the tool call", async () => {
		const model = fakeModel(["<think>Check the input file.</think>\n@tool read_file\npath: spec.md\n@end", "Done."]);
		const result = await run(model);
		expect(model.requests[0]).not.toHaveProperty("max_tokens");
		expect(model.requests[1]!.messages).toContainEqual({ role: "assistant", content: "@tool read_file\npath: spec.md\n@end" });
		expect(JSON.stringify(model.requests)).not.toContain("Check the input file.");
		expect(await traceEvents(result.traceDir)).toContainEqual(expect.objectContaining({ type: "response", kind: "call", reasoning: "Check the input file." }));
	});

	it("uses the configured whole-file limit for compile advice", async () => {
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: ["compile"], smallFileLines: 2 }));
		await writeFile(path.join(workspace, "a.v"), "module a;\nbad\nendmodule\n");
		const model = fakeModel(["@tool compile\nfiles: a.v\n@end", "Done."]);
		await run(model, async () => ({ code: 1, stderr: "a.v:2: syntax error", stdout: "", timedOut: false, notFound: false }));
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("Hint: a.v has 3 lines. Fix only the reported lines");
	});

	it("still reminds after a failed write", async () => {
		const model = fakeModel(["@tool write_file\npath: ../outside.v\n---\nx\n@end", "module a; endmodule", "Done."]);
		expect((await run(model)).modelCalls).toBe(3);
		expect(model.requests[2]!.messages.at(-1)!.content).toBe(SAVE_REMINDER);
	});
	it.each(["```verilog\nmodule a; endmodule\n```", "module a;\nendmodule"])("reminds once about unsaved code: %s", async (code) => {
		const model = fakeModel([code, code, "Should not be reached"]);
		const result = await run(model);
		expect(result.modelCalls).toBe(2);
		expect(model.requests[1]!.messages.at(-1)).toMatchObject({ role: "user", content: SAVE_REMINDER });
		expect(await traceEvents(result.traceDir)).toContainEqual(expect.objectContaining({ type: "guard", reason: expect.stringContaining("nothing is saved") }));
	});
	it("does not mistake fenced simulation output for unsaved source code", async () => {
		const model = fakeModel(["The reproduction is complete.\n\n```text\nFAIL sum got 0 wanted 10\n```"]);
		const result = await run(model);
		expect(result.reason).toBe("done");
		expect(result.modelCalls).toBe(1);
		expect(model.requests).toHaveLength(1);
	});

	it("compiles changed Verilog before the run may end and hands back a failure", async () => {
		let compiles = 0;
		const exec: Exec = async () => {
			compiles++;
			return compiles === 1
				? { code: 1, stdout: "", stderr: "a.v:1: syntax error\n", timedOut: false, notFound: false }
				: { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		};
		const model = fakeModel([
			"@tool write_file\npath: a.v\n---\nmodule a endmodule\n@end",
			"Done.",
			"@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end",
			"Fixed.",
		]);
		const result = await run(model, exec, false);
		expect(result.reason).toBe("done");
		expect(result.modelCalls).toBe(4);
		expect(String(model.requests[2]!.messages.at(-1)!.content)).toContain(FINAL_CHECK_FAILED);
		expect(String(model.requests[2]!.messages.at(-1)!.content)).toContain("syntax error");
		expect(compiles).toBe(2);
		const events = await traceEvents(result.traceDir);
		expect(events).toContainEqual(expect.objectContaining({ type: "guard", reason: expect.stringContaining("Final check: compile a.v: failed") }));
		expect(events).toContainEqual(expect.objectContaining({ type: "guard", reason: expect.stringContaining("Final check: compile a.v: ok") }));
	});

	it("gives one extra final compile round with only the exact diagnostic and source line", async () => {
		let compiles = 0;
		const diagnostic = `a.v:1: syntax error ${"detail".repeat(50)}`;
		const source = `module a endmodule // ${"source".repeat(50)}`;
		const exec: Exec = async () => {
			compiles++;
			return { code: compiles <= 3 ? 1 : 0, stdout: "", stderr: compiles <= 3 ? `${diagnostic}\n` : "", timedOut: false, notFound: false };
		};
		const model = fakeModel([
			`@tool write_file\npath: a.v\n---\n${source}\n@end`, "Done.", "Done.", "Done.",
			"@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end",
			"@tool compile\nfiles: a.v\n@end", "Fixed.",
		]);
		const result = await run(model, exec, false);
		expect(result.reason).toBe("done");
		expect(compiles).toBe(4);
		expect(model.requests[4]!.messages.at(-1)!.content).toBe(`${diagnostic}\n    1| ${source}`);
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a; endmodule\n");
	});

	it("bounds final compile recovery at three rounds without rewriting the design", async () => {
		let compiles = 0;
		const model = fakeModel(["@tool write_file\npath: a.v\n---\nmodule a endmodule\n@end", "Done.", "Done.", "Done.", "Done."]);
		await run(model, async () => { compiles++; return { code: 1, stdout: "", stderr: "a.v:1: syntax error", timedOut: false, notFound: false }; }, false);
		expect(compiles).toBe(3);
		expect(model.requests).toHaveLength(5);
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a endmodule\n");
	});

	it("does not run the final check when the model compiled its last change, or changed no Verilog", async () => {
		let compiles = 0;
		const exec: Exec = async () => { compiles++; return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }; };
		const compiled = fakeModel(["@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end", "@tool compile\nfiles: a.v\n@end", "Done."]);
		expect((await run(compiled, exec, false)).modelCalls).toBe(3);
		expect(compiles).toBe(1);
		const notes = fakeModel(["@tool write_file\npath: notes.md\n---\nhello\n@end", "Done."]);
		expect((await run(notes, exec, false)).modelCalls).toBe(2);
		expect(compiles).toBe(1);
	});

	it("does not remind after a successful write or a plain answer", async () => {
		const model = fakeModel(["@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end", "```verilog\nmodule a; endmodule\n```"]);
		expect((await run(model)).modelCalls).toBe(2);
		expect((await run(fakeModel(["No changes needed."]))).modelCalls).toBe(1);
	});
	it("reserves the internal malformed-call tool name when adding MCP tools", async () => {
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "MCP", tools: [], mcp: [{ name: "invalid", command: process.execPath, args: [path.resolve("test/fixtures/mcp-echo-server.mjs"), "--internal-call"], enabled: true }] }));
		const model = fakeModel(["@tool unknown\n@end", "Done."]);
		const result = await run(model);
		expect(await traceEvents(result.traceDir)).toContainEqual(expect.objectContaining({ text: expect.stringContaining('Tool name "invalid_call" is already in use.') }));
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("Write the call again");
	}, 30_000);

	it("does not apply the built-in edit policy to MCP tools with edit names", async () => {
		await writeFile(path.join(workspace, "small.txt"), "A small file.\n");
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "MCP", tools: [], mcp: [{ name: "replace", command: process.execPath, args: [path.resolve("test/fixtures/mcp-echo-server.mjs"), "--edit-lines"], enabled: true }] }));
		const model = fakeModel(["@tool replace_lines\npath: small.txt\nfrom: 1\nto: 1\n@end", "Done."]);
		const result = await run(model);
		expect(result.toolErrors).toBe(0);
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("MCP result");
	}, 30_000);

	it("adds MCP tools to the prompt and sends their results back to the model", async () => {
		const pidFile = path.join(root, "mcp-pid");
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "MCP", tools: [], mcp: [{ name: "docs", command: process.execPath, args: [path.resolve("test/fixtures/mcp-echo-server.mjs")], env: { MCP_PID_FILE: pidFile }, enabled: true }] }));
		const model = fakeModel(["@tool docs_echo\ntext: hello MCP\n@end", "Received it."]);
		const result = await run(model);
		expect(result.mcpEvidence).toEqual([{ name: "docs", status: "used" }]);
		const baselineModel = fakeModel(["Done without docs."]);
		const baseline = await run(baselineModel, okExec, undefined, ["docs"]);
		expect(baseline.mcpEvidence).toEqual([]);
		expect(baselineModel.requests[0]?.messages[0]?.content).not.toContain("docs_echo");
		expect(result.reason).toBe("done");
		expect(result.toolCalls).toBe(1);
		expect(result.toolErrors).toBe(0);
		expect(model.requests[0]!.messages[0]!.content).toContain("docs_echo");
		expect(model.requests[0]!.messages[0]!.content).toContain("Add two numbers for $&.");
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("hello MCP\nend");
		const pid = Number(await readFile(pidFile, "utf8"));
		expect(() => process.kill(pid, 0)).toThrow();
	}, 30_000);

	it("traces MCP startup problems and continues the run", async () => {
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "MCP", tools: [], mcp: [{ name: "docs", command: "missing-mcp-command-123", args: [], enabled: true }] }));
		const result = await run(fakeModel(["Done."]));
		expect(result.reason).toBe("done");
		expect(await traceEvents(result.traceDir)).toContainEqual(expect.objectContaining({ text: expect.stringContaining('MCP server "docs" could not start:') }));
	}, 30_000);

	it("allows range edits on small files by default (the whole-file rule is off unless an agent sets smallFileLines)", async () => {
		await writeFile(path.join(workspace, "a.v"), "old\n");
		const model = fakeModel(["@tool replace_lines\npath: a.v\nfrom: 1\nto: 1\n---\nwrong\n@end", "@tool write_file\npath: a.v\n---\nnew\n@end", "Done."]);
		const result = await run(model);
		expect(result.toolErrors).toBe(0);
		expect(model.requests[1]!.messages.at(-1)!.content).not.toContain("For a file this small");
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("new\n");
	});

	it("loads an optional skill as an ordinary read tool", async () => {
		await mkdir(path.join(agentDir, "skills"));
		await writeFile(path.join(agentDir, "skills", "math.md"), "---\nname: math\ndescription: Signed math\nalways: false\n---\nWiden first.");
		const model = fakeModel(["@tool use_skill\nname: math\n@end", "Read it."]);
		const result = await run(model);
		expect(result.toolErrors).toBe(0);
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("Widen first.");
		expect(result.skillEvidence).toContainEqual({ name: "math", status: "loaded" });

		const baseline = await loadAgent(agentDir, { excludedSkills: ["math"] });
		expect(baseline.systemPrompt).not.toContain("Signed math");
		expect(baseline.offeredSkills).not.toContain("math");
		const candidate = await loadAgent(agentDir, { skills: ["math"] });
		expect(candidate.systemPrompt).toContain("Widen first.");
		expect(candidate.pinnedSkills).toContain("math");
	});

	it("appends unchanged failure hints through the afterToolCall hook", async () => {
		await writeFile(path.join(workspace, "a.v"), "module a endmodule\n");
		const model = fakeModel([
			"@tool compile\nfiles: a.v\n@end", "@tool read_file\npath: a.v\n@end",
			"@tool compile\nfiles: a.v\n@end", "@tool read_file\npath: a.v\nfrom: 1\n@end",
			"@tool compile\nfiles: a.v\n@end", "Done.",
		]);
		const failing: Exec = async () => ({ code: 1, stderr: "a.v:1: syntax error", stdout: "", timedOut: false, notFound: false });
		await run(model, failing);
		expect(model.requests[5]!.messages.at(-1)!.content).toContain("Same result 3 times.");
	});

	it("sends model requests whole while they fit, trims what does not fit, and can disable trimming (RV3)", async () => {
		await writeFile(path.join(workspace, "short.md"), "first\nsecond\nthird\n" + "x".repeat(600));
		await writeFile(path.join(workspace, "long.md"), Array.from({ length: 100 }, (_, i) => `line ${i} ${"y".repeat(50)}`).join("\n"));
		const runOnce = async (file: string, enabled: boolean, contextTokens?: number) => {
			await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: ["read_file"], trimContext: enabled }));
			const model = fakeModel(Array.from({ length: 6 }, (_, index) => `@tool read_file\npath: ${file}\nfrom: ${index + 1}\n@end`).concat("Done."));
			await runAgent({
				agentDir, workspace, task: "Read it.", server: { baseUrl: "http://fake/v1", model: "fake", ...(contextTokens ? { contextTokens, maxTokens: 1000 } : {}) },
				commands: { compile: [], simulate: [] }, runsDir, exec: okExec, fetchFn: model.fetchFn,
			});
			return model.requests.at(-1)!.messages.map((message) => message.content).join("\n");
		};
		const fits = await runOnce("short.md", true);
		expect(fits).not.toContain("(older output trimmed)");
		// from: 1-4 each show the 600-character line in full (from: 5 and 6 are past the end).
		expect(fits.match(/x{600}/g)?.length).toBe(4);
		expect(await runOnce("long.md", true, 8000)).toContain(TRIMMED_NOTE_EN);
		expect(await runOnce("long.md", false, 8000)).not.toContain(TRIMMED_NOTE_EN);
	});

	it("aborts a never-ending model at the option time limit, overriding the agent default", async () => {
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: [], maxSeconds: 600 }));
		let reached!: () => void;
		const started = new Promise<void>((resolve) => { reached = resolve; });
		const fetchFn: typeof fetch = async (_url, init) => new Promise<Response>((_resolve, reject) => {
			reached();
			init?.signal?.addEventListener("abort", () => reject(new Error("Stopped")), { once: true });
		});
		vi.useFakeTimers();
		try {
			const pending = runAgent({ agentDir, workspace, runsDir, task: "Wait", server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, fetchFn, maxSeconds: 2 });
			await started;
			await vi.advanceTimersByTimeAsync(2000);
			const result = await pending;
			expect(result.reason).toBe("time");
			expect(result.error).toBeUndefined();
			expect(vi.getTimerCount()).toBe(0);
		} finally { vi.useRealTimers(); }
	});

	it("clears the timer when the run finishes itself", async () => {
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: [], maxSeconds: 600 }));
		vi.useFakeTimers();
		try {
			expect((await run(fakeModel(["Done."]))).reason).toBe("done");
			expect(vi.getTimerCount()).toBe(0);
		} finally { vi.useRealTimers(); }
	});

	it("uses the agent time limit and keeps existing text when a later model call hangs", async () => {
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: ["read_file"], maxSeconds: 1 }));
		await writeFile(path.join(workspace, "a.v"), "module a; endmodule\n");
		let reached!: () => void;
		const started = new Promise<void>((resolve) => { reached = resolve; });
		let calls = 0;
		const fetchFn: typeof fetch = async (_url, init) => {
			if (++calls === 1) return new Response(JSON.stringify({ choices: [{ message: { content: "Preparing.\n@tool read_file\npath: a.v\n@end" }, finish_reason: "stop" }] }), { headers: { "content-type": "application/json" } });
			return new Promise<Response>((_resolve, reject) => {
				reached();
				init?.signal?.addEventListener("abort", () => reject(new Error("Stopped")), { once: true });
			});
		};
		vi.useFakeTimers();
		try {
			const pending = runAgent({ agentDir, workspace, runsDir, task: "Wait", server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, fetchFn });
			await started;
			await vi.advanceTimersByTimeAsync(1000);
			const result = await pending;
			expect(result).toMatchObject({ reason: "time", finalText: "Preparing." });
			expect(result.error).toBeUndefined();
		} finally { vi.useRealTimers(); }
	});
	it("writes a file, compiles it, and finishes", async () => {
		const model = fakeModel([
			// No @end: the server cuts the reply at the stop sequence.
			"I will write the module.\n@tool write_file\npath: rtl/gain.v\n---\nmodule gain (\n  input wire clk\n);\nendmodule",
			"@tool compile\nfiles: rtl/gain.v\n@end",
			"Done. gain.v compiles.",
		]);
		const result = await run(model);

		expect(result.reason).toBe("done");
		expect(result.finalText).toBe("Done. gain.v compiles.");
		expect(result.modelCalls).toBe(3);
		expect(result.toolCalls).toBe(2);
		expect(result.toolErrors).toBe(0);
		expect(result.invalidCalls).toBe(0);
		expect(await readFile(path.join(workspace, "rtl", "gain.v"), "utf8")).toBe("module gain (\n  input wire clk\n);\nendmodule\n");

		// What the model was sent: a short system prompt, the task, then call and result as plain text.
		const first = model.requests[0]!;
		expect("stop" in first).toBe(false);
		expect(first.messages[0]!.role).toBe("system");
		expect(first.messages[0]!.content).toContain("You are an FPGA engineer.");
		expect(first.messages[0]!.content).toContain("write_file");
		expect(first.messages[1]).toEqual({ role: "user", content: "Write a gain block." });
		expect("tools" in first).toBe(false);

		const third = model.requests[2]!.messages;
		expect(third.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "assistant", "user"]);
		expect(third[2]!.content).toContain("@tool write_file");
		expect(third[2]!.content).toContain("module gain");
		expect(third[3]!.content).toMatch(/^@result write_file ok/);
		expect(third[5]!.content).toMatch(/^@result compile ok/);

		const events = await traceEvents(result.traceDir);
		expect(events[0]!.type).toBe("run_start");
		expect(events.filter((e) => e.type === "request")).toHaveLength(3);
		expect(events.filter((e) => e.type === "response")).toHaveLength(3);
		expect(events.filter((e) => e.type === "tool_result")).toHaveLength(2);
		expect(events.at(-1)!.type).toBe("run_end");
		const summary = JSON.parse(await readFile(path.join(result.traceDir, "summary.json"), "utf8"));
		expect(summary.reason).toBe("done");
		expect(summary.lastPromptTokens).toBe(300);
	});

	it("tells the model what was wrong with an unreadable or unknown call, and recovers", async () => {
		const model = fakeModel([
			"@tool write_file\n---\nmodule a; endmodule\n@end", // path missing
			"@tool make_file\npath: a.v\n@end", // no such tool
			"@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end",
			"Done.",
		]);
		const result = await run(model);

		expect(result.reason).toBe("done");
		expect(result.invalidCalls).toBe(2);
		expect(result.toolErrors).toBe(0);
		const second = model.requests[1]!.messages;
		// The model's own wrong text is replayed as it wrote it, followed by a clear error.
		expect(second.at(-2)!.content).toContain("@tool write_file");
		expect(second.at(-1)!.content).toContain('write_file needs a "path: ..." line.');
		expect(second.at(-1)!.content).toContain("@tool write_file\npath: <value>\n---");
		expect(second.at(-1)!.content).not.toContain("Write the call again in exactly this form");
		expect(model.requests[2]!.messages.at(-1)!.content).toContain('There is no tool named "make_file"');
		expect(model.requests[2]!.messages.at(-1)!.content).toContain("Write the call again in exactly this form");
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a; endmodule\n");
		const events = await traceEvents(result.traceDir);
		const retries = events.filter((e) => e.type === "invalid_retry");
		expect(retries).toHaveLength(2);
		expect(retries[0]).toMatchObject({ type: "invalid_retry", parsed: false });
		expect(retries[1]).toMatchObject({ type: "invalid_retry", parsed: true, tool: "write_file" });
		expect(result.invalidRetries).toBe(2);
		expect(result.invalidRetriesParsed).toBe(1);
	});

	it("accepts an empty --- on a tool without text, and never treats an empty reply as finished", async () => {
		await writeFile(path.join(workspace, "spec.md"), "Build a gain block.\n");
		const model = fakeModel(["@tool read_file\npath: spec.md\n---\n@end", "", "Read the spec."]);
		const result = await run(model);

		expect(result.reason).toBe("done");
		expect(result.finalText).toBe("Read the spec.");
		expect(result.invalidCalls).toBe(1);
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("Build a gain block.");
		expect(model.requests[2]!.messages.at(-1)!.content).toContain("Your reply was empty.");
	});

	it("stops a model that repeats the same call forever", async () => {
		const model = fakeModel(() => "@tool compile\nfiles: a.v\n@end");
		await writeFile(path.join(workspace, "a.v"), "module a; endmodule\n");
		const result = await run(model);

		expect(result.reason).toBe("loop");
		expect(result.blocked).toBe(3);
		// Two allowed calls, three blocked ones, then the run ends.
		expect(result.modelCalls).toBe(5);
		const events = await traceEvents(result.traceDir);
		expect(events.filter((e) => e.type === "guard")).toHaveLength(3);
	});

	it("reports a compile failure to the model as an error result", async () => {
		await writeFile(path.join(workspace, "a.v"), "module a endmodule\n");
		const failing: Exec = async () => ({ code: 2, stdout: "", stderr: "a.v:1: syntax error\n", timedOut: false, notFound: false });
		const model = fakeModel(["@tool compile\nfiles: a.v\n@end", "I could not fix it."]);
		const result = await run(model, failing);

		expect(result.reason).toBe("done");
		expect(result.toolErrors).toBe(1);
		expect(model.requests[1]!.messages.at(-1)!.content).toMatch(/^@result compile error\n[\s\S]*a\.v:1: syntax error/);
	});

	it("reports an unreachable model server as an error", async () => {
		const fetchFn = (async () => {
			throw new Error("connect ECONNREFUSED");
		}) as unknown as typeof fetch;
		const result = await runAgent({
			agentDir,
			workspace,
			task: "x",
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: ["iverilog"], simulate: ["vvp"] },
			runsDir,
			exec: okExec,
			fetchFn,
		});
		expect(result.reason).toBe("error");
		expect(result.error).toContain("Could not reach the model server");
		expect(result.serverFailure).toBe(true);
	});

	// REL3-A6 d2-2: the LM Studio engine terminated mid-run; the failure is the server's, not the worker's.
	it.each([
		["a stream error", () => new Response("data: {\"error\":\"Engine protocol predict request failed: fetch failed\"}\n\n", { headers: { "content-type": "text/event-stream" } }), true],
		["a 503 answer", () => new Response("engine unavailable", { status: 503 }), true],
		["a 400 answer", () => new Response("bad request: context length exceeded", { status: 400 }), false],
	])("marks %s as a model-server failure only when the server itself failed", async (_name, respond, expected) => {
		const fetchFn = (async () => respond()) as unknown as typeof fetch;
		const result = await runAgent({ agentDir, workspace, task: "x", server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir, exec: okExec, fetchFn });
		expect(result.reason).toBe("error");
		expect(result.serverFailure === true).toBe(expected);
	});
});

it("offers ask_user only to a listed top-level agent", async () => {
	const { loadAgent } = await import("../src/agent.ts");
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: ["ask_user"] }));
	expect((await loadAgent(agentDir)).specs.map((s) => s.name)).toContain("ask_user");
	expect((await loadAgent(agentDir, { depth: 1 })).specs.map((s) => s.name)).not.toContain("ask_user");
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: [] }));
	expect((await loadAgent(agentDir)).specs.map((s) => s.name)).not.toContain("ask_user");
});
it("excludes answering time and writes question counts and trace rows", async () => {
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: ["ask_user"] }));
	const model = fakeModel(["@tool ask_user\nassumption: One cycle.\n---\nLatency?\n@end", "Done."]);
	const result = await runAgent({ agentDir, workspace, task: "Work", server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir, fetchFn: model.fetchFn, maxSeconds: 0.15,
		onQuestion: async () => { await new Promise((resolve) => setTimeout(resolve, 200)); return "Two cycles."; } });
	expect(result.reason).toBe("done");
	expect(result).toMatchObject({ questions: 1, unanswered: 0 });
	expect(model.requests[1]!.messages.at(-1)!.content).toContain("Answer: Two cycles.");
	const { readTrace } = await import("../src/traces.ts");
	expect((await readTrace(runsDir, path.basename(result.traceDir)))!.rows.some((row) => row.kind === "question")).toBe(true);
});

it("uses the unavailable result without a code API hook", async () => {
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: ["ask_user"] }));
	const model = fakeModel(["@tool ask_user\n---\nReset?\n@end", "Done."]);
	const result = await run(model);
	expect(model.requests[1]!.messages.at(-1)!.content).toContain("No one can answer now. Continue with your assumption and state it in your final summary.");
	expect(JSON.parse(await readFile(path.join(result.traceDir, "summary.json"), "utf8"))).toMatchObject({ questions: 1, unanswered: 1 });
});

describe("REL3-A6 step 1: reply failures and real tool results are counted apart", () => {
	it("separates reasoning-only replies at the output limit, malformed calls, blocked repeats, successful and failed tools", async () => {
		await writeFile(path.join(workspace, "spec.md"), "Build a gain block.\n");
		await writeFile(path.join(workspace, "m.v"), "module m; endmodule\n");
		const script: { content: string; reasoning?: string; finish: string }[] = [
			{ content: "", reasoning: "thinking ".repeat(50), finish: "length" },
			{ content: "@tool read_file\npath: spec.md\n@end", finish: "stop" },
			{ content: "", reasoning: "thinking ".repeat(50), finish: "length" },
			{ content: "@tool compile\nfiles: m.v\n@end", finish: "stop" },
			{ content: "@tool write_file\n---\nmodule m; endmodule\n@end", finish: "stop" },
			{ content: "@tool write_file\n---\nmodule m; endmodule\n@end", finish: "stop" },
			{ content: "@tool write_file\n---\nmodule m; endmodule\n@end", finish: "stop" },
			{ content: "Done.", finish: "stop" },
		];
		let n = 0;
		const fetchFn = (async () => {
			const step = script[n++] ?? { content: "Done.", finish: "stop" };
			return new Response(JSON.stringify({
				choices: [{ message: { role: "assistant", content: step.content, ...(step.reasoning ? { reasoning: step.reasoning } : {}) }, finish_reason: step.finish }],
				usage: { prompt_tokens: 100, completion_tokens: step.finish === "length" ? 4096 : 20, total_tokens: 120 },
			}), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		const failingCompile: Exec = async () => ({ code: 1, stdout: "", stderr: "m.v:1: syntax error", timedOut: false, notFound: false });
		const result = await runAgent({
			agentDir, workspace, task: "Write a gain block.", server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir, exec: failingCompile, fetchFn,
		});

		// Executed engineering tools only: one read that worked and one compile that failed.
		expect(result.toolCalls).toBe(2);
		expect(result.toolErrors).toBe(1);
		// Protocol failures: two reasoning-only replies at the limit (not in a row) and three identical malformed calls.
		expect(result.invalidCalls).toBe(5);
		expect(result.replyFailures).toEqual({ emptyAtLimit: 2, empty: 0, cutOff: 0, malformed: 3 });
		// The loop guard blocked the third identical malformed call: still one reply failure, not two.
		expect(result.blocked).toBe(1);
		const summary = JSON.parse(await readFile(path.join(result.traceDir, "summary.json"), "utf8"));
		expect(summary).toMatchObject({ toolCalls: 2, toolErrors: 1, invalidCalls: 5, replyFailures: { emptyAtLimit: 2, empty: 0, cutOff: 0, malformed: 3 }, blocked: 1 });
	});
});

describe("REL3-A6 step 3: bounded recovery from replies cut at the output limit", () => {
	type Step = { content: string; reasoning?: string; finish: string };
	const capped: Step = { content: "", reasoning: "thinking ".repeat(50), finish: "length" };
	const scripted = (script: Step[], stream: boolean) => {
		const bodies: { messages: ChatMessage[] }[] = [];
		let n = 0;
		const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
			bodies.push(JSON.parse(String(init?.body)));
			const step = script[n++] ?? { content: "Done.", finish: "stop" };
			const usage = { prompt_tokens: 100, completion_tokens: step.finish === "length" ? 4096 : 20, total_tokens: 120 };
			if (!stream) return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: step.content, ...(step.reasoning ? { reasoning: step.reasoning } : {}) }, finish_reason: step.finish }], usage }), { status: 200, headers: { "content-type": "application/json" } });
			const events = [
				...(step.reasoning ? [{ choices: [{ delta: { reasoning: step.reasoning } }] }] : []),
				...(step.content ? [{ choices: [{ delta: { content: step.content } }] }] : []),
				{ choices: [{ delta: {}, finish_reason: step.finish }] }, { choices: [], usage },
			];
			return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
		}) as unknown as typeof fetch;
		return { fetchFn, bodies };
	};
	const go = (fetchFn: typeof fetch) => runAgent({ agentDir, workspace, task: "Write a gain block.", server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir, exec: okExec, fetchFn });

	for (const stream of [false, true]) {
		const mode = stream ? "streaming" : "non-streaming";
		it(`${mode}: one targeted retry, then a second capped reply stops the attempt with a diagnostic and writes nothing`, async () => {
			const model = scripted([capped, capped, { content: "@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end", finish: "stop" }], stream);
			const result = await go(model.fetchFn);
			expect(model.bodies).toHaveLength(2);
			expect(model.bodies[1]!.messages.at(-1)!.content).toContain("reached the output limit");
			expect(result.reason).toBe("reply_limit");
			expect(result.error).toMatch(/2 replies in a row reached the output limit/);
			expect(result.replyFailures).toEqual({ emptyAtLimit: 2, empty: 0, cutOff: 0, malformed: 0 });
			expect(result.toolCalls).toBe(0);
			await expect(readFile(path.join(workspace, "a.v"), "utf8")).rejects.toThrow();
		});

		it(`${mode}: a call cut by the limit followed by a capped reply also stops; the cut call never runs`, async () => {
			const cut: Step = { content: "@tool write_file\npath: a.v\n---\nmodule a;\n  wire x;", finish: "length" };
			const model = scripted([cut, capped], stream);
			const result = await go(model.fetchFn);
			expect(result.reason).toBe("reply_limit");
			expect(result.replyFailures).toEqual({ emptyAtLimit: 1, empty: 0, cutOff: 1, malformed: 0 });
			await expect(readFile(path.join(workspace, "a.v"), "utf8")).rejects.toThrow();
		});

		it(`${mode}: a capped reply then a valid call runs that call exactly once and continues`, async () => {
			const model = scripted([capped, { content: "@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end", finish: "stop" }, { content: "Done.", finish: "stop" }], stream);
			const result = await go(model.fetchFn);
			expect(result.reason).toBe("done");
			expect(result.toolCalls).toBe(1);
			expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a; endmodule\n");
			expect(result.replyFailures.emptyAtLimit).toBe(1);
		});
	}
});

describe("trace streaming metrics and stopReason", () => {
	it("records ttftMs and genTokPerSec from a streaming model with set delays", async () => {
		const encoder = new TextEncoder();
		const fetchFn = (async () => {
			const body = new ReadableStream<Uint8Array>({
				async start(controller) {
					await new Promise((r) => setTimeout(r, 60));
					controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Done" } }] })}\n\n`));
					await new Promise((r) => setTimeout(r, 100));
					controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "." }, finish_reason: "stop" }] })}\n\n`));
					controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 15, completion_tokens: 20, total_tokens: 35 } })}\n\n`));
					controller.enqueue(encoder.encode("data: [DONE]\n\n"));
					controller.close();
				},
			});
			return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
		}) as unknown as typeof fetch;

		const result = await runAgent({
			agentDir,
			workspace,
			task: "Write a gain block.",
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir,
			exec: okExec,
			fetchFn,
		});
		const events = await traceEvents(result.traceDir);
		const resp = events.find((e) => e.type === "response");
		expect(resp).toBeDefined();
		expect(typeof resp!.ttftMs).toBe("number");
		expect(resp!.ttftMs as number).toBeGreaterThanOrEqual(40);
		expect(resp!.ttftMs as number).toBeLessThan(300);
		expect(typeof resp!.genTokPerSec).toBe("number");
		expect(resp!.genTokPerSec as number).toBeGreaterThan(50);
		expect(resp!.genTokPerSec as number).toBeLessThan(400);
		expect(resp!.stopReason).toBe("stop");
		expect(resp!.runaway).toBeUndefined();
	});

	it("records stopReason and runaway when stopped by length", async () => {
		const fetchFn = (async () => new Response(
			JSON.stringify({
				choices: [{ message: { role: "assistant", content: "Partial output" }, finish_reason: "length" }],
				usage: { prompt_tokens: 50, completion_tokens: 100, total_tokens: 150 },
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		)) as unknown as typeof fetch;

		const result = await runAgent({
			agentDir,
			workspace,
			task: "Write a gain block.",
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir,
			exec: okExec,
			fetchFn,
		});
		const events = await traceEvents(result.traceDir);
		const resp = events.find((e) => e.type === "response");
		expect(resp).toMatchObject({ type: "response", stopReason: "length", runaway: true });
	});
});

describe("compile after every edit", () => {
	it("appends Compile: PASS on write_file for fpga when enabled, records it in trace, and counts for final check", async () => {
		let compiles = 0;
		const model = fakeModel([
			"@tool write_file\npath: m.v\n---\nmodule m; endmodule\n@end",
			"Done.",
		]);
		const result = await run(model, async () => {
			compiles++;
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		}, true);
		expect(compiles).toBe(1);
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("Compile: PASS");
		const events = await traceEvents(result.traceDir);
		expect(events).toContainEqual(expect.objectContaining({ type: "tool_result", tool: "write_file", ok: true, text: expect.stringContaining("Compile: PASS") }));
		expect(events.some((e) => e.type === "guard" && String(e.reason).includes("Final check"))).toBe(false);
	});

	it("appends short compile errors on replace_lines and still triggers final check if unfixed", async () => {
		const model = fakeModel([
			"@tool write_file\npath: m.v\n---\nmodule m;\nline2;\nline3;\nline4;\nendmodule\n@end",
			"@tool replace_lines\npath: m.v\nfrom: 2\nto: 2\n---\nbad\n@end",
			"Done.",
			"Done.",
			"Done.",
			"Done.",
		]);
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["write_file", "replace_lines", "compile"], smallFileLines: 0 }));
		const result = await run(model, async () => ({ code: 1, stdout: "", stderr: "m.v:2: syntax error", stdout2: "" } as unknown as ExecResult), true);
		expect(model.requests[2]!.messages.at(-1)!.content).toContain("Compile: FAIL");
		expect(model.requests[2]!.messages.at(-1)!.content).toContain("m.v:2: syntax error");
		const events = await traceEvents(result.traceDir);
		expect(events.some((e) => e.type === "guard" && String(e.reason).includes("Final check: compile m.v: failed"))).toBe(true);
	});

	it("does not compile testbench-only saves when no design is written yet", async () => {
		let compiles = 0;
		const model = fakeModel([
			"@tool write_file\npath: tb_m.v\n---\nmodule tb_m; endmodule\n@end",
			"Done.",
		]);
		await runAgent({
			agentDir,
			workspace,
			task: "Write a testbench tb_m.v.",
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			compileAfterEdit: true,
			exec: async () => { compiles++; return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }; },
			fetchFn: model.fetchFn,
		});
		expect(compiles).toBe(0);
		expect(model.requests[1]!.messages.at(-1)!.content).not.toContain("Compile:");
	});

	it("handles the three global compileAfterEdit cases (false, true, undefined)", async () => {
		const runWith = async (globalValue: boolean | undefined, fileValue: boolean | undefined) => {
			let compiles = 0;
			await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({
				name: "FPGA",
				tools: ["write_file", "compile"],
				...(fileValue !== undefined ? { compileAfterEdit: fileValue } : {}),
			}));
			const model = fakeModel([
				"@tool write_file\npath: m.v\n---\nmodule m; endmodule\n@end",
				"@tool compile\nfiles: m.v\n@end",
				"Done.",
			]);
			await runAgent({
				agentDir,
				workspace,
				task: "Write m.v.",
				server: { baseUrl: "http://fake/v1", model: "fake" },
				commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
				runsDir,
				compileAfterEdit: globalValue,
				exec: async () => { compiles++; return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }; },
				fetchFn: model.fetchFn,
			});
			return model.requests[1]!.messages.at(-1)!.content;
		};
		expect(await runWith(false, true)).not.toContain("Compile:");
		expect(await runWith(true, undefined)).toContain("Compile: PASS");
		expect(await runWith(true, false)).not.toContain("Compile:");
		expect(await runWith(undefined, undefined)).not.toContain("Compile:");
		expect(await runWith(undefined, true)).toContain("Compile: PASS");
	});
});

describe("instructions follow the allowed tools", () => {
	const UNAVAILABLE = /\b(run_sim|compile|tb_skeleton|tb_checks|use_skill|ask_agent|verifier)\b/;
	const builtIn = path.resolve("agents/fpga");

	async function systemPromptFor(tools: string[] | undefined, replies = ["Done."]) {
		const model = fakeModel(replies);
		const result = await runAgent({
			agentDir: builtIn,
			workspace,
			task: "Fix the counter.",
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] },
			runsDir,
			overrides: tools ? { tools } : undefined,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		const system = model.requests[0]!.messages.find((m) => m.role === "system")!.content as string;
		return { system, model, result };
	}

	const toolNames = (system: string) => [...system.slice(system.indexOf("\nTools:")).matchAll(/^- (\w+):/gm)].map((m) => m[1]);

	it("tells a restricted repair worker to save and finish, with no unavailable tool", async () => {
		const { system } = await systemPromptFor(["read_file", "replace_lines", "write_file"]);
		expect(toolNames(system).sort()).toEqual(["read_file", "replace_lines", "write_file"]);
		expect(system).toMatch(/save/i);
		expect(system).toMatch(/no tool call/i);
		expect(system).not.toMatch(UNAVAILABLE);
	});

	it("keeps simulation guidance for an unrestricted profile", async () => {
		const { system } = await systemPromptFor(undefined);
		expect(system).toContain("Run it with run_sim");
		expect(system).toContain("tb_skeleton");
		expect(system).toContain("Ask verifier");
	});

	it("gives a read-only profile no instruction to change files", async () => {
		const { system } = await systemPromptFor(["read_file"]);
		expect(toolNames(system)).toEqual(["read_file"]);
		expect(system).not.toMatch(UNAVAILABLE);
		expect(system).not.toMatch(/write_file|replace_lines/);
	});

	it("still rejects a call to a tool that is not allowed", async () => {
		const { model } = await systemPromptFor(["read_file", "write_file"], ["@tool run_sim\n@end", "Done."]);
		expect(String(model.requests[1]!.messages.at(-1)!.content)).toMatch(/run_sim/);
		expect(String(model.requests[1]!.messages.at(-1)!.content)).toMatch(/not|unknown|invalid/i);
	});

	it("keeps user-authored instructions and reports tools they name that are off", async () => {
		await writeFile(path.join(agentDir, "prompt.md"), "Run run_sim after every edit.\n");
		const { system, result } = await (async () => {
			const model = fakeModel(["Done."]);
			const result = await runAgent({ agentDir, workspace, task: "t", server: { baseUrl: "http://fake/v1", model: "fake" }, runsDir, commands: { compile: [], simulate: [] }, overrides: { tools: ["read_file"] }, exec: okExec, fetchFn: model.fetchFn });
			return { system: model.requests[0]!.messages[0]!.content as string, result };
		})();
		expect(system).toContain("Run run_sim after every edit.");
		expect(system).not.toMatch(/^- run_sim:/m);
		const events = await traceEvents(result.traceDir);
		expect(events.some((e) => e.type === "note" && String(e.text).includes("run_sim"))).toBe(true);
	});
});

describe("request accounting", () => {
	it("counts a request stopped mid-flight once, in the result and in the trace, and reports the trace folder first", async () => {
		const controller = new AbortController();
		let announced: string | undefined;
		let seenAtFirstRequest: string | undefined;
		let sent = 0;
		const fetchFn = (async (_url: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
			sent++;
			if (sent === 1) seenAtFirstRequest = announced;
			if (sent === 3) { controller.abort(); throw new DOMException("Aborted", "AbortError"); }
			const content = "@tool read_file\npath: spec.md\n@end";
			return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		await writeFile(path.join(workspace, "spec.md"), "spec");
		const result = await runAgent({
			agentDir, workspace, task: "Read the spec.", server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] }, runsDir, exec: okExec, fetchFn, signal: controller.signal,
			onTrace: (dir) => { announced = dir; },
		});
		expect(seenAtFirstRequest).toBe(result.traceDir);
		const events = await traceEvents(result.traceDir);
		const requests = events.filter((event) => event.type === "request");
		expect(requests.length).toBe(3);
		expect(result.modelCalls).toBe(requests.length);
		expect(result.features).toEqual({ errorHints: { enabled: false, delivered: 0 }, compileAfterEdit: { enabled: expect.any(Boolean), checks: 0 } });
	});
});
