// REL3-A6 D3 configuration E: one recovery cue for stuck edit_text and port-mismatch run_sim loops, then a truthful stop.
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent, type RunOptions } from "../src/agent.ts";
import type { Exec } from "../src/types.ts";

const RTL = "module cnt(input clk, output reg q);\nalways @(posedge clk) q <= q;\nendmodule\n";
const TB = "module tb;\nreg clk;\nwire q;\ncnt dut(.clk(clk), .count(q));\nendmodule\n";
const PORT_ERR = "tb/tb.sv:4: error: port ``count'' is not a port of dut.";

let root: string;
let agentDir: string;
let workspace: string;
let runsDir: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "d3-retry-"));
	agentDir = path.join(root, "agent");
	workspace = path.join(root, "ws");
	runsDir = path.join(root, "runs");
	await mkdir(agentDir, { recursive: true });
	await mkdir(path.join(workspace, "rtl"), { recursive: true });
	await mkdir(path.join(workspace, "tb"), { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "e", tools: ["read_file", "write_file", "replace_lines", "edit_text", "run_sim"], compileAfterEdit: false }));
	await writeFile(path.join(agentDir, "prompt.md"), "Repair the design.");
	await writeFile(path.join(workspace, "rtl/cnt.sv"), RTL);
	await writeFile(path.join(workspace, "tb/tb.sv"), TB);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function scripted(replies: string[]) {
	const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
	const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

/** iverilog fails on the named port until the RTL declares `count`; counts compiles. */
function portExec(state: { compiles: number; timeout?: boolean }): Exec {
	return async (command, _args, { cwd }) => {
		if (/iverilog/.test(command)) {
			state.compiles++;
			if (state.timeout) return { code: null, stdout: "", stderr: "", timedOut: true, notFound: false };
			const rtl = await readFile(path.join(cwd, "rtl/cnt.sv"), "utf8");
			if (!/\bcount\b/.test(rtl)) return { code: 1, stdout: "", stderr: `${PORT_ERR}\n1 error(s) during elaboration.`, timedOut: false, notFound: false };
		}
		return { code: 0, stdout: "PASS all\n", stderr: "", timedOut: false, notFound: false };
	};
}

const notFound = (n: number) => `@tool edit_text\npath: rtl/cnt.sv\n---\nalways @(posedge clk) q <= q + ${n};\n=======\nalways @(posedge clk) q <= ~q;\n@end`;
const noSeparator = (n: number) => `@tool edit_text\npath: rtl/cnt.sv\n---\nalways @(posedge clk) q <= q;\nalways @(posedge clk) q <= ~q; // ${n}\n@end`;
const runSim = "@tool run_sim\nfiles: rtl/cnt.sv tb/tb.sv\n@end";
const read = (n: number) => `@tool read_file\npath: rtl/cnt.sv\nfrom: 1\nto: ${n}\n@end`;

const LOCALES = [
	{ lang: "en", task: "Fix the counter in rtl/cnt.sv.", cue: "Recovery: edit_text on rtl/cnt.sv failed 2 times", stop: "Stopped: edit_text on rtl/cnt.sv failed 3 times", sep: "the ======= separator line was missing", port: "Inspect both the connection and module declaration and diagnose", notRun: "run_sim was not run: rtl/cnt.sv tb/tb.sv is byte-identical", stopSim: "Stopped: run_sim was not run" },
	{ lang: "ja", task: "rtl/cnt.sv のカウンタを修正してください。", cue: "回復手順: rtl/cnt.sv への edit_text が成功した編集なしで 2 回", stop: "停止: rtl/cnt.sv への edit_text が成功した編集なしで 3 回", sep: "======= 区切り行がありません", port: "接続側とモジュール宣言の両方を確認し", notRun: "run_sim は実行していません: rtl/cnt.sv tb/tb.sv の内容は", stopSim: "停止: run_sim は実行していません" },
] as const;

function opts(task: string, fetchFn: typeof fetch, exec: Exec, extra: Partial<RunOptions> = {}): RunOptions {
	return { agentDir, workspace, task, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir, exec, fetchFn, editIntegrity: true, protect: ["tb/"], ...extra };
}
const results = (requests: Array<{ messages: Array<{ role: string; content: string }> }>) => requests.slice(1).map((r) => String(r.messages.at(-1)!.content));

describe.each(LOCALES)("D3 E retry feedback ($lang)", (L) => {
	it("cues once at the 2nd identical old-text miss, then stops truthfully at the 3rd", async () => {
		const model = scripted([notFound(1), notFound(2), notFound(3), "Done."]);
		const result = await runAgent(opts(L.task, model.fetchFn, portExec({ compiles: 0 })));
		const seen = results(model.requests);
		expect(seen[0]).not.toContain(L.cue);
		expect(seen[1]).toContain(L.cue);
		expect(seen[1]).toContain("read_file path: rtl/cnt.sv from: 1 to: 3");
		expect(seen[1]).toContain("replace_lines path: rtl/cnt.sv");
		expect(model.requests).toHaveLength(3);
		expect(result.reason).toBe("loop");
		expect(result.blocked).toBe(0);
		expect(await readFile(path.join(workspace, "rtl/cnt.sv"), "utf8")).toBe(RTL);
		const trace = await readFile(path.join(result.traceDir, "trace.jsonl"), "utf8");
		expect(trace).toContain(L.stop);
		expect(trace.split(L.cue).length - 1).toBeGreaterThanOrEqual(1);
	});

	it("names a missing ======= separator and resets after a successful edit", async () => {
		const model = scripted([noSeparator(1), noSeparator(2), `@tool write_file\npath: rtl/cnt.sv\n---\n${RTL.replace("q <= q", "q <= ~q")}@end`, noSeparator(3), noSeparator(4), "Done."]);
		const result = await runAgent(opts(L.task, model.fetchFn, portExec({ compiles: 0 })));
		const seen = results(model.requests);
		expect(seen[1]).toContain(L.sep);
		expect(seen[3]).not.toContain(L.cue);
		expect(seen[4]).toContain(L.cue);
		expect(result.reason).not.toBe("loop");
	});

	it("cues on a repeated port mismatch with identical input, refuses one unchanged rerun, then stops", async () => {
		const state = { compiles: 0 };
		const model = scripted([runSim, read(2), runSim, read(3), runSim, read(4), runSim, "Done."]);
		const result = await runAgent(opts(L.task, model.fetchFn, portExec(state)));
		const seen = results(model.requests);
		expect(seen[0]).toContain(PORT_ERR);
		expect(seen[0]).not.toContain(L.port);
		expect(seen[2]).toContain(L.port);
		expect(seen[2]).toContain(PORT_ERR);
		expect(seen[4]).toContain(L.notRun);
		expect(state.compiles).toBe(2);
		expect(model.requests).toHaveLength(7);
		expect(result.reason).toBe("loop");
		const trace = await readFile(path.join(result.traceDir, "trace.jsonl"), "utf8");
		expect(trace).toContain(L.stopSim);
		expect(trace).not.toMatch(/"simOutcome":\{"status":"passed"/);
		const events = trace.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
		expect(events.filter((e) => e.type === "tool_call" && e.tool === "run_sim")).toHaveLength(4); // blocked tool requests emit a call but no result
		expect(events.filter((e) => e.type === "guard" && e.tool === "run_sim" && e.blocked === true)).toHaveLength(2);
		expect(events.filter((e) => e.type === "guard" && e.tool === "run_sim" && e.blocked !== true)).toHaveLength(1);
		expect(JSON.stringify(model.requests)).not.toMatch(/edit the testbench|テストベンチを(?:変更|編集)して/);
	});

	it("never skips a fresh run after the RTL changes", async () => {
		const state = { compiles: 0 };
		const fixed = RTL.replace("output reg q", "output reg count").replace(/q <= q/, "count <= count");
		const model = scripted([runSim, read(2), runSim, `@tool write_file\npath: rtl/cnt.sv\n---\n${fixed}@end`, runSim, "Done."]);
		const result = await runAgent(opts(L.task, model.fetchFn, portExec(state)));
		const seen = results(model.requests);
		expect(seen[2]).toContain(L.port);
		expect(seen[4]).not.toContain(L.notRun);
		expect(seen[4]).not.toContain(PORT_ERR);
		expect(state.compiles).toBe(3);
		expect(result.reason).toBe("done");
	});

	it("does not count a compile timeout", async () => {
		const state = { compiles: 0, timeout: true };
		const model = scripted([runSim, read(2), runSim, read(3), runSim, "Done."]);
		await runAgent(opts(L.task, model.fetchFn, portExec(state)));
		expect(JSON.stringify(model.requests)).not.toContain(L.notRun);
		expect(state.compiles).toBe(3);
	});

	it("does not suppress runs when input order differs", async () => {
		const state = { compiles: 0 };
		const reversed = "@tool run_sim\nfiles: tb/tb.sv rtl/cnt.sv\n@end";
		const model = scripted([runSim, read(2), runSim, read(3), reversed, "Done."]);
		await runAgent(opts(L.task, model.fetchFn, portExec(state)));
		expect(state.compiles).toBe(3);
		expect(JSON.stringify(model.requests)).not.toContain(L.notRun);
	});

	it("abstains from suppression when sources use includes or macros", async () => {
		await writeFile(path.join(workspace, "rtl/cnt.sv"), `\`include \"deps.svh\"\n${RTL}`);
		await writeFile(path.join(workspace, "deps.svh"), "`define Q 1\n");
		const state = { compiles: 0 };
		const model = scripted([runSim, read(2), runSim, read(3), runSim, "Done."]);
		await runAgent(opts(L.task, model.fetchFn, portExec(state)));
		expect(state.compiles).toBe(3);
		expect(JSON.stringify(model.requests)).not.toContain(L.notRun);
	});

	it("leaves the default agent unchanged", async () => {
		const edits = scripted([notFound(1), notFound(2), notFound(3), "Done."]);
		const plain = await runAgent(opts(L.task, edits.fetchFn, portExec({ compiles: 0 }), { editIntegrity: undefined }));
		expect(JSON.stringify(edits.requests)).not.toContain(L.cue);
		expect(plain.reason).toBe("done");
		const state = { compiles: 0 };
		const sims = scripted([runSim, read(2), runSim, read(3), runSim, "Done."]);
		await runAgent(opts(L.task, sims.fetchFn, portExec(state), { editIntegrity: undefined }));
		expect(state.compiles).toBe(3);
		expect(JSON.stringify(sims.requests)).not.toContain(L.port);
	});

	it("stays off without run_sim even when editIntegrity is on", async () => {
		const model = scripted([notFound(1), notFound(2), notFound(3), "Done."]);
		const result = await runAgent(opts(L.task, model.fetchFn, portExec({ compiles: 0 }), { overrides: { tools: ["read_file", "write_file", "replace_lines", "edit_text"] } }));
		expect(JSON.stringify(model.requests)).not.toContain(L.cue);
		expect(result.reason).toBe("done");
	});
});
