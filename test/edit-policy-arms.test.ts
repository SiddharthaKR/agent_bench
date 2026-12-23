import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyToolMarkers, loadAgent, runAgent } from "../src/agent.ts";
import { createEngine } from "../src/engine.ts";
import { runWorkflow } from "../src/index.ts";
import { validateWorkflow } from "../src/workflow.ts";
import { resolveEditPolicy, summarizeEdit, type EditPolicy } from "../src/tools/edit_policy.ts";
import type { AgentStep } from "../src/shared/api.ts";
import type { Exec, ExecResult } from "../src/types.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const FPGA = path.resolve("agents/fpga");

/** System prompt hashes of agents/fpga captured BEFORE the editPolicy change, for each tool profile. */
const BEFORE = {
	factory: { tools: ["read_file", "replace_lines", "write_file"], hash: "b059341d73c4f11a995da2961635f33e1166e904d2cafddf4731737596a79d91" },
	writeOnly: { tools: ["read_file", "write_file"], hash: "b32ab5ebaab08b61eeb046c43d28c594a628a56ed9564a6daeb88e886368acb6" },
	replaceOnly: { tools: ["read_file", "replace_lines"], hash: "9a0f37487f56c0206ba266fb92ea76c32937ac4f88b5b694915e2304fc18fb72" },
	readOnly: { tools: ["read_file"], hash: "f7a09802a6d2cfe3cea89e8a403ec65ca13865dfee4398ee60c4d301cdf0a0e1" },
	fullSim: { tools: ["read_file", "write_file", "replace_lines", "compile", "run_sim"], hash: "31a028aa2c16d416cedcc52907752899d984a99f0470c4700ba47f18b14b0a86" },
	fullNoSim: { tools: ["read_file", "write_file", "replace_lines", "compile"], hash: "769de9b7e8b17aa9eb8b8461ab04965f7da2be45bf53d4b0146cc25b89f4c332" },
} as const;
const DEFAULT_PROFILE_HASH = "735f09f1568c1bade71868f115166651183661e2e68a699f33415d350a8bffde";

const prompt = async (tools: readonly string[] | undefined, editPolicy?: EditPolicy) =>
	(await loadAgent(FPGA, { ...(tools ? { overrides: { tools: [...tools] } } : {}), ...(editPolicy ? { editPolicy } : {}) })).systemPrompt;
/**
 * REL3-A6 harness 4 changed only the tool-call example: required arguments show their own names instead of the sample
 * "notes.txt" and "1", plus one line saying to replace them. Mapping that back must give the baseline exactly, so any
 * other change to these prompts still fails here.
 */
const beforeExampleChange = (text: string) => text
	.replace("\nReplace each <name> with a real value from your task or an earlier result.", "")
	.replace(/^(\w+): <\1>$/gm, (_line, name: string) => `${name}: ${name === "from" || name === "to" ? "1" : "notes.txt"}`);
/**
 * Since DEFAULT_PROFILE_HASH the full profile gained exactly three tool-help changes: the rtl_lint tool (REL3-H),
 * search_code's literal=true option with its longer summary, and tb_skeleton's parameters argument. Each must appear exactly once, word for word, and is mapped
 * back to the earlier shape; any other change to the default prompt still fails the hash.
 */
const RTL_LINT_SECTION = [
	"- rtl_lint: Lint RTL without editing, compiling, simulating, synthesizing or implementing. checks=auto (default) uses the native Vivado RTL linter (synth_design -lint) on an isolated copy of the open Vivado project, else Verilator. checks=vivado, verilator or builtin chooses an engine; a requested engine that cannot run is reported, never replaced by another.",
	"    files (optional, text): project-relative RTL files for verilator or builtin, separated by spaces or commas",
	"    checks (optional, text): auto (default), vivado, verilator or builtin",
	"    top (optional, text): module to lint with Vivado; default: the project's top",
].join("\n");
const SEARCH_CODE_ARGS = [
	"    pattern (required, text): regular expression; plain text if it is not a valid regex",
	"    path (optional, text): folder or file to search, default the whole project",
	"    glob (optional, text): only files matching this, for example *.sv or src/**/*.ts",
	"    ignore_case (optional, text): true to ignore upper/lower case",
];
const SEARCH_CODE_SECTION = {
	now: [
		"- search_code: Search the project's text files for a regex, or exact text with literal=true. Prints path:line: text. Generated Vivado folders (.Xil, *.runs, *.cache, *.sim) are searched only when named as path.",
		...SEARCH_CODE_ARGS,
		"    literal (optional, text): true to search the pattern as exact text, for example data[7]",
	].join("\n"),
	before: ["- search_code: Search the project's text files for a regex (or literal text). Prints path:line: text.", ...SEARCH_CODE_ARGS].join("\n"),
};
/** RFSoC board t05 (361c58f): tb_skeleton takes parameter values for the instance. One argument line, nothing else. */
const TB_SKELETON_PARAMETERS = "    parameters (optional, text): parameter values for the design instance, e.g. WIDTH=8, DEPTH=16";
const replaceOnce = (text: string, from: string, to: string) => {
	expect(text.split(from).length - 1, from).toBe(1);
	return text.replace(from, () => to);
};
const beforeProfileAdditions = (text: string) => {
	let out = replaceOnce(text, `\n${RTL_LINT_SECTION}\n- `, "\n- ");
	out = replaceOnce(out, `\n${SEARCH_CODE_SECTION.now}\n- `, `\n${SEARCH_CODE_SECTION.before}\n- `);
	out = replaceOnce(out, `\n${TB_SKELETON_PARAMETERS}`, "");
	expect(out).not.toContain("rtl_lint");
	expect(out).not.toContain("literal=true");
	expect(out).not.toMatch(/^ {4}literal \(/m);
	return out;
};

describe("prompt for the unset policy is byte-identical to before the change", () => {
	it.each(Object.entries(BEFORE))("%s", async (_name, { tools, hash }) => {
		expect(sha(beforeExampleChange(await prompt(tools)))).toBe(hash);
		expect(sha(beforeExampleChange(await prompt(tools, "rewrite")))).toBe(hash);
	});
	it("full default profile", async () => { expect(sha(beforeProfileAdditions(beforeExampleChange(await prompt(undefined))))).toBe(DEFAULT_PROFILE_HASH); });
	it("keeps the 150-line rewrite rule and write_file save line for the factory worker", async () => {
		const text = await prompt(BEFORE.factory.tools);
		expect(text).toContain("- For files of at most 150 lines, rewrite the whole file with write_file instead of replace_lines.");
		expect(text).toContain("- Save every change with write_file, then finish. Code in your reply is not saved.");
		expect(text).not.toMatch(/\[policy:/);
	});
});

describe("effective prompt per policy and tool profile", () => {
	const REWRITE_RULE = "rewrite the whole file with write_file";
	const MINIMAL_RULE = "Change only the lines that are wrong, with replace_lines";
	const NEW_FILE = "Use write_file only to create a new file.";
	const RELOAD = "read the file again before you retry";

	it("minimal with both edit tools prefers replace_lines and saves with it", async () => {
		const text = await prompt(BEFORE.factory.tools, "minimal");
		expect(text).toContain(MINIMAL_RULE);
		expect(text).toContain("Keep every other assignment, state transition, reset, enable, handshake and timing behaviour exactly as it is.");
		expect(text).toContain(NEW_FILE);
		expect(text).toContain(RELOAD);
		expect(text).toContain("- Save every change with replace_lines, then finish.");
		expect(text).not.toContain(REWRITE_RULE);
		expect(text).not.toContain("Save every change with write_file");
		expect(text).not.toMatch(/\[policy:/);
	});
	it("minimal still honours a run_sim profile", async () => {
		const text = await prompt(BEFORE.fullSim.tools, "minimal");
		expect(text).toContain(MINIMAL_RULE);
		expect(text).not.toContain(REWRITE_RULE);
		expect(text).not.toMatch(/Save every change/);
	});
	it("minimal with write_file only falls back to the rewrite wording and names no missing tool", async () => {
		const text = await prompt(BEFORE.writeOnly.tools, "minimal");
		expect(sha(beforeExampleChange(text))).toBe(BEFORE.writeOnly.hash);
		expect(text).not.toContain("replace_lines");
		expect(resolveEditPolicy("minimal", new Set(BEFORE.writeOnly.tools))).toEqual({ requested: "minimal", effective: "rewrite", fallback: "replace_lines unavailable" });
	});
	it("replace-only is unchanged under either policy", async () => {
		for (const policy of ["rewrite", "minimal"] as const) {
			const text = await prompt(BEFORE.replaceOnly.tools, policy);
			expect(text).toContain("Save every change with replace_lines, then finish.");
			expect(text).not.toContain("write_file");
		}
		expect(sha(beforeExampleChange(await prompt(BEFORE.replaceOnly.tools, "rewrite")))).toBe(BEFORE.replaceOnly.hash);
		expect(await prompt(BEFORE.replaceOnly.tools, "minimal")).toContain(MINIMAL_RULE);
	});
	it("read-only says it cannot change files under either policy", async () => {
		for (const policy of ["rewrite", "minimal"] as const) {
			const text = await prompt(BEFORE.readOnly.tools, policy);
			expect(sha(beforeExampleChange(text))).toBe(BEFORE.readOnly.hash);
			expect(text).toContain("You cannot change files.");
			expect(text).not.toContain("replace_lines");
		}
	});
	it("never lists a tool the profile does not have", async () => {
		for (const { tools } of Object.values(BEFORE)) {
			const text = (await prompt(tools, "minimal")).split("\n\n")[0]!;
			for (const name of ["write_file", "replace_lines"]) if (!tools.includes(name as never)) expect(text).not.toContain(name);
		}
	});
	it("lines tagged for a policy are dropped for the other and the tag never leaks", () => {
		const text = "- [policy: rewrite] A\n- [policy: minimal] [needs: x] B\n- C";
		expect(applyToolMarkers(text, new Set(["x"]))).toBe("- A\n- C");
		expect(applyToolMarkers(text, new Set(["x"]), "minimal")).toBe("- B\n- C");
		expect(applyToolMarkers(text, new Set(), "minimal")).toBe("- C");
	});
});

describe("workflow validation", () => {
	const flow = (editPolicy: unknown) => ({ id: "w", name: "W", task: "", vars: {}, steps: [{ id: "s", name: "S", type: "agent", agent: "fpga", task: "x", editPolicy }] }) as never;
	it("accepts rewrite, minimal and unset; rejects anything else", () => {
		expect(validateWorkflow(flow("rewrite"))).toEqual([]);
		expect(validateWorkflow(flow("minimal"))).toEqual([]);
		expect(validateWorkflow(flow(undefined))).toEqual([]);
		expect(validateWorkflow(flow("adaptive"))).toContain('Step "s" editPolicy must be "rewrite" or "minimal".');
		expect(validateWorkflow(flow(true))).toContain('Step "s" editPolicy must be "rewrite" or "minimal".');
	});
});

const pass: ExecResult = { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
const syntax: ExecResult = { code: 1, stdout: "", stderr: "m.v:2: syntax error\nm.v:2: error: malformed statement", timedOut: false, notFound: false };
const WRITE = (file: string, body: string) => `@tool write_file\npath: ${file}\n---\n${body}\n@end`;
const REPLACE = (file: string, from: number | string, to: number | string, body = "") => `@tool replace_lines\npath: ${file}\nfrom: ${from}\nto: ${to}\n---\n${body}\n@end`;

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
	root = await mkdtemp(path.join(os.tmpdir(), "edit-arms-"));
	workspace = path.join(root, "work");
	await mkdir(workspace, { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

type Event = { type: string; [key: string]: unknown };
/** A valid n-line module: header, n-2 "wire wK;" lines (K is the line number), endmodule. */
const lines = (n: number) => ["module m(input a, input b, output y);", ...Array.from({ length: n - 2 }, (_, i) => `wire w${i + 2};`), "endmodule"].join("\n") + "\n";

async function run(options: { replies: string[]; policy?: EditPolicy; tools?: string[]; files?: Record<string, string>; execs?: ExecResult[]; outputs?: string[]; protect?: string[]; compile?: boolean }) {
	for (const [name, text] of Object.entries(options.files ?? {})) { await mkdir(path.dirname(path.join(workspace, name)), { recursive: true }); await writeFile(path.join(workspace, name), text); }
	const model = fakeModel(options.replies);
	let calls = 0;
	const exec: Exec = async () => (options.execs ?? [pass])[Math.min(calls++, (options.execs ?? [pass]).length - 1)]!;
	const result = await runAgent({
		agentDir: FPGA, workspace, task: "Fix m.v", server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: [] }, runsDir: path.join(root, "runs"),
		overrides: { tools: options.tools ?? ["read_file", "replace_lines", "write_file"] },
		...(options.policy ? { editPolicy: options.policy } : {}), ...(options.outputs ? { factoryOutputs: options.outputs } : {}),
		...(options.protect ? { protect: options.protect } : {}), compileAfterEdit: options.compile,
		exec, fetchFn: model.fetchFn,
	});
	const trace = (await readFile(path.join(result.traceDir, "trace.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as Event);
	const read = (name: string) => readFile(path.join(workspace, name), "utf8");
	return { model, result, trace, read, calls: () => calls, fed: (request: number) => model.requests[request]!.messages.at(-1)!.content, results: trace.filter(e => e.type === "tool_result") };
}

describe("run_start records the policy", () => {
	it("unset: rewrite, same prompt hash as before, no fallback", async () => {
		const r = await run({ replies: ["Done."], outputs: ["m.v"] });
		const start = r.trace.find(e => e.type === "run_start")!;
		expect(start.editPolicy).toBe("rewrite");
		expect(start.requestedEditPolicy).toBe("rewrite");
		expect(start.editPolicyFallback).toBeUndefined();
		expect(start.systemPromptSha256).toBe(sha(String(start.systemPrompt)));
		expect(sha(beforeExampleChange(String(start.systemPrompt)))).toBe(BEFORE.factory.hash);
		expect(start.tools).toEqual(["read_file", "replace_lines", "write_file"]);
	});
	it("minimal: effective minimal with its own hash", async () => {
		const r = await run({ replies: ["Done."], policy: "minimal", outputs: ["m.v"] });
		const start = r.trace.find(e => e.type === "run_start")!;
		expect(start.editPolicy).toBe("minimal");
		expect(start.requestedEditPolicy).toBe("minimal");
		expect(start.systemPromptSha256).toBe(sha(String(start.systemPrompt)));
		expect(start.systemPromptSha256).not.toBe(BEFORE.factory.hash);
		expect(r.model.requests[0]!.messages[0]!.content).toBe(start.systemPrompt);
	});
	it("minimal without replace_lines falls back and says why, without adding a tool", async () => {
		const r = await run({ replies: ["Done."], policy: "minimal", tools: ["read_file", "write_file"], outputs: ["m.v"] });
		const start = r.trace.find(e => e.type === "run_start")!;
		expect(start.editPolicy).toBe("rewrite");
		expect(start.requestedEditPolicy).toBe("minimal");
		expect(start.editPolicyFallback).toBe("replace_lines unavailable");
		expect(start.tools).toEqual(["read_file", "write_file"]);
		expect(start.systemPromptSha256).toBe(sha(String(start.systemPrompt)));
		expect(sha(beforeExampleChange(String(start.systemPrompt)))).toBe(BEFORE.writeOnly.hash);
	});
});

describe("the policy reaches the model from a workflow step on both dispatch routes", () => {
	async function fixture(editPolicy: unknown) {
		await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await mkdir(path.join(root, "project", "checks"), { recursive: true });
		await cp(path.join(FPGA, "agent.json"), path.join(root, "agents", "fpga", "agent.json"));
		await cp(path.join(FPGA, "prompt.md"), path.join(root, "agents", "fpga", "prompt.md"));
		const files = {
			"config.json": JSON.stringify({ servers: { local: { baseUrl: "http://model.example/v1", model: "test-model" } }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: [] } }),
			"project/m.v": "module m; endmodule\n",
			"project/project.json": JSON.stringify({ commands: { acceptance: "node checks/pass.mjs" } }),
			"project/goal.json": JSON.stringify({ requirements: [{ id: "check", text: "Acceptance passes", checks: ["acceptance"] }] }),
			"project/checks/pass.mjs": "console.log('PASS');",
		};
		await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(root, file), text)));
		const bodies: { messages: { role: string; content: string }[] }[] = [];
		const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
			bodies.push(JSON.parse(String(init?.body)));
			return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Done." }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		const exec: Exec = async (cmd, args, options) => /iverilog/i.test(cmd) ? pass : (await import("../src/tools/index.ts")).realExec(cmd, args, options);
		const step = { id: "repair", name: "Repair", type: "agent" as const, agent: "fpga", task: "{task}", tools: ["read_file", "replace_lines", "write_file"], ...(editPolicy ? { editPolicy } : {}), outputs: [{ name: "design", kind: "hdl_source" as const, path: "m.v", required: true }] } as AgentStep;
		const workflow = { id: "t", name: "T", task: "", vars: {}, factory: { version: 1 as const, mode: "yolo" as const, goal: "goal.json" }, steps: [step, { id: "acceptance", name: "Acceptance", type: "command" as const, projectCommand: "acceptance" }] };
		return { bodies, fetchFn, exec, workflow, folder: path.join(root, "project") };
	}
	const system = (bodies: { messages: { role: string; content: string }[] }[]) => bodies[0]!.messages[0]!.content;

	it("gives a conditional repair the failed public check's output", async () => {
		const run = await fixture("rewrite");
		const repair = run.workflow.steps[0] as AgentStep;
		await writeFile(path.join(run.folder, "checks", "pass.mjs"), "console.log('FAIL: output was late'); process.exit(1);");
		const workflow = { ...run.workflow, factory: undefined, steps: [
			{ id: "public-check", name: "Public simulation", type: "command" as const, projectCommand: "acceptance", dependsOn: [] },
			{ ...repair, dependsOn: ["public-check"], condition: "on_fail" as const },
		] };
		await runWorkflow({ root, folder: run.folder, task: "Fix m.v", fetchFn: run.fetchFn, exec: run.exec, workflow });
		expect(run.bodies[0]?.messages.some(message => message.content.includes("FAIL: output was late"))).toBe(true);
	});

	it.each([0, 1, 2, 3])("runs the staged arm with %i failing public checks", async failures => {
		const run = await fixture("rewrite");
		const source = path.resolve("examples/eval/workflows/factory-rtl-repair-e4-escalate.json");
		const workflow = JSON.parse(await readFile(source, "utf8")) as typeof run.workflow;
		workflow.vars = { design: "m.v" };
		workflow.factory.goal = "goal.json";
		await writeFile(path.join(run.folder, "goal.json"), JSON.stringify({ requirements: [{ id: "check", text: "Regression passes", checks: ["regression"] }] }));
		await writeFile(path.join(run.folder, "project.json"), JSON.stringify({ commands: { regression: "node checks/pass.mjs" } }));
		await writeFile(path.join(run.folder, "checks", "pass.mjs"), `
			import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
			mkdirSync(".build", { recursive: true });
			const mark = ".build/check-count";
			const count = existsSync(mark) ? Number(readFileSync(mark, "utf8")) : 0;
			writeFileSync(mark, String(count + 1));
			if (count < ${failures}) { console.log("FAIL: output was late"); process.exit(1); }
			console.log("PASS");
		`);
		const state = await runWorkflow({ root, folder: run.folder, task: "Fix m.v", fetchFn: run.fetchFn, exec: run.exec, workflow });
		expect(run.bodies).toHaveLength(1 + Math.min(failures, 2));
		for (const body of run.bodies.slice(1)) expect(body.messages.some(message => message.content.includes("FAIL: output was late"))).toBe(true);
		expect(state.status).toBe(failures === 3 ? "failed" : "done");
		expect(state.verifiedCandidate?.checkStepIds).toEqual(failures === 3 ? undefined : ["regression"]);
	}, 30_000);

	it("rejects an invalid edit policy on a retry", async () => {
		const run = await fixture("minimal");
		const repair = run.workflow.steps[0] as AgentStep;
		Object.assign(repair, { retry: { editPolicy: "unknown" } });
		expect(validateWorkflow(run.workflow).some(problem => problem.includes("editPolicy"))).toBe(true);
	});

	it("switches the repair prompt after a failed public check", async () => {
		const run = await fixture("minimal");
		const repair = run.workflow.steps[0] as AgentStep;
		repair.retry = { editPolicy: "rewrite" };
		Object.assign(run.workflow.steps[1]!, { onFail: { goTo: "repair", maxRounds: 2 } });
		await writeFile(path.join(run.folder, "checks", "pass.mjs"), `
			import { existsSync, mkdirSync, writeFileSync } from "node:fs";
			mkdirSync(".build", { recursive: true });
			const marker = ".build/checked";
			if (!existsSync(marker)) {
				writeFileSync(marker, "first check ran");
				console.log("FAIL: the public check rejected the repair");
				process.exit(1);
			}
			console.log("PASS");
		`);
		const state = await runWorkflow({ root, folder: run.folder, task: "Fix m.v", fetchFn: run.fetchFn, exec: run.exec, workflow: run.workflow });
		expect(system(run.bodies)).toContain("Change only the lines that are wrong, with replace_lines");
		expect(run.bodies[1]?.messages[0]?.content).toContain("rewrite the whole file with write_file");
		expect(state.factory?.checks.map(check => check.passed)).toEqual([false, true]);
		expect(state.status).toBe("done");
	});

	it("CLI: minimal step, then rewrite and unset steps keep the old prompt", async () => {
		const minimal = await fixture("minimal");
		await runWorkflow({ root, folder: minimal.folder, task: "Fix m.v", fetchFn: minimal.fetchFn, exec: minimal.exec, workflow: minimal.workflow });
		expect(system(minimal.bodies)).toContain("Change only the lines that are wrong, with replace_lines");
		expect(system(minimal.bodies)).not.toContain("rewrite the whole file with write_file");
		const seen: string[] = [];
		for (const value of ["rewrite", undefined]) {
			const control = await fixture(value);
			await runWorkflow({ root, folder: control.folder, task: "Fix m.v", fetchFn: control.fetchFn, exec: control.exec, workflow: control.workflow });
			seen.push(system(control.bodies));
			expect(system(control.bodies)).toContain("rewrite the whole file with write_file");
			expect(system(control.bodies)).not.toContain("Change only the lines that are wrong");
		}
		expect(seen[0]).toBe(seen[1]);
	}, 30_000);

	it("app engine: minimal step reaches the model", async () => {
		const app = await fixture("minimal");
		const engine = createEngine({ root, agentsDirs: [path.join(root, "agents")], defaultFolder: app.folder, exec: app.exec, fetchFn: app.fetchFn });
		const flow = await engine.createWorkflowRun({ workflow: app.workflow, folder: app.folder, server: "local", task: "Fix m.v" });
		await new Promise<void>((resolve) => { const off = flow.subscribe((event) => { if (event.type === "state" && event.state.status !== "running") { off(); resolve(); } }); flow.start(); });
		expect(system(app.bodies)).toContain("Change only the lines that are wrong, with replace_lines");
	}, 30_000);
});

describe("scripted replace_lines edits", () => {
	it("the fpga profile has no whole-file threshold, so replace_lines is not refused at 149, 150 or 151 lines", async () => {
		const agentFile = JSON.parse(await readFile(path.join(FPGA, "agent.json"), "utf8")) as { smallFileLines?: number };
		expect(agentFile.smallFileLines).toBeUndefined();
	});

	it.each([149, 150, 151])("saves the intended bytes on a %i-line file under both policies", async (count) => {
		for (const policy of [undefined, "minimal"] as const) {
			const original = lines(count);
			const expected = original.split("\n").map(l => l === "wire w7;" ? "assign y = a & b;" : l).join("\n");
			const r = await run({ replies: [REPLACE("m.v", 7, 7, "assign y = a & b;"), "Done."], ...(policy ? { policy } : {}), files: { "m.v": original }, outputs: ["m.v"] });
			expect(String(r.results[0]!.text), `${policy}/${count}`).toContain("Replaced lines 7-7");
			expect(await r.read("m.v"), `${policy}/${count}`).toBe(expected);
			expect(r.results[0]!.ok).toBe(true);
			expect(String(r.results[0]!.text)).toContain(`File now has ${count} lines.`);
			expect((r.results[0]!.edit as { linesChanged: number }).linesChanged).toBe(1);
		}
	});

	it("line numbers move after an earlier edit; a shifted range is refused until the model reads, then applies", async () => {
		const r = await run({
			replies: [REPLACE("m.v", 5, 5, "wire a1;\nwire a2;\nwire a3;"), REPLACE("m.v", 12, 12, "wire fixed;"), "Done."],
			policy: "minimal", files: { "m.v": lines(20) }, outputs: ["m.v"],
		});
		expect(r.results[1]!.ok).toBe(false);
		expect(String(r.results[1]!.text)).toContain("m.v now has 22 lines");
		expect(await r.read("m.v")).not.toContain("wire fixed;");
	});

	it("line numbers move after an earlier edit; the model sees the new numbering", async () => {
		const r = await run({
			replies: [REPLACE("m.v", 5, 5, "wire a1;\nwire a2;\nwire a3;"), "@tool read_file\npath: m.v\nfrom: 10\nto: 14\n@end", REPLACE("m.v", 12, 12, "wire fixed;"), "Done."],
			policy: "minimal", files: { "m.v": lines(20) }, outputs: ["m.v"],
		});
		const out = (await r.read("m.v")).split("\n");
		expect(out[4]).toBe("wire a1;");
		expect(out[11]).toBe("wire fixed;");
		// Original line 10 sits at 12 after the 2-line shift and is the one replaced.
		expect(out).not.toContain("wire w10;");
		expect(out).toContain("wire w12;");
		expect(String(r.results[0]!.text)).toContain("File now has 22 lines.");
		expect(String(r.results[0]!.text)).toMatch(/5\| wire a1;/);
		expect(r.results[0]!.edit).toMatchObject({ method: "replace_lines", linesBefore: 20, linesAfter: 22, linesRemoved: 1, linesAdded: 3, range: { from: 5, to: 5 } });
	});

	it("rejects stale, inverted and malformed ranges, keeps the file, and tells the model", async () => {
		const original = lines(20);
		const r = await run({
			replies: [REPLACE("m.v", 21, 21, "x"), REPLACE("m.v", 18, 25, "x"), REPLACE("m.v", 9, 3, "x"), REPLACE("m.v", 0, 1, "x"), REPLACE("m.v", "two", 3, "x"), "Done."],
			policy: "minimal", files: { "m.v": original }, outputs: ["m.v"],
		});
		expect(await r.read("m.v")).toBe(original);
		const texts = r.results.map(e => String(e.text));
		expect(r.results.every(e => e.ok === false)).toBe(true);
		expect(texts[0]).toContain("from 21 is past the end");
		expect(texts[1]).toContain("to 25 is past the end");
		expect(texts[2]).toContain("from 9 is after to 3");
		expect(texts[3]).toContain("from must be 1 or more");
		expect(texts[4]).toContain("\"from\" must be a number");
		expect(r.fed(1)).toContain("past the end");
		expect(r.results.every(e => e.edit === undefined)).toBe(true);
	});

	it("refuses protected paths and undeclared factory outputs without touching them", async () => {
		const given = "module tb; endmodule\n";
		const r = await run({ replies: [REPLACE("tb/tb.v", 1, 1, "x"), REPLACE("other.v", 1, 1, "x"), "Done."], policy: "minimal", files: { "tb/tb.v": given, "other.v": "module o; endmodule\n", "m.v": "module m; endmodule\n" }, outputs: ["m.v"], protect: ["tb/tb.v"] });
		expect(await r.read("tb/tb.v")).toBe(given);
		expect(await r.read("other.v")).toBe("module o; endmodule\n");
		expect(String(r.fed(1))).toMatch(/given and must not be changed|undeclared output/);
	});

	it("a replace_lines edit that breaks compilation is reported on the next request, then a correct edit passes", async () => {
		const r = await run({
			replies: [REPLACE("m.v", 2, 2, "assign y = (;"), REPLACE("m.v", 2, 2, "assign y = a;"), "Done."],
			policy: "minimal", files: { "m.v": "module m(input a, output y);\nassign y = 1'b0;\nendmodule\n" }, outputs: ["m.v"], execs: [syntax, pass],
		});
		expect(r.fed(1)).toContain("Compile: FAIL");
		expect(r.fed(1)).toContain("m.v:2: syntax error");
		expect(r.fed(2)).toContain("Compile: PASS");
		expect(r.fed(2)).not.toContain("Compile: FAIL");
		expect(await r.read("m.v")).toBe("module m(input a, output y);\nassign y = a;\nendmodule\n");
		expect(r.calls()).toBe(2);
	});

	it("write_file still creates a new file under minimal", async () => {
		const r = await run({ replies: [WRITE("n.v", "module n; endmodule"), "Done."], policy: "minimal", outputs: ["n.v"] });
		expect(await r.read("n.v")).toBe("module n; endmodule\n");
		expect(r.results[0]!.ok).toBe(true);
		expect(r.results[0]!.edit).toMatchObject({ method: "write_file", path: "n.v", created: true, linesBefore: 0, linesAfter: 1, linesAdded: 1, linesRemoved: 0, linesChanged: 1 });
	});
});

describe("structured edit fields in the trace", () => {
	it("write_file over an existing file counts changed lines; the text returned to the model is unchanged", async () => {
		const original = lines(10);
		const next = original.replace("wire w3;\n", "wire three;\n").replace("wire w9;\n", "wire nine;\nwire extra;\n");
		const r = await run({ replies: [WRITE("m.v", next.trimEnd()), "Done."], files: { "m.v": original }, outputs: ["m.v"] });
		const edit = r.results[0]!.edit as Record<string, unknown>;
		expect(edit).toEqual({ path: "m.v", method: "write_file", created: false, linesBefore: 10, linesAfter: 11, linesRemoved: 2, linesAdded: 3, linesChanged: 3 });
		expect(String(r.results[0]!.text)).toMatch(/^Wrote m\.v, 11 lines\.\n/);
		expect(r.fed(1)).toContain("Wrote m.v, 11 lines.");
	});
	it("summarizeEdit handles a new file, a deletion and an unchanged rewrite", () => {
		expect(summarizeEdit("a.v", "write_file", undefined, "a\nb\n")).toMatchObject({ created: true, linesAdded: 2, linesRemoved: 0 });
		expect(summarizeEdit("a.v", "replace_lines", "a\nb\nc\n", "a\nc\n", { from: 2, to: 2 })).toMatchObject({ linesRemoved: 1, linesAdded: 0, linesChanged: 1, range: { from: 2, to: 2 } });
		expect(summarizeEdit("a.v", "write_file", "a\nb\n", "a\nb\n")).toMatchObject({ linesChanged: 0 });
	});
	it("a failed edit carries no edit field", async () => {
		const r = await run({ replies: [REPLACE("m.v", 99, 99, "x"), "Done."], files: { "m.v": lines(3) }, outputs: ["m.v"] });
		expect(r.results[0]!.ok).toBe(false);
		expect(r.results[0]!.edit).toBeUndefined();
	});
});
