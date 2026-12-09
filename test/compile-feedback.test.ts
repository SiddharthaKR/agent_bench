import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.ts";
import { createEngine } from "../src/engine.ts";
import { runWorkflow } from "../src/index.ts";
import { compileAfterEditEnabled } from "../src/tools/compile_settings.ts";
import type { AgentStep } from "../src/shared/api.ts";
import type { Exec, ExecResult } from "../src/types.ts";

const pass: ExecResult = { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
const syntax: ExecResult = { code: 1, stdout: "", stderr: "m.v:2: syntax error\nm.v:2: error: malformed statement", timedOut: false, notFound: false };
const missing: ExecResult = { code: -1, stdout: "", stderr: "", timedOut: false, notFound: true };
const WRITE = (file: string, body: string) => `@tool write_file\npath: ${file}\n---\n${body}\n@end`;

function fakeModel(replies: string[]) {
	const requests: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

let root: string;
let workspace: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "compile-feedback-"));
	workspace = path.join(root, "work");
	await mkdir(workspace, { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function agentDir(id: string, file: object = {}) {
	const dir = path.join(root, "agents", id);
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: id, tools: ["read_file", "write_file", "replace_lines"], smallFileLines: 0, ...file }));
	await writeFile(path.join(dir, "prompt.md"), "Edit the assigned file.\n");
	return dir;
}

async function worker(options: { id?: string; file?: object; global?: boolean; execs: ExecResult[]; replies: string[]; outputs?: string[] | null; compile?: string[]; task?: string }) {
	const model = fakeModel(options.replies);
	let calls = 0;
	const exec: Exec = async () => options.execs[Math.min(calls++, options.execs.length - 1)]!;
	const result = await runAgent({
		agentDir: await agentDir(options.id ?? "factory-rtl", options.file),
		workspace, task: options.task ?? "Fix m.v", server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: options.compile ?? ["iverilog", "-o", "{out}", "{files}"], simulate: [] },
		runsDir: path.join(root, "runs"), compileAfterEdit: options.global,
		...(options.outputs === null ? {} : { factoryOutputs: options.outputs ?? ["m.v", "notes.md"] }),
		exec, fetchFn: model.fetchFn,
	});
	const trace = (await readFile(path.join(result.traceDir, "trace.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as { type: string; [key: string]: unknown });
	return { model, result, trace, calls: () => calls, fed: (request: number) => model.requests[request]!.messages.at(-1)!.content };
}

describe("one resolver for compile after edit", () => {
	it("enables factory HDL workers on every route and keeps unrelated profiles unchanged", () => {
		const hdl = ["rtl/top.sv"];
		// App (engine passes true), CLI and evaluator (pass undefined) all resolve the same.
		expect(compileAfterEditEnabled("factory-rtl", undefined, true, hdl)).toBe(true);
		expect(compileAfterEditEnabled("factory-rtl", undefined, undefined, hdl)).toBe(true);
		// Explicit disable wins at every level.
		expect(compileAfterEditEnabled("factory-rtl", undefined, false, hdl)).toBe(false);
		expect(compileAfterEditEnabled("factory-rtl", false, undefined, hdl)).toBe(false);
		expect(compileAfterEditEnabled("factory-rtl", false, true, hdl)).toBe(false);
		// Unrelated profiles and non-HDL factory steps are unchanged.
		expect(compileAfterEditEnabled("factory-rtl", undefined, true)).toBe(false);
		expect(compileAfterEditEnabled("factory-rtl", undefined, true, ["notes.md"])).toBe(false);
		expect(compileAfterEditEnabled("factory-rtl", undefined, true, [])).toBe(false);
		expect(compileAfterEditEnabled("general", undefined, true, undefined)).toBe(false);
		expect(compileAfterEditEnabled("fpga", undefined, true)).toBe(true);
		expect(compileAfterEditEnabled("fpga", undefined, undefined)).toBe(false);
		expect(compileAfterEditEnabled("fpga", true, undefined)).toBe(true);
	});
});

describe("factory worker compile feedback", () => {
	it.each([{ label: "app route (global true)", global: true }, { label: "CLI and evaluator route (unset)", global: undefined }])("reports a broken edit, then a corrected edit: $label", async ({ global }) => {
		const run = await worker({ global, execs: [syntax, pass], replies: [WRITE("m.v", "module m(;\nendmodule"), WRITE("m.v", "module m; endmodule"), "Done."] });
		expect(run.fed(1)).toContain("Compile: FAIL");
		expect(run.fed(1)).toContain("m.v:2: syntax error");
		expect(run.fed(2)).toContain("Compile: PASS");
		expect(run.fed(2)).not.toContain("Compile: FAIL");
		const results = run.trace.filter(event => event.type === "tool_result").map(event => String(event.text));
		expect(results[0]).toContain("Compile: FAIL");
		expect(results[1]).toContain("Compile: PASS");
		expect(run.calls()).toBe(2);
	});

	it("does not need, and is not, permission to call a compile tool", async () => {
		const run = await worker({ global: true, execs: [syntax], replies: [WRITE("m.v", "module m(;\nendmodule"), "@tool compile\nfiles: m.v\n@end", "Done."] });
		const start = run.trace.find(event => event.type === "run_start")!;
		expect(start.tools).not.toContain("compile");
		expect(String(start.systemPrompt)).not.toMatch(/\b(run_sim|compile)\b/);
		expect(run.calls()).toBe(1);
		expect(run.fed(2)).not.toContain("Compile: PASS");
	});

	it("honours an explicit opt-out from the run, the agent file and a step", async () => {
		for (const options of [{ global: false }, { file: { compileAfterEdit: false } }, { global: true, file: { compileAfterEdit: false } }]) {
			const run = await worker({ ...options, execs: [syntax], replies: [WRITE("m.v", "module m(;\nendmodule"), "Done."] });
			expect(run.calls()).toBe(0);
			expect(run.fed(1)).not.toMatch(/Compile/);
		}
	});

	it("says when the compiler is unavailable and when no compile command exists", async () => {
		const unavailable = await worker({ execs: [missing], replies: [WRITE("m.v", "module m; endmodule"), "Done."] });
		expect(unavailable.fed(1)).toContain("Compile: UNAVAILABLE");
		expect(unavailable.fed(1)).toContain("not installed");
		expect(unavailable.fed(1)).not.toContain("Compile: FAIL");
		const none = await worker({ compile: [], execs: [pass], replies: [WRITE("m.v", "module m; endmodule"), "Done."] });
		expect(none.fed(1)).toContain("Compile skipped: no compile command is configured");
		expect(none.calls()).toBe(0);
	});

	it("is silent for non-HDL edits and explains a testbench-only save", async () => {
		const notes = await worker({ execs: [syntax], replies: [WRITE("notes.md", "# notes"), "Done."] });
		expect(notes.calls()).toBe(0);
		expect(notes.fed(1)).not.toMatch(/Compile/);
		const bench = await worker({ task: "Write a testbench tb_m.v.", outputs: ["tb_m.v"], execs: [syntax], replies: [WRITE("tb_m.v", "module tb_m; endmodule"), "Done."] });
		expect(bench.calls()).toBe(0);
		expect(bench.fed(1)).toContain("Compile skipped:");
	});

	it("leaves other profiles alone when the run switch is on", async () => {
		const run = await worker({ id: "general", global: true, outputs: null, execs: [syntax], replies: [WRITE("m.v", "module m(;\nendmodule"), "Done."] });
		expect(run.calls()).toBe(0);
		expect(run.fed(1)).not.toMatch(/Compile/);
	});

	it("compiles the design files already in the project, not only the saved one", async () => {
		await writeFile(path.join(workspace, "dep.v"), "module dep; endmodule");
		const seen: string[][] = [];
		const model = fakeModel([WRITE("m.v", "module m; dep d(); endmodule"), "Done."]);
		await runAgent({
			agentDir: await agentDir("factory-rtl"), workspace, task: "x", server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: [] }, runsDir: path.join(root, "runs"),
			factoryOutputs: ["m.v"], exec: async (_cmd, args) => { seen.push(args); return pass; }, fetchFn: model.fetchFn,
		});
		expect(seen[0]).toEqual(expect.arrayContaining(["dep.v", "m.v"]));
	});

	it("a compile pass on an earlier edit cannot certify a later failing edit", async () => {
		const run = await worker({
			id: "fpga", outputs: null, file: { tools: ["read_file", "write_file", "replace_lines", "compile"] }, global: true, execs: [pass, syntax, syntax, syntax, syntax],
			replies: [WRITE("m.v", "module m; endmodule"), WRITE("m.v", "module m(;\nendmodule"), "Done."],
		});
		expect(run.fed(1)).toContain("Compile: PASS");
		expect(run.fed(2)).toContain("Compile: FAIL");
		expect(run.trace.some(event => event.type === "guard" && String(event.reason).includes("Final check: compile m.v: failed"))).toBe(true);
	});
});

describe("same fixture through the CLI and app routes", () => {
	async function fixture(compileExec: Exec) {
		const files = {
			"config.json": JSON.stringify({ servers: { local: { baseUrl: "http://model.example/v1", model: "test-model" } }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: [] } }),
			"agents/factory-rtl/agent.json": JSON.stringify({ name: "RTL", tools: ["read_file", "write_file", "replace_lines"], smallFileLines: 0 }),
			"agents/factory-rtl/prompt.md": "Edit the assigned file.",
			"project/m.v": "module m; endmodule\n",
			"project/project.json": JSON.stringify({ commands: { acceptance: "node checks/pass.mjs" } }),
			"project/goal.json": JSON.stringify({ requirements: [{ id: "check", text: "Acceptance passes", checks: ["acceptance"] }] }),
			"project/checks/pass.mjs": "console.log('PASS');",
		};
		await mkdir(path.join(root, "agents", "factory-rtl"), { recursive: true });
		await mkdir(path.join(root, "project", "checks"), { recursive: true });
		await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(root, file), text)));
		const bodies: { messages: { role: string; content: string }[] }[] = [];
		let n = 0;
		const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
			bodies.push(JSON.parse(String(init?.body)));
			const content = ++n === 1 ? WRITE("m.v", "module m(;\nendmodule") : "Done.";
			return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		const exec: Exec = async (cmd, args, options) => /iverilog/i.test(cmd) ? compileExec(cmd, args, options) : (await import("../src/tools/index.ts")).realExec(cmd, args, options);
		const workflow = { id: "t", name: "T", task: "", vars: {}, factory: { version: 1 as const, mode: "yolo" as const, goal: "goal.json" }, steps: [
			{ id: "repair", name: "Repair", type: "agent" as const, agent: "factory-rtl", task: "{task}", tools: ["read_file", "write_file", "replace_lines"], outputs: [{ name: "design", kind: "hdl_source" as const, path: "m.v", required: true }] },
			{ id: "acceptance", name: "Acceptance", type: "command" as const, projectCommand: "acceptance" },
		] };
		return { bodies, fetchFn, exec, workflow, folder: path.join(root, "project") };
	}
	const feedback = (bodies: { messages: { role: string; content: string }[] }[]) => bodies[1]!.messages.at(-1)!.content.split("\n").filter(line => /^Compile/.test(line) || /syntax error/.test(line)).join("\n");

	it("gives the CLI adapter and the app engine equivalent feedback", async () => {
		const cli = await fixture(async () => syntax);
		await runWorkflow({ root, folder: cli.folder, task: "Fix m.v", fetchFn: cli.fetchFn, exec: cli.exec, workflow: cli.workflow });
		expect(feedback(cli.bodies)).toContain("Compile: FAIL");

		const app = await fixture(async () => syntax);
		const engine = createEngine({ root, agentsDirs: [path.join(root, "agents")], defaultFolder: app.folder, exec: app.exec, fetchFn: app.fetchFn });
		const run = await engine.createWorkflowRun({ workflow: app.workflow, folder: app.folder, server: "local", task: "Fix m.v", compileAfterEdit: true });
		await new Promise<void>((resolve) => { const off = run.subscribe((event) => { if (event.type === "state" && event.state.status !== "running") { off(); resolve(); } }); run.start(); });
		expect(feedback(app.bodies)).toBe(feedback(cli.bodies));

		const off = await fixture(async () => syntax);
		await runWorkflow({ root, folder: off.folder, task: "Fix m.v", fetchFn: off.fetchFn, exec: off.exec, workflow: { ...off.workflow, steps: [{ ...(off.workflow.steps[0] as AgentStep), compileAfterEdit: false }, off.workflow.steps[1]!] } });
		expect(feedback(off.bodies)).toBe("");
	}, 30_000);
});
