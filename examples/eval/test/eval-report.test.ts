import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	loadSuiteRuns,
	parseTraceSummary,
	classifyFailureType,
	classifyFailureCategory,
	extractFirstError,
	extractMismatchDetails,
	codeWindow,
	highlightSignalAssignments,
	summarizeReport,
	pairVerdicts,
	renderHtmlReport,
	renderTasksCsv,
	escapeHtml,
} from "../src/report/index.ts";
import type { TaskRecord } from "../src/report/types.ts";

const temps: string[] = [];
function makeTemp(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-report-test-"));
	temps.push(dir);
	return dir;
}

afterEach(() => {
	while (temps.length) {
		fs.rmSync(temps.pop()!, { recursive: true, force: true });
	}
});

describe("suite result loaders", () => {
	it("loads VerilogEval, RTLLM, project, and CVDP fixture runs", async () => {
		const root = makeTemp();

		// 1. VerilogEval harness fixture
		const veDir = path.join(root, "verilog-eval", "2026-11-20T10-00-00-000Z-100");
		const veTask = path.join(veDir, "Prob004_vector2");
		fs.mkdirSync(path.join(veTask, "judge"), { recursive: true });
		fs.mkdirSync(path.join(veTask, "traces", "20261120-100000-fpga"), { recursive: true });
		fs.writeFileSync(path.join(veTask, "result.json"), JSON.stringify({
			when: "2026-11-20T10:00:05.000Z",
			suite: "verilog-eval",
			level: "dev",
			task: "Prob004_vector2",
			server: "mac-qwen",
			model: "qwen-27b",
			setup: "agent",
			pass: false,
			verdict: "COMPILE_ERROR",
			toolCalls: 3,
			seconds: 12.5,
			attempt: 1,
		}));
		fs.writeFileSync(path.join(veTask, "judge", "judge.log"), "TopModule.sv:2: syntax error\n");
		fs.writeFileSync(path.join(veTask, "judge", "TopModule.sv"), "module TopModule(input a, output b);\n  assign b = ;\nendmodule\n");
		fs.writeFileSync(path.join(veTask, "traces", "20261120-100000-fpga", "summary.json"), JSON.stringify({
			modelCalls: 2,
			toolCalls: 3,
			lastPromptTokens: 1200,
			outputTokens: 300,
			ms: 10000,
		}));
		fs.writeFileSync(path.join(veTask, "traces", "20261120-100000-fpga", "trace.jsonl"), [
			JSON.stringify({ n: 1, t: "2026-11-20T10:00:00Z", type: "run_start", model: "qwen-27b" }),
			JSON.stringify({ n: 2, t: "2026-11-20T10:00:02Z", type: "tool_call", tool: "write_file", args: { path: "rtl/TopModule.sv" } }),
			JSON.stringify({ n: 3, t: "2026-11-20T10:00:03Z", type: "tool_result", tool: "write_file", ok: true, text: "Wrote" }),
			JSON.stringify({ n: 4, t: "2026-11-20T10:00:04Z", type: "tool_call", tool: "compile", args: { files: "rtl/TopModule.sv" } }),
			JSON.stringify({ n: 5, t: "2026-11-20T10:00:05Z", type: "tool_result", tool: "compile", ok: false, text: "TopModule.sv:2: syntax error" }),
			JSON.stringify({ n: 6, t: "2026-11-20T10:00:06Z", type: "run_end", reason: "done" }),
		].join("\n") + "\n");

		// 2. RTLLM fixture
		const rtRunId = "2026-11-20T11-00-00-000Z-200";
		const rtDir = path.join(root, "bench", "rtllm", rtRunId, "adder_8bit");
		fs.mkdirSync(path.join(rtDir, "judge"), { recursive: true });
		fs.writeFileSync(path.join(rtDir, "adder_8bit.v"), "module adder_8bit; endmodule\n");
		fs.writeFileSync(path.join(rtDir, "judge", "judge.log"), "Error: mismatch at test 1\n");
		fs.writeFileSync(path.join(root, "results.tsv"), [
			"when\trun\tsuite\ttask\tserver\tmodel\tmode\tverdict\tpass\tseconds\tmodel_calls\ttokens",
			`2026-11-20T11:00:10Z\t${rtRunId}\trtllm\tadder_8bit\tmac-qwen\tqwen-27b\traw\tMISMATCH\tfalse\t4.2\t1\t250`,
		].join("\n") + "\n");

		// 3. Project tasks fixture
		const projDir = path.join(root, "project-tasks", "2026-11-20T12-00-00-000Z-300");
		const projTask = path.join(projDir, "clip-direction");
		fs.mkdirSync(path.join(projTask, "work"), { recursive: true });
		fs.writeFileSync(path.join(projTask, "work", "clip.v"), "module clip; endmodule\n");
		fs.writeFileSync(path.join(projTask, "result.json"), JSON.stringify({
			suite: "project",
			level: "pyrpl",
			task: "clip-direction",
			server: "office",
			model: "gemma-4",
			mode: "cheap",
			attempt: 1,
			verdict: "PASS",
			modelCalls: 1,
			seconds: 3.1,
			tokens: 180,
			toolCalls: 0,
			pass: true,
		}));

		// 4. CVDP fixture
		const cvdpDir = path.join(root, "bench", "cvdp", "work_mac-gptoss-raw");
		fs.mkdirSync(cvdpDir, { recursive: true });
		fs.writeFileSync(path.join(cvdpDir, "report.json"), JSON.stringify({
			metadata: {
				timestamp: "2026-11-20T13:00:00Z",
				model_agent: "gpt-oss-120b",
			},
			test_details: {
				passing_tests: [{ test_id: "cvdp_fifo_001.test1" }],
				failing_tests: [{ test_id: "cvdp_uart_002.test1", error: "AssertionError: got 0 expected 1" }],
			},
		}));

		const records = await loadSuiteRuns({ root });
		expect(records.some((r) => r.suite === "verilog-eval" && r.task === "Prob004_vector2" && r.mode === "harness")).toBe(true);
		expect(records.some((r) => r.suite === "rtllm" && r.task === "adder_8bit" && r.mode === "raw")).toBe(true);
		expect(records.some((r) => r.suite === "project" && r.task === "clip-direction" && r.mode === "cheap")).toBe(true);
		expect(records.filter((r) => r.suite === "cvdp" && r.server === "mac-gptoss" && r.mode === "raw")).toHaveLength(2);
	});
});

describe("failure type classification", () => {
	it("classifies compile, mismatch, timeout, no-answer, limit, and other", () => {
		expect(classifyFailureType({ verdict: "COMPILE_ERROR" })).toBe("compile");
		expect(classifyFailureType({ verdict: "MISMATCH" })).toBe("mismatch");
		expect(classifyFailureType({ verdict: "FAIL", log: "COMPILE_ERROR\nx.v:1: syntax error" })).toBe("compile");
		expect(classifyFailureType({ verdict: "FAIL", log: "FAIL check_1" })).toBe("mismatch");
		expect(classifyFailureType({ verdict: "TIME" })).toBe("timeout");
		expect(classifyFailureType({ verdict: "MISMATCH", endedByTime: true })).toBe("timeout");
		expect(classifyFailureType({ verdict: "NO_FILE" })).toBe("no-answer");
		expect(classifyFailureType({ verdict: "COMPILE_ERROR", answerCode: "" })).toBe("no-answer");
		expect(classifyFailureType({ verdict: "JUDGE_ERROR", traceReason: "limit" })).toBe("limit");
		expect(classifyFailureType({ verdict: "JUDGE_ERROR" })).toBe("other");
	});
});

describe("failure category rules", () => {
	it("detects every required failure category rule", () => {
		expect(classifyFailureCategory("Width mismatch: 4 bits vs 8 bits", "assign y = x << 8;", "compile")).toBe("width truncation");
		expect(classifyFailureCategory("Warning-CASEINCOMPLETE: Case values not covered", "case (sel)\n  2'b00: y = 1;\nendcase", "mismatch")).toBe("missing default in a case");
		expect(classifyFailureCategory("Warning-LATCH: Latch inferred for signal 'q'", "always @* if (en) q = d;", "compile")).toBe("latch inferred");
		expect(classifyFailureCategory("Warning-BLKSEQ: Blocking assignment in sequential always block", "always @(posedge clk) q = d;", "compile")).toBe("blocking vs non-blocking in a clocked block");
		expect(classifyFailureCategory("FAIL reset active low mismatch", "always @(posedge clk or negedge rst_n)", "mismatch")).toBe("reset polarity");
		expect(classifyFailureCategory("port 'out_z' is not a port of TopModule", "module TopModule(output q); endmodule", "compile")).toBe("wrong port name");
		expect(classifyFailureCategory("Unable to bind wire/reg/memory `foo'", "assign y = foo;", "compile")).toBe("undeclared signal");
		expect(classifyFailureCategory("TopModule.sv:4: syntax error", "assign y = ;", "compile")).toBe("syntax");
		expect(classifyFailureCategory("Mismatches: 5 in 100 samples, counter off by one", "if (cnt == 9) cnt <= 0;", "mismatch")).toBe("off-by-one in a counter compare");
		expect(classifyFailureCategory("Timed out after 120 s", "", "timeout")).toBe("timeout");
		expect(classifyFailureCategory("Unknown internal judge failure", "module m; endmodule", "other")).toBe("other");
	});
});

describe("first error line extraction", () => {
	it("extracts Icarus and Verilator errors with file:line: message", () => {
		const icarus = "rtl/TopModule.sv:12: syntax error\nrtl/TopModule.sv:12: error: invalid module item.\n";
		expect(extractFirstError(icarus)).toEqual({
			file: "rtl/TopModule.sv",
			line: 12,
			message: "syntax error",
			formatted: "rtl/TopModule.sv:12: syntax error",
			hint: undefined,
		});

		const verilator = "%Error-WIDTH: rtl/alu.sv:27:10: Operator ADD expects 8 bits\n";
		expect(extractFirstError(verilator)).toEqual({
			file: "rtl/alu.sv",
			line: 27,
			message: "WIDTH: Operator ADD expects 8 bits",
			formatted: "rtl/alu.sv:27: WIDTH: Operator ADD expects 8 bits",
			hint: undefined,
		});
	});
});

describe("code window and signal assignment highlight", () => {
	it("returns a 10-line numbered window around the error line with highlight", () => {
		const code = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
		const win = codeWindow(code, 10);
		expect(win.lines).toHaveLength(10);
		expect(win.lines[0]!.lineNumber).toBe(5);
		expect(win.lines[9]!.lineNumber).toBe(14);
		expect(win.lines.find((l) => l.lineNumber === 10)?.highlight).toBe(true);
	});

	it("highlights signal assignment lines matching (assign NAME | NAME <?=)", () => {
		const code = [
			"module TopModule(input a, output reg q, output wire y);",
			"  assign y = a;",
			"  always @(posedge clk) begin",
			"    q <= a;",
			"  end",
			"endmodule",
		].join("\n");
		expect(highlightSignalAssignments(code, "q")).toEqual([4]);
		expect(highlightSignalAssignments(code, "y")).toEqual([2]);
	});
});

describe("trace analysis (fixed by the loop)", () => {
	it("detects fixed by the loop when a failing check is followed by a passing check", () => {
		const dir = makeTemp();
		fs.writeFileSync(path.join(dir, "trace.jsonl"), [
			JSON.stringify({ n: 1, t: "2026-11-20T10:00:00Z", type: "run_start", model: "m" }),
			JSON.stringify({ n: 2, t: "2026-11-20T10:00:01Z", type: "tool_call", tool: "compile", args: { files: "rtl/a.sv" } }),
			JSON.stringify({ n: 3, t: "2026-11-20T10:00:02Z", type: "tool_result", tool: "compile", ok: false, text: "error" }),
			JSON.stringify({ n: 4, t: "2026-11-20T10:00:03Z", type: "tool_call", tool: "write_file", args: { path: "rtl/a.sv" } }),
			JSON.stringify({ n: 5, t: "2026-11-20T10:00:04Z", type: "tool_result", tool: "write_file", ok: true, text: "ok" }),
			JSON.stringify({ n: 6, t: "2026-11-20T10:00:05Z", type: "tool_call", tool: "compile", args: { files: "rtl/a.sv" } }),
			JSON.stringify({ n: 7, t: "2026-11-20T10:00:06Z", type: "tool_result", tool: "compile", ok: true, text: "Compiled, 0 errors." }),
			JSON.stringify({ n: 8, t: "2026-11-20T10:00:07Z", type: "run_end", reason: "done" }),
		].join("\n") + "\n");

		const trace = parseTraceSummary(dir);
		expect(trace.fixedByLoop).toBe(true);
		expect(trace.repairRounds).toBe(1);
		expect(trace.steps.length).toBeGreaterThanOrEqual(3);
	});
});

describe("HTML report, --no-heldout-details, escaping, and CSV", () => {
	const sampleRecords: TaskRecord[] = [
		{
			suite: "verilog-eval",
			task: "Prob004_vector2",
			level: "dev",
			server: "mac-qwen",
			model: "qwen-27b",
			mode: "harness",
			attempt: 1,
			pass: false,
			verdict: "COMPILE_ERROR",
			failureType: "compile",
			failureCategory: "syntax",
			firstError: "rtl/TopModule.sv:2: syntax error",
			errorFile: "rtl/TopModule.sv",
			errorLine: 2,
			errorHint: undefined,
			mismatchDetail: undefined,
			mismatchSignal: undefined,
			answerCode: "module TopModule;\n// <script>alert(1)</script>\nendmodule\n",
			judgeLog: "rtl/TopModule.sv:2: syntax error\n",
			seconds: 10,
			modelCalls: 2,
			toolCalls: 3,
			tokensIn: 500,
			tokensOut: 100,
			tokensPerSec: 10,
			repairRounds: 1,
			fixedByLoop: false,
			firstTryPass: false,
			tracePath: "runs/verilog-eval/r1/Prob004_vector2/traces",
			traceSteps: [{ tool: "compile", target: "rtl/TopModule.sv", ok: false, summary: "syntax error" }],
			when: "2026-11-20T10:00:00Z",
		},
		{
			suite: "verilog-eval",
			task: "Prob001_zero",
			level: "held-out",
			server: "mac-qwen",
			model: "qwen-27b",
			mode: "harness",
			attempt: 1,
			pass: false,
			verdict: "MISMATCH",
			failureType: "mismatch",
			failureCategory: "other",
			firstError: "Mismatches: 3 in 10 samples",
			errorFile: undefined,
			errorLine: undefined,
			errorHint: undefined,
			mismatchDetail: "Mismatches: 3 in 10 samples",
			mismatchSignal: "zero",
			answerCode: "module TopModule(output zero); assign zero = 1'b1; endmodule\n",
			judgeLog: "Mismatches: 3 in 10 samples\n",
			seconds: 8,
			modelCalls: 1,
			toolCalls: 1,
			tokensIn: 400,
			tokensOut: 80,
			tokensPerSec: 10,
			repairRounds: 0,
			fixedByLoop: false,
			firstTryPass: false,
			tracePath: "runs/verilog-eval/r1/Prob001_zero/traces",
			traceSteps: [],
			when: "2026-11-20T10:01:00Z",
		},
	];

	it("escapes <script> in model answers and omits held-out failure cards with --no-heldout-details", () => {
		const data = summarizeReport(sampleRecords);
		const html = renderHtmlReport(data, { noHeldoutDetails: true });
		expect(html).not.toContain("<script>alert(1)</script>");
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).toContain('id="fail-verilog-eval-Prob004_vector2-1"');
		expect(html).not.toContain('id="fail-verilog-eval-Prob001_zero-1"');
		expect(html).not.toContain("assign zero = 1&#39;b1");
	});

	it("produces tasks.csv with the exact required columns", () => {
		const csv = renderTasksCsv(sampleRecords);
		const lines = csv.trim().split(/\r?\n/);
		expect(lines[0]).toBe(
			"suite,task,level,server,model,mode,attempt,pass,failure_type,first_error,seconds,model_calls,tool_calls,tokens_in,tokens_out,repair_rounds,ttft_s,gen_tok_s,first_try_pass,runaway",
		);
		expect(lines).toHaveLength(3);
	});

	it("extracts mismatch details for VerilogEval, RTLLM, and project tasks", () => {
		expect(extractMismatchDetails("verilog-eval", "Hint: Output 'q' has 4 mismatches.\nMismatches: 4 in 20 samples\n"))
			.toEqual({ detail: "Mismatches: 4 in 20 samples (output q)", signal: "q" });
		expect(extractMismatchDetails("rtllm", "Test 1 ok\nERROR: out_a expected 5 got 3\n"))
			.toEqual({ detail: "ERROR: out_a expected 5 got 3", signal: undefined });
		expect(extractMismatchDetails("project", "PASS init\nFAIL clip_out got 10 expected 8\n"))
			.toEqual({ detail: "FAIL clip_out got 10 expected 8", signal: undefined });
	});

	it("escapes HTML special characters", () => {
		expect(escapeHtml(`<script attr="x">'&`)).toBe("&lt;script attr=&quot;x&quot;&gt;&#39;&amp;");
	});
});

describe("FPGA Horizons metrics", () => {
	function makeTaskRecord(overrides: Partial<TaskRecord>): TaskRecord {
		return {
			suite: "verilog-eval",
			task: "Prob001_zero",
			level: "dev",
			server: "local-fast",
			model: "qwen",
			mode: "harness",
			attempt: 1,
			pass: true,
			verdict: "PASS",
			seconds: 5,
			repairRounds: 0,
			fixedByLoop: false,
			firstTryPass: true,
			traceSteps: [],
			when: "2026-11-28T10:00:00Z",
			...overrides,
		};
	}

	it("distinguishes first-try pass vs after-repair from a fixture trace", async () => {
		const root = makeTemp();
		const runDir = path.join(root, "verilog-eval", "2026-11-28T10-00-00-000Z-100");

		// Task 1: failed compile then passed compile -> after-repair only
		const t1 = path.join(runDir, "Prob001_zero");
		fs.mkdirSync(path.join(t1, "traces", "tr1"), { recursive: true });
		fs.writeFileSync(path.join(t1, "result.json"), JSON.stringify({
			task: "Prob001_zero", level: "dev", server: "local-fast", model: "m", setup: "agent", pass: true, verdict: "PASS", seconds: 4, attempt: 1,
		}));
		fs.writeFileSync(path.join(t1, "traces", "tr1", "trace.jsonl"), [
			JSON.stringify({ n: 1, t: "2026-11-28T10:00:00Z", type: "response", request: 1, outputTokens: 50, ttftMs: 500, genTokPerSec: 40, stopReason: "stop" }),
			JSON.stringify({ n: 2, t: "2026-11-28T10:00:01Z", type: "tool_call", tool: "compile", args: { files: "TopModule.sv" } }),
			JSON.stringify({ n: 3, t: "2026-11-28T10:00:02Z", type: "tool_result", tool: "compile", ok: false, text: "error" }),
			JSON.stringify({ n: 4, t: "2026-11-28T10:00:03Z", type: "tool_call", tool: "compile", args: { files: "TopModule.sv" } }),
			JSON.stringify({ n: 5, t: "2026-11-28T10:00:04Z", type: "tool_result", tool: "compile", ok: true, text: "ok" }),
		].join("\n") + "\n");

		// Task 2: first check passed -> first-try pass
		const t2 = path.join(runDir, "Prob002_one");
		fs.mkdirSync(path.join(t2, "traces", "tr2"), { recursive: true });
		fs.writeFileSync(path.join(t2, "result.json"), JSON.stringify({
			task: "Prob002_one", level: "dev", server: "local-fast", model: "m", setup: "agent", pass: true, verdict: "PASS", seconds: 2, attempt: 1,
		}));
		fs.writeFileSync(path.join(t2, "traces", "tr2", "trace.jsonl"), [
			JSON.stringify({ n: 1, t: "2026-11-28T10:00:00Z", type: "response", request: 1, outputTokens: 30, ttftMs: 300, genTokPerSec: 60, stopReason: "stop" }),
			JSON.stringify({ n: 2, t: "2026-11-28T10:00:01Z", type: "tool_call", tool: "compile", args: { files: "TopModule.sv" } }),
			JSON.stringify({ n: 3, t: "2026-11-28T10:00:02Z", type: "tool_result", tool: "compile", ok: true, text: "ok" }),
		].join("\n") + "\n");

		const records = await loadSuiteRuns({ root });
		const r1 = records.find((r) => r.task === "Prob001_zero")!;
		const r2 = records.find((r) => r.task === "Prob002_one")!;
		expect(r1.firstTryPass).toBe(false);
		expect(r1.fixedByLoop).toBe(true);
		expect(r2.firstTryPass).toBe(true);
		expect(r2.fixedByLoop).toBe(false);

		const data = summarizeReport(records);
		expect(data.summary[0]).toMatchObject({
			firstTryPassed: 1,
			passed: 2,
			fixedByLoopCount: 1,
		});
	});

	it("computes tokens per passing module and shows n/a when 0 passes", () => {
		const withPass = summarizeReport([
			makeTaskRecord({ task: "t1", pass: true, tokensOut: 100 }),
			makeTaskRecord({ task: "t2", pass: false, verdict: "FAIL", firstTryPass: false, tokensOut: 200 }),
		]);
		expect(withPass.summary[0]?.tokPerPass).toBe(300);
		expect(withPass.summary[0]?.meanTokPerPassAttempt).toBe(100);

		const zeroPass = summarizeReport([
			makeTaskRecord({ task: "t1", pass: false, verdict: "FAIL", firstTryPass: false, tokensOut: 100 }),
		]);
		expect(zeroPass.summary[0]?.tokPerPass).toBeUndefined();
		expect(zeroPass.summary[0]?.meanTokPerPassAttempt).toBeUndefined();
		const html = renderHtmlReport(zeroPass);
		expect(html).toContain("n/a");
	});

	it("counts flips across 3 repeats and lists them in a collapsible block", () => {
		const records = [
			makeTaskRecord({ task: "flaky_mod", attempt: 1, pass: true }),
			makeTaskRecord({ task: "flaky_mod", attempt: 2, pass: false, verdict: "FAIL", firstTryPass: false }),
			makeTaskRecord({ task: "flaky_mod", attempt: 3, pass: true }),
			makeTaskRecord({ task: "stable_mod", attempt: 1, pass: true }),
			makeTaskRecord({ task: "stable_mod", attempt: 2, pass: true }),
			makeTaskRecord({ task: "stable_mod", attempt: 3, pass: true }),
		];
		const data = summarizeReport(records);
		expect(data.summary[0]?.flipCount).toBe(1);
		expect(data.summary[0]?.flippedTasks).toEqual(["flaky_mod"]);
		const html = renderHtmlReport(data);
		expect(html).toContain("<details");
		expect(html).toContain("flaky_mod");
	});

	it("counts runaways from length stops and shows n/a for old traces", async () => {
		const root = makeTemp();
		const runDir = path.join(root, "verilog-eval", "2026-11-28T10-00-00-000Z-100");

		const tRunaway = path.join(runDir, "Prob001_runaway");
		fs.mkdirSync(path.join(tRunaway, "traces", "tr1"), { recursive: true });
		fs.writeFileSync(path.join(tRunaway, "result.json"), JSON.stringify({
			task: "Prob001_runaway", level: "dev", server: "local-fast", model: "m", setup: "agent", pass: false, verdict: "COMPILE_ERROR", seconds: 10, attempt: 1,
		}));
		fs.writeFileSync(path.join(tRunaway, "traces", "tr1", "trace.jsonl"), [
			JSON.stringify({ n: 1, t: "2026-11-28T10:00:00Z", type: "response", request: 1, outputTokens: 4096, ttftMs: 250, genTokPerSec: 50, stopReason: "length", runaway: true }),
		].join("\n") + "\n");

		const tOld = path.join(runDir, "Prob002_old");
		fs.mkdirSync(path.join(tOld, "traces", "tr2"), { recursive: true });
		fs.writeFileSync(path.join(tOld, "result.json"), JSON.stringify({
			task: "Prob002_old", level: "dev", server: "old-srv", model: "m", setup: "agent", pass: true, verdict: "PASS", seconds: 4, attempt: 1,
		}));
		fs.writeFileSync(path.join(tOld, "traces", "tr2", "trace.jsonl"), [
			JSON.stringify({ n: 1, t: "2026-11-28T10:00:00Z", type: "response", request: 1, outputTokens: 100 }),
		].join("\n") + "\n");

		const records = await loadSuiteRuns({ root });
		const rRunaway = records.find((r) => r.task === "Prob001_runaway")!;
		const rOld = records.find((r) => r.task === "Prob002_old")!;
		expect(rRunaway.runaway).toBe(true);
		expect(rRunaway.ttftS).toBeCloseTo(0.25, 3);
		expect(rRunaway.genTokPerSec).toBe(50);

		expect(rOld.runaway).toBeUndefined();
		expect(rOld.ttftS).toBeUndefined();
		expect(rOld.genTokPerSec).toBeUndefined();

		const data = summarizeReport(records);
		expect(data.summary.find((s) => s.server === "local-fast")?.runaways).toBe(1);
		expect(data.summary.find((s) => s.server === "old-srv")?.runaways).toBeUndefined();
		const html = renderHtmlReport(data);
		expect(html).toContain("n/a");
	});

	it("includes 1st-try delta and Tok/pass ratio in raw-vs-harness delta rows", () => {
		const records = [
			makeTaskRecord({ mode: "raw", task: "t1", pass: false, verdict: "FAIL", firstTryPass: false, tokensOut: 100, seconds: 2 }),
			makeTaskRecord({ mode: "raw", task: "t2", pass: true, firstTryPass: true, tokensOut: 100, seconds: 2 }),
			makeTaskRecord({ mode: "harness", task: "t1", pass: true, firstTryPass: false, fixedByLoop: true, tokensOut: 300, seconds: 4 }),
			makeTaskRecord({ mode: "harness", task: "t2", pass: true, firstTryPass: true, tokensOut: 100, seconds: 4 }),
		];
		const data = summarizeReport(records);
		expect(data.deltas[0]).toMatchObject({
			passDelta: 1,
			firstTryDelta: 0,
			tokPerPassRatio: 1, // raw: 200/1 = 200, harness: 400/2 = 200 -> 1.0x
		});
	});

	it("pairs verdicts by suite, split, server/model, task and attempt with wins, losses, unmatched and skipped", () => {
		const raw = [
			makeTaskRecord({ mode: "raw", level: "dev", model: "qwen-32b", task: "t1", attempt: 1, pass: true, verdict: "PASS" }),
			makeTaskRecord({ mode: "raw", level: "dev", model: "qwen-32b", task: "t2", attempt: 1, pass: false, verdict: "FAIL" }),
			makeTaskRecord({ mode: "raw", level: "dev", model: "qwen-32b", task: "t3", attempt: 1, pass: false, verdict: "FAIL" }),
			makeTaskRecord({ mode: "raw", level: "dev", model: "qwen-32b", task: "t4", attempt: 1, pass: true, verdict: "PASS" }),
			makeTaskRecord({ mode: "raw", level: "dev", model: "qwen-32b", task: "t5-unmatched-raw", attempt: 1, pass: false, verdict: "FAIL" }),
			makeTaskRecord({ mode: "raw", level: "dev", model: "qwen-32b", task: "t6-skip", attempt: 1, pass: false, verdict: "SKIP" }),
		];
		const harness = [
			makeTaskRecord({ mode: "harness", level: "dev", model: "qwen-32b", task: "t1", attempt: 1, pass: true, verdict: "PASS" }),   // bothPassed
			makeTaskRecord({ mode: "harness", level: "dev", model: "qwen-32b", task: "t2", attempt: 1, pass: false, verdict: "FAIL" }),  // bothFailed
			makeTaskRecord({ mode: "harness", level: "dev", model: "qwen-32b", task: "t3", attempt: 1, pass: true, verdict: "PASS" }),   // win
			makeTaskRecord({ mode: "harness", level: "dev", model: "qwen-32b", task: "t4", attempt: 1, pass: false, verdict: "FAIL" }),  // loss
			makeTaskRecord({ mode: "harness", level: "dev", model: "qwen-32b", task: "t6-skip", attempt: 1, pass: true, verdict: "PASS" }), // skipped pair
			makeTaskRecord({ mode: "harness", level: "dev", model: "qwen-32b", task: "t7-unmatched-har", attempt: 1, pass: true, verdict: "PASS" }),
		];
		const rows = pairVerdicts(raw, harness);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			suite: "verilog-eval",
			level: "dev",
			server: "local-fast",
			model: "qwen-32b",
			bothPassed: 1,
			bothFailed: 1,
			wins: 1,
			losses: 1,
			pairedTotal: 4,
			netDelta: 0,
			unmatchedBaseline: 1,
			unmatchedCandidate: 1,
			skipped: 1,
		});
		expect(rows[0]!.winTasks).toEqual(["t3#1"]);
		expect(rows[0]!.lossTasks).toEqual(["t4#1"]);
		expect(rows[0]!.unmatchedTasks).toEqual(["raw:t5-unmatched-raw#1", "harness:t7-unmatched-har#1"]);
		expect(rows[0]!.skippedTasks).toEqual(["t6-skip#1"]);
	});

	it("keeps held-out paired reporting aggregate only (no task names in data or HTML)", () => {
		const records = [
			makeTaskRecord({ mode: "raw", level: "held-out", model: "m1", task: "secret_ho_1", attempt: 1, pass: false, verdict: "FAIL" }),
			makeTaskRecord({ mode: "harness", level: "held-out", model: "m1", task: "secret_ho_1", attempt: 1, pass: true, verdict: "PASS" }),
			makeTaskRecord({ mode: "raw", level: "held-out", model: "m1", task: "secret_ho_unmatched", attempt: 1, pass: false, verdict: "FAIL" }),
		];
		const data = summarizeReport(records);
		expect(data.paired).toHaveLength(1);
		expect(data.paired[0]).toMatchObject({
			level: "held-out",
			wins: 1,
			losses: 0,
			pairedTotal: 1,
			unmatchedBaseline: 1,
			unmatchedCandidate: 0,
		});
		expect(data.paired[0]!.winTasks).toBeUndefined();
		expect(data.paired[0]!.lossTasks).toBeUndefined();
		expect(data.paired[0]!.unmatchedTasks).toBeUndefined();
		const html = renderHtmlReport(data, { noHeldoutDetails: true });
		const pairedSection = html.split("Paired wins &amp; losses")[1]?.split("<h2>")[0] ?? "";
		expect(pairedSection).toContain("held-out");
		expect(pairedSection).not.toContain("secret_ho_unmatched");
		expect(pairedSection).not.toContain("secret_ho_1");
	});

	it("shows the finishing server and model in the report when a trace escalated", async () => {
		const root = makeTemp();
		const runDir = path.join(root, "verilog-eval", "run-esc-harness");
		const taskDir = path.join(runDir, "dev", "prob1", "attempt-1");
		const traceDir = path.join(taskDir, "traces");
		fs.mkdirSync(traceDir, { recursive: true });
		fs.writeFileSync(path.join(taskDir, "result.json"), JSON.stringify({
			task: "prob1",
			level: "dev",
			server: "small",
			model: "small-7b",
			setup: "harness",
			pass: true,
			verdict: "PASS",
			seconds: 5,
		}));
		fs.writeFileSync(path.join(traceDir, "trace.jsonl"), [
			JSON.stringify({ type: "run_start", server: "small", model: "small-7b" }),
			JSON.stringify({ type: "tool_result", tool: "compile", ok: false }),
			JSON.stringify({ type: "tool_result", tool: "compile", ok: false }),
			JSON.stringify({ type: "escalate", fromServer: "small", fromModel: "small-7b", toServer: "big", toModel: "big-120b", failedChecks: 2 }),
			JSON.stringify({ type: "tool_result", tool: "compile", ok: true }),
		].join("\n"));
		const records = await loadSuiteRuns({ root });
		expect(records).toHaveLength(1);
		expect(records[0]!.server).toBe("big");
		expect(records[0]!.model).toBe("big-120b");
	});
});
