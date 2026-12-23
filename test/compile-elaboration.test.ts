import { spawnSync } from "node:child_process";
import { outsideRuns } from "./fixture-copy.ts";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.ts";
import { createEngine } from "../src/engine.ts";
import { runWorkflow } from "../src/index.ts";
import { createSession } from "../src/session.ts";
import { compileAfterEdit, unresolvedModules } from "../src/tools/edit_compile.ts";
import { realExec } from "../src/tools/index.ts";
import type { Exec, ExecResult } from "../src/types.ts";

const repo = path.resolve(import.meta.dirname, "..");
const ICARUS = [path.join("C:", "iverilog", "bin", "iverilog.exe"), "iverilog"].find((c) => (path.isAbsolute(c) ? existsSync(c) : spawnSync(c, ["-V"]).status === 0));
const real = ICARUS ? it : it.skip;
const COMPILE = [ICARUS ?? "iverilog", "-g2012", "-o", "{out}", "{files}"];

const done = (code: number, stderr = ""): ExecResult => ({ code, stdout: "", stderr, timedOut: false, notFound: false });

/** A small stand-in for iverilog: reports a syntax error or each module that no given file defines. */
const fakeIverilog: Exec = async (_cmd, args) => {
	const files = args.filter((a) => /\.(?:v|sv)$/.test(a));
	const sources = await Promise.all(files.map(async (f) => ({ f, text: await readFile(f, "utf8").catch(async () => readFile(path.join(process.cwd(), f), "utf8")) })));
	return fakeCompile(sources);
};
let fakeCwd = "";
async function fakeCompile(sources: { f: string; text: string }[]): Promise<ExecResult> {
	const defined = new Set(sources.flatMap(({ text }) => [...text.matchAll(/\bmodule\s+(\w+)/g)].map((m) => m[1]!)));
	const syntax = sources.flatMap(({ f, text }) => text.split("\n").flatMap((line, i) => (line.includes("SYNTAXERR") ? [`${f}:${i + 1}: syntax error`] : [])));
	if (syntax.length) return done(1, syntax.join("\n"));
	const missing = new Map<string, string>();
	for (const { f, text } of sources) {
		text.split("\n").forEach((line, i) => {
			const m = /^\s*([A-Za-z_]\w*)\s+(?:#\(.*?\)\s*)?\w+\s*\(/.exec(line);
			if (m && !defined.has(m[1]!) && !/^(?:module|input|output|always|assign|if|else|wire|reg|parameter|initial|task|function|repeat)$/.test(m[1]!) && !missing.has(m[1]!)) missing.set(m[1]!, `${f}:${i + 1}`);
		});
	}
	if (missing.size === 0) return done(0);
	const lines = [...missing].map(([name, at]) => `${at}: error: Unknown module type: ${name}`);
	return done(2, [...lines, `${missing.size + 1} error(s) during elaboration.`, "*** These modules were missing:", ...[...missing.keys()].map((n) => `        ${n} referenced 1 times.`), "***"].join("\n"));
}
const cwdExec: Exec = async (cmd, args, options) => { fakeCwd = options?.cwd ?? ""; return fakeIverilog(cmd, args.map((a) => (/\.(?:v|sv)$/.test(a) ? path.join(fakeCwd, a) : a)), options); };

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "compile-elab-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function copyFixture(name: string): Promise<string> {
	const target = path.join(root, name);
	await cp(path.join(repo, "examples", "factory", name), target, { recursive: true, filter: outsideRuns(path.join(repo, "examples", "factory", name)) });
	return target;
}
const ctxFor = (workspace: string, exec: Exec, extra: object = {}) => ({ workspace, exec, commands: { compile: COMPILE, simulate: [] }, ...extra });
const edit = (file: string) => ({ path: file });
/** What the board step may write. Everything else, including checks/, is given. */
const kcuBoard = { factoryOutputs: ["board/top.sv"] };
const kcuCore = { factoryOutputs: ["rtl/press_counter.sv"] };

describe("project-aware compile after an edit (real Icarus, project fixtures)", () => {
	real("the plan's negative control still fails, and the two public simulation commands elaborate", async () => {
		const dev = await copyFixture("kcu116-press-counter-dev");
		const run = (args: string[]) => spawnSync(ICARUS!, ["-g2012", ...args], { cwd: dev, encoding: "utf8" });
		const withTop = run(["-o", path.join(root, "a.out"), "rtl/press_counter.sv", "board/top.sv"]);
		expect(withTop.status).not.toBe(0);
		expect(withTop.stderr).toContain("Unknown module type: IBUFDS");
		expect(run(["-s", "press_tb", "-o", path.join(root, "b.out"), "rtl/press_counter.sv", "checks/press_tb.sv"]).status).toBe(0);
		expect(run(["-s", "board_tb", "-o", path.join(root, "c.out"), "rtl/press_counter.sv", "board/top.sv", "checks/board_tb.sv"]).status).toBe(0);
	});

	real.each([
		{ name: "kcu116-press-counter-dev", core: "rtl/press_counter.sv", board: "board/top.sv", primitive: "IBUFDS" },
		{ name: "kcu116-press-counter", core: "rtl/press_counter.sv", board: "board/top.sv", primitive: "IBUFDS" },
		{ name: "scu35-capture", core: "rtl/stream_capture.sv", board: "scu35/top.sv", primitive: "IBUFDS" },
	])("$name: a valid core edit passes on its own, a valid board edit passes with the public model", async ({ name, core, board, primitive }) => {
		const workspace = await copyFixture(name);
		const coreResult = await compileAfterEdit("replace_lines", edit(core), false, ctxFor(workspace, realExec, { factoryOutputs: [core] }));
		expect(coreResult).toMatchObject({ ok: true, status: "passed" });
		expect(coreResult!.text).toContain("Compile: PASS");
		// R4: the wrapper is verified with the edit, with its public model, and reported as a dependent rather than as an error.
		if (name.startsWith("kcu116")) expect(coreResult!.text).toContain(`Dependents: ${board} elaborates with this edit`);
		expect(coreResult!.text).not.toMatch(/Unknown module type/);
		expect(coreResult!.compiledFiles).not.toContain(board);

		const boardResult = await compileAfterEdit("replace_lines", edit(board), false, ctxFor(workspace, realExec, { factoryOutputs: [board] }));
		expect(boardResult).toMatchObject({ ok: true, status: "passed" });
		expect(boardResult!.text).toContain("public simulation model IBUFDS from checks/board_tb.sv");
		// The model is a simulation input; it is never recorded as a design file the edit compiled.
		expect(boardResult!.compiledFiles.some((file) => file.startsWith("checks/") || file.startsWith(".build"))).toBe(false);
		expect(primitive).toBe("IBUFDS");
	});

	// REL3-A6 live finding: the Factory seals known-bad copies of the editable files under checks/original/. They are a
	// control for the acceptance check, not design sources: compiling them beside the real files declared every module twice.
	real("the Factory's sealed original copies are never compiled beside the design", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		await mkdir(path.join(workspace, "checks", "original", "rtl"), { recursive: true });
		await cp(path.join(workspace, "rtl", "press_counter.sv"), path.join(workspace, "checks", "original", "rtl", "press_counter.sv"));
		await mkdir(path.join(workspace, "factory", "tests"), { recursive: true });
		await writeFile(path.join(workspace, "factory", "tests", "acceptance_tb.sv"), [
			"module acceptance_tb;", "  reg clk = 0, rst = 1, pressed = 0;", "  wire [3:0] count;",
			"  press_counter #(.STABLE_CYCLES(2)) dut (.clk(clk), .rst(rst), .pressed(pressed), .count(count));",
			"  initial begin $display(\"PASS\"); $finish; end", "endmodule", "",
		].join("\n"));
		const ctx = ctxFor(workspace, realExec, { factoryOutputs: ["factory/tests/acceptance_tb.sv", "rtl/press_counter.sv"] });
		for (const file of ["factory/tests/acceptance_tb.sv", "rtl/press_counter.sv"]) {
			const result = await compileAfterEdit("write_file", edit(file), false, ctx);
			expect(result!.text).not.toMatch(/already been declared/);
			expect(result!.compiledFiles.some((compiled) => compiled.startsWith("checks/original/"))).toBe(false);
			expect(result).toMatchObject({ ok: true, status: "passed" });
		}
	});

	real("a missing uppercase user module is incomplete even when the public model for another primitive exists", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		const file = path.join(workspace, "rtl", "press_counter.sv");
		await writeFile(file, (await readFile(file, "utf8")).replace(/endmodule\s*$/, "    MISSING_FIFO fifo (.clk(clk));\nendmodule\n"));
		const result = await compileAfterEdit("write_file", edit("rtl/press_counter.sv"), false, ctxFor(workspace, realExec, kcuCore));
		expect(result).toMatchObject({ ok: false, status: "incomplete", compiledFiles: [] });
		expect(result!.text).toContain("MISSING_FIFO");
		expect(result!.text).not.toContain("Compile: PASS");
		const board = await compileAfterEdit("write_file", edit("board/top.sv"), false, ctxFor(workspace, realExec, kcuBoard));
		expect(board).toMatchObject({ ok: false, status: "incomplete" });
		expect(board!.text).toContain("MISSING_FIFO");
		expect(board!.text).not.toMatch(/IBUFDS \(/);
	});

	real("without the public model the board edit is incomplete, names the primitive and the scope, and certifies nothing", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		await rm(path.join(workspace, "checks", "board_tb.sv"));
		const result = await compileAfterEdit("replace_lines", edit("board/top.sv"), false, ctxFor(workspace, realExec, kcuBoard));
		expect(result).toMatchObject({ ok: false, status: "incomplete", compiledFiles: [] });
		expect(result!.text).toContain("IBUFDS");
		expect(result!.text).toContain("board/top.sv");
		expect(result!.text).toContain("rtl/press_counter.sv");
		expect(result!.text).toMatch(/Syntax only: no syntax errors/);
		expect(result!.text).not.toContain("Compile: PASS");
	});

	real("a model the step may write itself is not a public model", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		const result = await compileAfterEdit("replace_lines", edit("board/top.sv"), false, ctxFor(workspace, realExec, { factoryOutputs: ["board/top.sv", "checks/board_tb.sv"] }));
		expect(result).toMatchObject({ ok: false, status: "incomplete" });
	});

	real("a syntax error in the edit is reported as a failure, not as a missing library", async () => {
		const workspace = await copyFixture("kcu116-press-counter-dev");
		const file = path.join(workspace, "board", "top.sv");
		await writeFile(file, (await readFile(file, "utf8")).replace("assign led = 4'd0;", "assign led = ;"));
		const result = await compileAfterEdit("replace_lines", edit("board/top.sv"), false, ctxFor(workspace, realExec, kcuBoard));
		expect(result).toMatchObject({ ok: false, status: "failed" });
		expect(result!.text).toContain("Compile: FAIL");
		expect(result!.text).toMatch(/top\.sv:\d+: syntax error/);
	});

	real("a valid edit, then an invalid one: the second is not covered by the first pass", async () => {
		const workspace = await copyFixture("scu35-capture");
		const ctx = ctxFor(workspace, realExec, { factoryOutputs: ["scu35/top.sv"] });
		expect(await compileAfterEdit("replace_lines", edit("scu35/top.sv"), false, ctx)).toMatchObject({ ok: true });
		const file = path.join(workspace, "scu35", "top.sv");
		await writeFile(file, (await readFile(file, "utf8")).replace("endmodule", "    scu35_ghost g (.clk(clk));\nendmodule"));
		const second = await compileAfterEdit("replace_lines", edit("scu35/top.sv"), false, ctx);
		expect(second).toMatchObject({ ok: false, status: "incomplete", compiledFiles: [] });
		expect(second!.text).toContain("scu35_ghost");
	});
});

describe("project-aware compile after an edit (fake compiler)", () => {
	async function project(files: Record<string, string>) {
		const workspace = path.join(root, "work");
		for (const [rel, text] of Object.entries(files)) {
			await mkdir(path.dirname(path.join(workspace, rel)), { recursive: true });
			await writeFile(path.join(workspace, rel), text);
		}
		return workspace;
	}
	const files = {
		"rtl/core.sv": "module core(input clk);\nendmodule\n",
		"top/top.sv": "module top(input clk);\n    IBUFDS ibuf (.I(clk));\n    core c (.clk(clk));\nendmodule\n",
		"checks/top_tb.sv": "module IBUFDS(input I);\nendmodule\nmodule top_tb;\n    top dut ();\nendmodule\n",
	};

	it("compiles the core without the board that depends on it, and the board with the given model", async () => {
		const workspace = await project(files);
		const core = await compileAfterEdit("write_file", edit("rtl/core.sv"), false, ctxFor(workspace, cwdExec, { factoryOutputs: ["rtl/core.sv"] }));
		expect(core).toMatchObject({ ok: true, status: "passed" });
		const board = await compileAfterEdit("write_file", edit("top/top.sv"), false, ctxFor(workspace, cwdExec, { factoryOutputs: ["top/top.sv"] }));
		expect(board).toMatchObject({ ok: true, status: "passed" });
		expect(board!.text).toContain("IBUFDS from checks/top_tb.sv");
		expect(board!.compiledFiles).toEqual(expect.arrayContaining(["rtl/core.sv", "top/top.sv"]));
	});

	it("without ownership information no file counts as a public model", async () => {
		const workspace = await project(files);
		const result = await compileAfterEdit("write_file", edit("top/top.sv"), false, ctxFor(workspace, cwdExec));
		expect(result).toMatchObject({ ok: false, status: "incomplete" });
		expect(result!.text).toContain("IBUFDS");
		// A protected entry names a given file or folder.
		const given = await compileAfterEdit("write_file", edit("top/top.sv"), false, ctxFor(workspace, cwdExec, { protect: ["checks"] }));
		expect(given).toMatchObject({ ok: true });
	});

	it("reports a typo'd user module as incomplete, never a pass", async () => {
		const workspace = await project({ ...files, "rtl/core.sv": "module core(input clk);\n    MISSING_FIFO f (.clk(clk));\nendmodule\n" });
		const result = await compileAfterEdit("write_file", edit("rtl/core.sv"), false, ctxFor(workspace, cwdExec, { factoryOutputs: ["rtl/core.sv"] }));
		expect(result).toMatchObject({ ok: false, status: "incomplete", compiledFiles: [] });
		expect(result!.text).toContain("MISSING_FIFO");
		expect(result!.text).not.toContain("Compile: PASS");
	});

	it("keeps a real syntax error as a failure when a module is also missing", async () => {
		const workspace = await project({ ...files, "rtl/core.sv": "module core(input clk);\n    SYNTAXERR\n    MISSING_FIFO f (.clk(clk));\nendmodule\n" });
		const result = await compileAfterEdit("write_file", edit("rtl/core.sv"), false, ctxFor(workspace, cwdExec, { factoryOutputs: ["rtl/core.sv"] }));
		expect(result).toMatchObject({ ok: false, status: "failed" });
		expect(result!.text).toContain("Compile: FAIL");
		expect(result!.text).toContain("syntax error");
	});

	it("keeps a real error that comes with an unknown module in the same output", async () => {
		const exec: Exec = async () => done(1, "rtl/core.sv:3: error: x is not a valid l-value in core.\nrtl/core.sv:4: error: Unknown module type: MISSING_FIFO\n2 error(s) during elaboration.\n*** These modules were missing:\n        MISSING_FIFO referenced 1 times.\n***");
		const workspace = await project(files);
		const result = await compileAfterEdit("write_file", edit("rtl/core.sv"), false, ctxFor(workspace, exec, { factoryOutputs: ["rtl/core.sv"] }));
		expect(result).toMatchObject({ ok: false, status: "failed" });
		expect(result!.text).toContain("not a valid l-value");
		expect(result!.text).toContain("MISSING_FIFO");
	});

	it("leaves the unavailable compiler and a skipped check as before", async () => {
		const workspace = await project(files);
		const none = await compileAfterEdit("write_file", edit("rtl/core.sv"), false, ctxFor(workspace, async () => ({ ...done(-1), notFound: true }), kcuCore));
		expect(none).toMatchObject({ ok: false, status: "unavailable" });
		expect(none!.text).toContain("Compile: UNAVAILABLE");
	});

	it("parses missing modules from Icarus and Verilator messages", () => {
		expect([...unresolvedModules(["board/top.sv:11: error: Unknown module type: IBUFDS", "2 error(s) during elaboration.", "*** These modules were missing:", "IBUFDS referenced 1 times.", "***"]).keys()]).toEqual(["IBUFDS"]);
		expect([...unresolvedModules(["%Error: a.v:3:1: Cannot find file containing module: 'FOO'"]).keys()]).toEqual(["FOO"]);
		expect(unresolvedModules(["a.v:2: syntax error"]).size).toBe(0);
	});
});

describe("the same unresolved edit through each route", () => {
	const WRITE = (file: string, body: string) => `@tool write_file\npath: ${file}\n---\n${body}\n@end`;
	const board = "module top(input clk);\n    IBUFDS ibuf (.I(clk));\nendmodule";
	const typo = "module top(input clk);\n    MISSING_FIFO f (.clk(clk));\nendmodule";
	const model = "module IBUFDS(input I);\nendmodule\nmodule top_tb;\n    top dut ();\nendmodule\n";

	async function seed(dir: string) {
		await mkdir(path.join(dir, "checks"), { recursive: true });
		await writeFile(path.join(dir, "top.sv"), "module top(input clk);\nendmodule\n");
		await writeFile(path.join(dir, "checks", "top_tb.sv"), model);
	}
	function fakeModel(reply: string) {
		const requests: { messages: { role: string; content: string }[] }[] = [];
		const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
			requests.push(JSON.parse(String(init?.body)));
			const content = requests.length === 1 ? reply : "Done.";
			return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		return { fetchFn, requests };
	}
	const compileLines = (text: string) => text.split("\n").filter((line) => /^Compile|^Syntax only/.test(line));

	async function agentRoute(body: string) {
		const workspace = path.join(root, "agent-work");
		await seed(workspace);
		const dir = path.join(root, "agents", "factory-rtl");
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "RTL", tools: ["read_file", "write_file", "replace_lines"], smallFileLines: 0 }));
		await writeFile(path.join(dir, "prompt.md"), "Edit.\n");
		const llm = fakeModel(WRITE("top.sv", body));
		const result = await runAgent({ agentDir: dir, workspace, task: "Edit top.sv", server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: COMPILE, simulate: [] }, runsDir: path.join(root, "runs"), factoryOutputs: ["top.sv"], exec: cwdExec, fetchFn: llm.fetchFn });
		const trace = (await readFile(path.join(result.traceDir, "trace.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { type: string; text?: string });
		return { fed: llm.requests[1]!.messages.at(-1)!.content, persisted: trace.find((event) => event.type === "tool_result")!.text!, result };
	}

	it("a factory worker sees and stores the same result, and a valid board edit passes with the model", async () => {
		const passed = await agentRoute(board);
		expect(compileLines(passed.fed)[0]).toContain("Compile: PASS");
		expect(passed.persisted).toContain("Compile: PASS");

		await rm(path.join(root, "agent-work"), { recursive: true, force: true });
		const incomplete = await agentRoute(typo);
		expect(compileLines(incomplete.fed)).toEqual(compileLines(incomplete.persisted));
		expect(incomplete.fed).toContain("Compile: INCOMPLETE");
		expect(incomplete.fed).toContain("MISSING_FIFO");
		expect(incomplete.fed).not.toContain("Compile: PASS");
	});

	it("the CLI and the app engine route give the model the same incomplete feedback", async () => {
		async function fixture() {
			const dir = path.join(root, "project");
			await rm(dir, { recursive: true, force: true });
			await seed(dir);
			await mkdir(path.join(root, "agents", "factory-rtl"), { recursive: true });
			await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: { local: { baseUrl: "http://model.example/v1", model: "m" } }, commands: { compile: COMPILE, simulate: [] } }));
			await writeFile(path.join(root, "agents", "factory-rtl", "agent.json"), JSON.stringify({ name: "RTL", tools: ["read_file", "write_file", "replace_lines"], smallFileLines: 0 }));
			await writeFile(path.join(root, "agents", "factory-rtl", "prompt.md"), "Edit.");
			await writeFile(path.join(dir, "project.json"), JSON.stringify({ commands: { acceptance: "node -e \"process.exit(0)\"" } }));
			await writeFile(path.join(dir, "goal.json"), JSON.stringify({ requirements: [{ id: "check", text: "Acceptance passes", checks: ["acceptance"] }] }));
			const llm = fakeModel(WRITE("top.sv", typo));
			const workflow = { id: "t", name: "T", task: "", vars: {}, factory: { version: 1 as const, mode: "yolo" as const, goal: "goal.json" }, steps: [
				{ id: "repair", name: "Repair", type: "agent" as const, agent: "factory-rtl", task: "{task}", tools: ["read_file", "write_file", "replace_lines"], outputs: [{ name: "design", kind: "hdl_source" as const, path: "top.sv", required: true }] },
				{ id: "acceptance", name: "Acceptance", type: "command" as const, projectCommand: "acceptance" },
			] };
			const exec: Exec = async (cmd, args, options) => /iverilog/i.test(cmd) ? cwdExec(cmd, args, options) : realExec(cmd, args, options);
			return { llm, workflow, exec, folder: dir };
		}
		const cli = await fixture();
		await runWorkflow({ root, folder: cli.folder, task: "Edit top.sv", fetchFn: cli.llm.fetchFn, exec: cli.exec, workflow: cli.workflow });
		const app = await fixture();
		const engine = createEngine({ root, agentsDirs: [path.join(root, "agents")], defaultFolder: app.folder, exec: app.exec, fetchFn: app.llm.fetchFn });
		const run = await engine.createWorkflowRun({ workflow: app.workflow, folder: app.folder, server: "local", task: "Edit top.sv", compileAfterEdit: true });
		await new Promise<void>((resolve) => { const off = run.subscribe((event) => { if (event.type === "state" && event.state.status !== "running") { off(); resolve(); } }); run.start(); });
		const cliLines = compileLines(cli.llm.requests[1]!.messages.at(-1)!.content);
		expect(cliLines[0]).toContain("Compile: INCOMPLETE");
		expect(cliLines.join("\n")).toContain("MISSING_FIFO");
		expect(compileLines(app.llm.requests[1]!.messages.at(-1)!.content)).toEqual(cliLines);
	}, 30_000);

	it("an interactive session reports an unresolved module as incomplete too", async () => {
		const workspace = path.join(root, "session-work");
		await seed(workspace);
		await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA", tools: ["read_file", "write_file", "replace_lines", "compile"] }));
		await writeFile(path.join(root, "agents", "fpga", "prompt.md"), "FPGA.\n");
		const llm = fakeModel(WRITE("top.sv", typo));
		const session = await createSession({ id: "s", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: COMPILE, simulate: [] }, runsDir: path.join(root, "runs"), askFirst: false, verifyAfterEdit: false, compileAfterEdit: true, exec: cwdExec, fetchFn: llm.fetchFn });
		await new Promise<void>((resolve) => {
			let worked = false;
			session.subscribe((event) => {
				if (event.type !== "status") return;
				if (event.state !== "idle") worked = true;
				else if (worked) resolve();
			});
			session.send("Edit top.sv");
		});
		const fed = llm.requests[1]!.messages.at(-1)!.content;
		expect(fed).toContain("Compile: INCOMPLETE");
		expect(fed).not.toContain("Compile: PASS");
	}, 30_000);
});
