import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { analyseTraces, armStats, buildReport, diffLines, discoverE1, loadTrial, pairTrials, referenceRanges, relatedSplit, toLines, writeReport, type Trial, type TraceEvent } from "../src/edit-policy-report.ts";
import { buildSchedule, parseArms } from "../scripts/e1_paired.mjs";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "e1-report-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const FIXTURE = ["module m(", "  input a,", "  output b", ");", "  assign b = a;", "  // one", "  // two", "endmodule", ""].join("\n");
const FILE = "rtl/m.sv";
const sources = () => ({ fixtureRoot: path.join(root, "fixtures"), tasksRoot: path.join(root, "tasks") });

function setupTask(task: string, reference: unknown = [["  assign b = a;", "  assign b = ~a;"]]) {
	mkdirSync(path.join(root, "fixtures", "rtl"), { recursive: true });
	writeFileSync(path.join(root, "fixtures", FILE), FIXTURE);
	mkdirSync(path.join(root, "tasks", task, "check", "reference"), { recursive: true });
	writeFileSync(path.join(root, "tasks", task, "task.json"), JSON.stringify({ files: [FILE] }));
	if (reference !== undefined) writeFileSync(path.join(root, "tasks", task, "check", "reference", "edits.json"), JSON.stringify(reference));
}

interface TrialSpec { arm: string; task: string; repeat: number; pass: boolean; events?: TraceEvent[]; final?: string; firstCheckPassed?: boolean; noResult?: boolean; publicVerified?: boolean }
function makeTrial(spec: TrialSpec): void {
	const dir = path.join(root, "out", `${spec.arm}-r${spec.repeat}`, spec.task, "rtl-debug", spec.task);
	mkdirSync(path.join(dir, "work", "rtl"), { recursive: true });
	writeFileSync(path.join(root, "out", `${spec.arm}-r${spec.repeat}`, spec.task, "DONE"), "{}");
	if (spec.noResult) return;
	writeFileSync(path.join(dir, "result.json"), JSON.stringify({ pass: spec.pass, verdict: spec.pass ? "PASS" : "FAIL", seconds: 10, tokens: 5, modelCalls: 2, publicVerified: spec.publicVerified ?? spec.pass }));
	writeFileSync(path.join(dir, "workflow-state.json"), JSON.stringify({ factory: { checks: [{ passed: spec.firstCheckPassed ?? spec.pass }] } }));
	writeFileSync(path.join(dir, "work", FILE), spec.final ?? FIXTURE);
	if (spec.events) {
		const t = path.join(dir, "factory-runtime", "20260101-000000-fpga");
		mkdirSync(t, { recursive: true });
		writeFileSync(path.join(t, "trace.jsonl"), spec.events.map((e, i) => JSON.stringify({ n: i + 1, ...e })).join("\n") + "\n");
	}
}
const write = (content: string, ok = true, text = "Wrote rtl/m.sv"): TraceEvent[] => [
	{ type: "tool_call", tool: "write_file", args: { path: FILE }, contentChars: content.length, content },
	{ type: "tool_result", tool: "write_file", ok, text },
];
const replace = (from: number, to: number, content: string, ok = true, text = "Replaced"): TraceEvent[] => [
	{ type: "tool_call", tool: "replace_lines", args: { path: FILE, from, to }, content },
	{ type: "tool_result", tool: "replace_lines", ok, text },
];
const usage = (outputTokens = 5): TraceEvent[] => [{ type: "request", request: 1 }, { type: "response", request: 1, outputTokens }];

it("counts added and removed lines, ignores line endings and trailing blanks, and sizes a modified line once", () => {
	const d = diffLines(toLines("a\nb\nc\n"), toLines("a\r\nB   \nc\nd\n"));
	expect(d).toMatchObject({ added: 2, removed: 1 });
	expect(d.hunks).toEqual([{ oldStart: 2, oldCount: 1, newCount: 1 }, { oldStart: 4, oldCount: 0, newCount: 1 }]);
	expect(diffLines(toLines("a\nb\n"), toLines("a\nb\n"))).toEqual({ added: 0, removed: 0, hunks: [] });
});

it("counts only unreadable calls as invalid", () => {
	const stats = analyseTraces([[...usage(), { type: "tool_call", tool: "invalid_call", args: { problem: "x" } }, { type: "tool_result", tool: "invalid_call", ok: false, text: "x" }]], {});
	expect(stats).toMatchObject({ invalidCalls: 1, failedCalls: 0, deniedCalls: 0 });
});

it("classifies write_file versus replace_lines, accepted versus refused, and measures per-edit changed lines", () => {
	const narrowWrite = FIXTURE.replace("assign b = a;", "assign b = ~a;");
	const stats = analyseTraces([[
		...usage(),
		...write("module broken\nFile: ---\n", false, "Refused: rtl/m.sv was not changed. Structure problem"),
		...write(narrowWrite),
		...replace(6, 6, "  // ONE\n"),
		...replace(40, 41, "x\n", false, "rtl/m.sv has 9 lines; from 40 is past the end."),
		{ type: "tool_call", tool: "read_file", args: { path: FILE } }, { type: "tool_result", tool: "read_file", ok: true, text: "..." },
	]], { [FILE]: FIXTURE });
	expect(stats.edits.map(e => [e.tool, e.outcome, e.changed])).toEqual([["write_file", "refused", null], ["write_file", "accepted", 1], ["replace_lines", "accepted", 1], ["replace_lines", "failed", null]]);
	expect(stats.toolsByName).toEqual({ write_file: 2, replace_lines: 2, read_file: 1 });
	// A refused edit and a failed range are tool failures, not unreadable calls.
	expect(stats).toMatchObject({ invalidCalls: 0, failedCalls: 2, deniedCalls: 1 });
	expect(stats.replayed[FILE]).toContain("// ONE");
	expect(stats.replayed[FILE]).toContain("~a");
});

it("splits changes into related and unrelated hunks using the reference locations", () => {
	const ref = referenceRanges(FIXTURE, [["  assign b = a;", "x"]]);
	expect(ref).toEqual({ ranges: [[5, 5]], located: true });
	const final = FIXTURE.replace("assign b = a;", "assign b = ~a;").replace("// two", "// 2 changed");
	expect(relatedSplit(diffLines(toLines(FIXTURE), toLines(final)), ref)).toEqual({ related: 1, unrelated: 1 });
	expect(relatedSplit(diffLines(toLines(FIXTURE), toLines(FIXTURE + "extra\n")), ref)).toEqual({ related: 0, unrelated: 1 });
	// An unlocatable reference is unknown, never zero.
	expect(referenceRanges(FIXTURE, [["not in the file", "x"]]).located).toBe(false);
	expect(relatedSplit(diffLines([], ["a"]), referenceRanges(FIXTURE, undefined))).toBeNull();
});

it("loads a trial: write_file with a tiny diff, final diff against the fixture, unrelated lines, replay check", () => {
	setupTask("t1");
	const final = FIXTURE.replace("assign b = a;", "assign b = ~a;").replace("// two", "// 2");
	makeTrial({ arm: "rewrite", task: "t1", repeat: 1, pass: true, final, events: [...usage(), ...write(final)] });
	const t = loadTrial({ arm: "rewrite", task: "t1", repeat: 1, dir: path.join(root, "out", "rewrite-r1", "t1", "rtl-debug", "t1") }, sources());
	expect(t).toMatchObject({ invalid: false, pass: true, firstAttempt: true, recovered: false, traceKnown: true, requests: 1, tokens: 5, toolCalls: 1, replayMatchesFinal: true });
	expect(t.finalDiff).toEqual({ added: 2, removed: 2, changed: 2 });
	expect(t.unrelated).toEqual({ related: 1, unrelated: 1 });
	expect(t.edits).toMatchObject([{ tool: "write_file", outcome: "accepted", changed: 2 }]);
});

it("a missing trace leaves tool and edit numbers unknown, not zero", () => {
	setupTask("t1");
	makeTrial({ arm: "rewrite", task: "t1", repeat: 1, pass: true });
	const [t] = [loadTrial({ arm: "rewrite", task: "t1", repeat: 1, dir: path.join(root, "out", "rewrite-r1", "t1", "rtl-debug", "t1") }, sources())];
	expect(t).toMatchObject({ traceKnown: false, toolCalls: null, invalidCalls: null, edits: [], replayMatchesFinal: null });
	const s = armStats("rewrite", [t!]);
	expect(s).toMatchObject({ toolCalls: null, invalidCalls: null, traceMissing: 1 });
	const report = buildReport([t!], ["rewrite"]).tables;
	expect(report).toContain("| rewrite | 1 | unknown |");
});

it("a trial without result.json is invalid and leaves the denominator", () => {
	setupTask("t1");
	makeTrial({ arm: "rewrite", task: "t1", repeat: 1, pass: false, noResult: true });
	const t = loadTrial({ arm: "rewrite", task: "t1", repeat: 1, dir: path.join(root, "out", "rewrite-r1", "t1", "rtl-debug", "t1") }, sources());
	expect(t.invalid).toBe(true);
	expect(armStats("rewrite", [t])).toMatchObject({ scheduled: 1, valid: 0, invalid: 1 });
});

function row(arm: string, task: string, repeat: number, pass: boolean, extra: Partial<Trial> = {}): Trial {
	return { arm, task, repeat, dir: "", invalid: false, verdict: pass ? "PASS" : "FAIL", pass, publicPass: pass, publicPassJudgeFail: false, firstAttempt: pass, recovered: false, requests: 2, tokens: 10, seconds: 4, traceKnown: true, toolCalls: 2, toolsByName: {}, invalidCalls: 0, edits: [], policyFields: {}, finalDiff: null, unrelated: null, replayMatchesFinal: null, ...extra };
}

it("pairs per task and repeat, takes the majority per task and runs the sign test", () => {
	const trials: Trial[] = [];
	const outcomes: Record<string, [string, string]> = { a: ["TTT", "TTT"], b: ["TFF", "TTT"], c: ["TTT", "FFF"], d: ["FFF", "FFF"], e: ["FFF", "TTF"] };
	for (const [task, [c, m]] of Object.entries(outcomes)) for (let i = 0; i < 3; i++) trials.push(row("rewrite", task, i + 1, c[i] === "T"), row("minimal", task, i + 1, m[i] === "T"));
	trials.push(row("rewrite", "x", 1, true, { invalid: true }), row("minimal", "x", 1, false));
	const p = pairTrials(trials, "rewrite", "minimal");
	// per repeat: b gains 2, e gains 2, c loses 3
	expect(p).toMatchObject({ both: 15, gained: 4, lost: 3, bothPass: 3 + 1 + 0, bothFail: 3 + 1 + 0 + 0 });
	expect(p.signTestP).toBeCloseTo(1, 5);
	const r = buildReport(trials, ["rewrite", "minimal"]);
	expect(r.paired!.counts).toEqual({ bothPass: 1, gained: 2, lost: 1, bothFail: 1 });
	expect(r.paired!.excludedTasks).toEqual(["x"]);
	expect(r.stats[0]).toMatchObject({ solved: 7, valid: 15, majorityTasks: 2 });
	expect(r.report).toContain("Majority gained: b, e");
	expect(r.report).toContain("Majority lost: c");
});

it("shows N/A when a denominator is zero", () => {
	const trials = [row("rewrite", "a", 1, false, { toolCalls: 0 }), row("minimal", "a", 1, false, { toolCalls: 0 })];
	const r = buildReport(trials, ["rewrite", "minimal"]);
	expect(r.tables).toContain("| rewrite | 0 | 0 | 0 | 0 | 0 | 0 | N/A | N/A |"); // no edits: share and narrow-write ratio are N/A
	expect(r.tables).toMatch(/Requests \/ solve[\s\S]*N\/A \| N\/A \| N\/A/);
	expect(r.paired!.signTestP).toBeNull();
	expect(r.tables).toContain("| per task and repeat (n=1) | 0 | 0 | 0 | 1 | N/A |");
	const none = buildReport([], ["rewrite", "minimal"]);
	expect(none.tables).toContain("| rewrite | N/A | N/A | N/A | 0/0 | 0 | 0 |");
});

it("reports the edit method mix and narrow whole-file writes", () => {
	const wide = FIXTURE.split("\n").map(l => l + "// padded").join("\n");
	const stats = analyseTraces([[...write(FIXTURE.replace("a;", "~a;")), ...write(wide), ...replace(5, 5, "  assign b = a;\n")]], { [FILE]: FIXTURE });
	const t = row("rewrite", "t", 1, true, { edits: stats.edits });
	const s = armStats("rewrite", [t]);
	expect(s.edits).toMatchObject({ total: 3, accepted: 3, writeFile: 2, replaceLines: 1, writeFileNarrow: 1, writeFileKnown: 2 });
	expect(s.writeFileChanged).toMatchObject({ "1-3": 1, "4-10": 1 });
});

it("discovers the driver layout and writes the three output files", () => {
	setupTask("t1");
	makeTrial({ arm: "rewrite", task: "t1", repeat: 1, pass: true, events: usage() });
	makeTrial({ arm: "minimal", task: "t1", repeat: 1, pass: false, publicVerified: true, events: usage() });
	const locs = discoverE1(path.join(root, "out"), ["rewrite", "minimal"]);
	expect(locs.map(l => `${l.arm}/${l.repeat}/${l.task}`).sort()).toEqual(["minimal/1/t1", "rewrite/1/t1"]);
	const trials = locs.map(l => loadTrial(l, sources()));
	expect(trials.find(t => t.arm === "minimal")!.publicPassJudgeFail).toBe(true);
	writeReport(path.join(root, "rep"), buildReport(trials, ["rewrite", "minimal"]));
	for (const f of ["report.md", "tables.md", "trials.json"]) expect(readFileSync(path.join(root, "rep", f), "utf8").length).toBeGreaterThan(10);
});

it("discovers per-arm projects without changing the default layout", () => {
	makeTrial({ arm: "A", task: "t1", repeat: 1, pass: true });
	makeTrial({ arm: "B", task: "t1", repeat: 1, pass: false });
	const out = path.join(root, "out");
	const locs = discoverE1(out, ["A", "B"], { B: "rtl-devcheck" });
	expect(locs.find(l => l.arm === "A")?.dir).toBe(path.join(out, "A-r1", "t1", "rtl-debug", "t1"));
	expect(locs.find(l => l.arm === "B")?.dir).toBe(path.join(out, "B-r1", "t1", "rtl-devcheck", "t1"));
});

it("the two experiment workflows differ only in editPolicy, id and name, and disable hints", () => {
	const load = (arm: string) => JSON.parse(readFileSync(`examples/eval/workflows/factory-rtl-repair-e1-${arm}.json`, "utf8"));
	const base = JSON.parse(readFileSync("examples/eval/workflows/factory-rtl-repair.json", "utf8"));
	const rewrite = load("rewrite"), minimal = load("minimal");
	expect(rewrite.steps[0].editPolicy).toBe("rewrite");
	expect(minimal.steps[0].editPolicy).toBe("minimal");
	for (const w of [rewrite, minimal]) expect(w.factory.errorHints).toBe(false);
	const strip = (w: any) => { const c = structuredClone(w); delete c.id; delete c.name; delete c.steps[0].editPolicy; return c; };
	expect(strip(rewrite)).toEqual(strip(minimal));
	const control = strip(base); control.factory.errorHints = false;
	expect(strip(rewrite)).toEqual(control);
});

it("the paired schedule alternates the first arm and keeps every trial in its own folder", () => {
	const arms = parseArms(["rewrite=a.json", "minimal=b.json"]);
	const s = buildSchedule(["t0", "t1", "t2"], arms, 2);
	expect(s).toHaveLength(12);
	expect(new Set(s.map(e => e.dir)).size).toBe(12);
	const first = (task: string, repeat: number) => s.find(e => e.task === task && e.repeat === repeat && e.position === 1)!.arm;
	expect([first("t0", 1), first("t1", 1), first("t2", 1)]).toEqual(["minimal", "rewrite", "minimal"]);
	expect(first("t0", 2)).not.toBe(first("t0", 1));
	// Over the whole schedule each arm goes first equally often.
	expect(s.filter(e => e.position === 1 && e.arm === "rewrite")).toHaveLength(3);
	expect(() => parseArms(["bad"])).toThrow();
	expect(() => parseArms(["x-r1=a.json"])).toThrow();
});
