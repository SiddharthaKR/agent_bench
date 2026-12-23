import { describe, expect, it } from "vitest";
import { aggregate, categorize, readTrace, roundCompleteness, roundScores, scoreTrace, searchOutcome, type TraceEvent } from "../src/scorecard.ts";

const step = (id: string, tool: string, status: string, call: string, result = "", ms = 0): TraceEvent[] => [
	{ type: "step", id, tool, status: "running", call, result: "", ms },
	{ type: "step", id, tool, status, call, result, ms: ms + 1 },
];

describe("trace scorecard", () => {
	it("counts each step once, separates blocked and denied, and finds repeats without a change between", () => {
		const events: TraceEvent[] = [
			{ type: "user", text: "Add a clear input", ms: 0 },
			{ type: "usage", modelCalls: 1, contextTokens: 6000, outputTokens: 20, ms: 1 },
			...step("a", "edit_text", "error", "@tool edit_text\npath: x.v\n---\nold\n---\nnew\n@end", "edit_text needs the text to find, then a line =======, then the new text, after the --- line. Nothing changed.", 2),
			...step("b", "edit_text", "error", "@tool edit_text\npath: x.v\n---\nold\n---\nnew\n@end", "edit_text needs the text to find, then a line =======, then the new text, after the --- line. Nothing changed.", 4),
			...step("c", "edit_text", "blocked", "@tool edit_text\npath: x.v\n---\nold\n---\nnew\n@end", "Blocked: you made this exact call 2 times in a row and nothing changed. Do something different.", 6),
			...step("d", "run_shell", "rejected", "@tool run_shell\ncommand: vivado\n@end", "", 8),
			...step("e", "read_file", "ok", "@tool read_file\npath: x.v\n@end", "x.v lines 1-3", 10),
			{ type: "file", path: "x.v", ms: 11 },
			...step("f", "read_file", "ok", "@tool read_file\npath: x.v\n@end", "x.v lines 1-4", 12),
			{ type: "usage", modelCalls: 5, contextTokens: 9000, outputTokens: 300, ms: 13 },
			{ type: "walkthrough", verification: "failed", ms: 14 },
			{ type: "agent", text: "done", ms: 15 },
		];
		const s = scoreTrace("t04-x", events);
		expect(s.calls).toHaveLength(6);
		expect(s.byTool.edit_text).toEqual({ ok: 0, failed: 2, blocked: 1, denied: 0 });
		expect(s.byTool.run_shell!.denied).toBe(1);
		expect(s.categories).toMatchObject({ "edit-format": 2, "loop-guard": 1, denied: 1 });
		// b and c repeat a; f follows a file change, so it is new evidence.
		expect(s.calls.map((c) => c.repeat)).toEqual([false, true, true, false, false, false]);
		expect(s).toMatchObject({ locale: "en", modelCalls: 5, peakContext: 9000, promptTokens: 15000, outputTokens: 300, verification: "failed", firstFailure: "edit_text:edit-format", changedFiles: ["x.v"] });
	});

	it("detects a Japanese request and aggregates independent grades, recovery and claims", () => {
		const ja = scoreTrace("t06-a", [{ type: "user", text: "説明してください", ms: 0 }, ...step("a", "read_file", "ok", "r", "ok", 1)]);
		const failed = scoreTrace("t05-a", [{ type: "user", text: "fix", ms: 0 }, ...step("a", "edit_text", "error", "e", "old_text was not found in a.v, even ignoring whitespace. Nothing changed.", 1)]);
		expect(ja.locale).toBe("ja");
		const a = aggregate([ja, failed], { "t06-a": { pass: true }, "t05-a": { pass: false, unsupportedClaim: true } });
		expect(a).toMatchObject({ runs: 2, passes: 1, calls: 2, failedCalls: 1, withInitialFailure: 1, recovered: 0, unsupportedClaims: 1 });
		expect(a.categories["edit-no-match"]).toBe(1);
	});

	it("categorizes budget, wrong input and refused writes before generic matches", () => {
		expect(categorize("error", "read_file", "Stopped: the limit of 40 tool calls was reached.")).toBe("budget");
		expect(categorize("error", "vivado_build", "base.bd is not a .v, .sv, .vh or .svh file.")).toBe("wrong-input");
		expect(categorize("error", "write_file", "Nothing was written to a.py: dropped import")).toBe("write-refused");
		expect(categorize("ok", "read_file", "anything")).toBeUndefined();
	});

	it("classifies search results by hit records, both fallback layouts and the glob miss (Codex CR-03)", () => {
		expect(searchOutcome("ok", "a.v:2: wire x;\nb.v:9: x")).toEqual({ outcome: "hits", hits: 2 });
		expect(searchOutcome("ok", "No matches for zzz in 3 files searched.")).toEqual({ outcome: "empty", hits: 0 });
		expect(searchOutcome("ok", "No matches for x: no file under the project matches the glob *.vhd. Search without glob.")).toEqual({ outcome: "empty", hits: 0 });
		expect(searchOutcome("ok", 'No matches for "x"; searched x without the surrounding quotes:\na.v:1: x')).toEqual({ outcome: "fallback-hits", hits: 1 });
		expect(searchOutcome("ok", 'a.v:1: x\n(matches for x, searched without the surrounding quotes: "x" itself matched nothing)')).toEqual({ outcome: "fallback-hits", hits: 1 });
		expect(searchOutcome("ok", "No matches for LMK in 1 files searched. The nearest enclosing folder with matches is b: 1 matches in 1 files (b/base.py 1). Search with path: b to see them. (checked 2 files under b)")).toEqual({ outcome: "widened-hint", hits: 0 });
		expect(searchOutcome("error", "Not found: rtl")).toEqual({ outcome: "error", hits: 0 });
		expect(searchOutcome("ok", "Search cancelled.")).toEqual({ outcome: "unknown", hits: 0 });
	});
	it("counts an empty search as the first failure when nothing failed before it", () => {
		const s = scoreTrace("t02-x", [{ type: "user", text: "list registers", ms: 0 }, ...step("a", "search_code", "ok", "@tool search_code\npattern: offset\n@end", "No matches for offset in 1 files searched.", 1)]);
		expect(s).toMatchObject({ emptySearches: 1, firstFailure: "search_code:search-empty" });
	});
});

// Codex CR-08: a round is scored only when every task has a usable record under the expected conditions.
describe("round completeness", () => {
	const ids = ["t01", "t02", "t03"];
	const expected = { revision: "6d8f5b2", approveAll: "0", modelDigest: "a7e33c9e" };
	const meta = (lines: string[]) => ["harness=/h rev=6d8f5b22afe approve_all=0 start=2026-12-21T19:52:00+05:30", "abc *run10.mts", '"name":"qwen3","digest":"a7e33c9e82f6"', ...lines].join("\n");
	const ran: TraceEvent[] = [{ type: "user", text: "q" } as TraceEvent, { type: "agent", text: "a" } as TraceEvent, { type: "status", state: "idle" } as TraceEvent];
	const all = { t01: ran, t02: ran, t03: [{ type: "user", text: "q" } as TraceEvent] };
	it("accepts ten-of-ten style records and keeps a timeout as the solver's failure", () => {
		const r = roundCompleteness({ meta: meta(["t01 exit=0 wall=90s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"]), done: true, taskIds: ids, traces: all, expected });
		expect(r.complete).toBe(true);
		expect(r.problems).toEqual([]);
		expect(r.tasks.map((t) => t.outcome)).toEqual(["ran", "ran", "timeout"]);
	});
	it("refuses a round with a missing, partial, crashed or duplicate task, no DONE, or other conditions", () => {
		const check = (lines: string[], over: Partial<Parameters<typeof roundCompleteness>[0]> = {}) => roundCompleteness({ meta: meta(lines), done: true, taskIds: ids, traces: all, expected, ...over });
		expect(check(["t01 exit=0 wall=90s", "t02 exit=0 wall=99s"]).problems).toContain("t03: no exit record");
		expect(check(["t01 exit=0 wall=90s", "t02 exit=1 wall=3s", "t03 exit=2 wall=637s"]).problems).toContain("t02: runner exit 1 (infrastructure)");
		expect(check(["t01 exit=0 wall=90s", "t01 exit=0 wall=91s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"]).problems).toContain("t01: 2 exit records");
		expect(check(["t01 exit=0 wall=90s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"], { traces: { ...all, t02: [] } }).problems).toContain("t02: exit 0 but the trace is empty or did not end idle (infrastructure)");
		expect(check(["t01 exit=0 wall=90s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"], { done: false }).problems).toContain("no DONE file");
		expect(check(["t01 exit=0 wall=90s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"], { expected: { ...expected, revision: "711a2f8" } }).problems).toContain("revision is 6d8f5b22afe, expected 711a2f8");
		expect(check(["t01 exit=0 wall=90s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"], { expected: { ...expected, approveAll: "1" } }).problems).toContain("approve_all is 0, expected 1");
		expect(check(["t01 exit=0 wall=90s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"], { expected: { ...expected, modelDigest: "ffff" } }).problems).toContain("model digest ffff not in meta");
		expect(check(["t01 exit=0 wall=90s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"]).complete).toBe(true);
	});
	// Review 2026-12-22: chain-8 s2 filled the drive mid-round. A truncated trace, a run that went idle and then started
	// again without finishing, or a missing workspace is infrastructure, never a usable run; a timeout stays the solver's.
	it("refuses truncated traces, a run that did not end idle and missing grading artifacts", () => {
		const records = ["t01 exit=0 wall=90s", "t02 exit=0 wall=99s", "t03 exit=2 wall=637s"];
		const check = (over: Partial<Parameters<typeof roundCompleteness>[0]> = {}) => roundCompleteness({ meta: meta(records), done: true, taskIds: ids, traces: all, expected, ...over });
		const restarted = [...ran, { type: "user", text: "next" } as TraceEvent, { type: "status", state: "running" } as TraceEvent];
		expect(check({ traces: { ...all, t01: restarted } }).problems).toContain("t01: exit 0 but the trace is empty or did not end idle (infrastructure)");
		const cut = readTrace('{"type":"user","text":"q"}\n{"type":"status","state":"idle"}\n{"type":"stream","del');
		expect(cut.events).toHaveLength(2);
		expect(cut.problem).toBe("1 unparsable trace line(s)");
		expect(readTrace('{"type":"status","state":"idle"}').problem).toBe("trace does not end with a newline");
		expect(readTrace('{"type":"status","state":"idle"}\n').problem).toBeUndefined();
		const r = check({ traceProblems: { t02: cut.problem }, missingArtifacts: { t01: ["work/t01"], t03: ["changed-t03.txt"] } });
		expect(r.problems).toEqual(["t01: exit 0 but work/t01 missing (infrastructure)", "t02: exit 0 but 1 unparsable trace line(s) (infrastructure)"]);
		expect(r.tasks.map((t) => t.outcome)).toEqual(["infrastructure", "infrastructure", "timeout"]);
		expect(check().complete).toBe(true);
	});
});

// Codex CR-08 residual: scores come from the validated task list, not a directory scan.
describe("round scores", () => {
	const ids = Array.from({ length: 10 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`);
	const finished: TraceEvent[] = [{ ms: 1000, type: "user", text: "q" } as TraceEvent, { ms: 2000, type: "agent", text: "a" } as TraceEvent, { ms: 2000, type: "status", state: "idle" } as TraceEvent];
	const meta = ["rev=6d8f5b2 approve_all=0", "digest a7e33c9e", ...ids.map((id, i) => i === 9 ? `${id} exit=2 wall=601s` : `${id} exit=0 wall=90s`)].join("\n");
	const traces: Record<string, readonly TraceEvent[] | undefined> = Object.fromEntries(ids.slice(0, 9).map((id) => [id, finished]));
	const round = roundCompleteness({ meta, done: true, taskIds: ids, traces, expected: { revision: "6d8f5b2", approveAll: "0", modelDigest: "a7e33c9e" } });
	const grades = Object.fromEntries(ids.map((id, i) => [`${id}-L`, { pass: i < 4 }]));
	it("keeps a timeout with no trace in the denominator at its wall time and ignores unrelated traces", () => {
		expect(round.complete).toBe(true);
		const r = roundScores({ label: "L", tasks: round.tasks, traces: { ...traces, stray: finished }, grades });
		expect(r.problems).toEqual([]);
		expect(r.ungraded).toEqual([]);
		expect(r.scores.map((sc) => sc.label)).toEqual(ids.map((id) => `${id}-L`));
		expect(r.scores[9]!.elapsedMs).toBe(601_000);
		const agg = aggregate(r.scores, grades);
		expect(agg.runs).toBe(10);
		expect(agg.passes).toBe(4);
	});
	it("rejects a passing grade for a timeout and a grade for a run outside the round, and lists ungraded runs", () => {
		const bad = roundScores({ label: "L", tasks: round.tasks, traces, grades: { ...grades, "t10-L": { pass: true }, "t99-L": { pass: false } } });
		expect(bad.problems).toEqual(["t10-L timed out but is graded as a pass", "t99-L is graded but is not a task of this round"]);
		const partial = roundScores({ label: "L", tasks: round.tasks, traces, grades: { "t01-L": { pass: true } } });
		expect(partial.ungraded).toHaveLength(9);
	});
});
