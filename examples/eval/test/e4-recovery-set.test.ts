import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dedupe, harvest, iverilogAvailable, parseRawAnswer, recoveryFile, recoveryId, runPublic, select, verify, writeSet, hashText, type Layout } from "../scripts/e4_make_recovery_set.ts";
import { buildSchedule, discoverTasks, parseArms, projectMode, trialArgs } from "../scripts/e1_paired.mjs";
import { validateWorkflow } from "../../../src/workflow.ts";

const evalRoot = path.resolve(import.meta.dirname, "..");
const REPRO = path.join(evalRoot, "fixtures", "rtl-debug", "checks", "factory-repro.mjs");
const haveIverilog = iverilogAvailable();
const needsTools = it.skipIf(!haveIverilog); // reason: iverilog is not installed or not on PATH (C:/iverilog/bin is tried), so no candidate can be classified

const FIXTURE = "module m(input a, output b);\n  assign b = a;\nendmodule\n";
const GOOD = "module m(input a, output b);\n  assign b = ~a;\nendmodule\n";
const STILL_BAD = "module m(input a, output b);\n  assign b = 1'b0; // attempt\nendmodule\n";
const NO_COMPILE = "module m(input a, output b);\n  assign b = ;\nendmodule\n";
const BENCH = `module public_repro;
  reg a; wire b; integer e = 0;
  m dut(.a(a), .b(b));
  initial begin
    a = 0; #1; if (b !== 1) e = e + 1;
    a = 1; #1; if (b !== 0) e = e + 1;
    if (e) $fatal(1, "%0d mismatches", e);
    $display("PASS"); $finish;
  end
endmodule
`;
const JUDGE_SENTINEL = "PRIVATE-JUDGE-SENTINEL";
const REFERENCE_SENTINEL = "PRIVATE-REFERENCE-SENTINEL";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "e4-set-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const frozen = (): Layout => ({ tasksRoot: path.join(root, "tasks", "rtl-debug"), fixtureRoot: path.join(root, "fixtures", "rtl-debug") });
const out = (): Layout => ({ tasksRoot: path.join(root, "tasks", "rtl-recovery"), fixtureRoot: path.join(root, "fixtures", "rtl-recovery") });
const put = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };

function setupFrozen() {
	const f = frozen();
	put(path.join(f.fixtureRoot, "rtl/m.sv"), FIXTURE);
	put(path.join(f.fixtureRoot, "checks/m.sv"), BENCH);
	put(path.join(f.fixtureRoot, "checks/factory-repro.mjs"), readFileSync(REPRO, "utf8"));
	put(path.join(f.fixtureRoot, "project.json"), '{"commands":{"regression":"node checks/factory-repro.mjs"}}');
	put(path.join(f.fixtureRoot, "factory/goal.json"), "{}");
	put(path.join(f.tasksRoot, "t1/task.json"), JSON.stringify({ project: "rtl-debug", split: "dev", files: ["rtl/m.sv"], supportFiles: ["project.json", "factory/goal.json", "checks/factory-repro.mjs", "checks/m.sv"], publicCheck: "checks/factory-repro.mjs", check: { kind: "icarus", file: "tb.sv" }, seconds: 300 }));
	put(path.join(f.tasksRoot, "t1/task.md"), "`rtl/m.sv` should invert a. Repair the design.\n");
	put(path.join(f.tasksRoot, "t1/check/tb.sv"), `// ${JUDGE_SENTINEL}\nmodule tb; endmodule\n`);
	put(path.join(f.tasksRoot, "t1/check/reference/edits.json"), `["${REFERENCE_SENTINEL}"]`);
}

function trial(arm: string, repeat: number, files: { work?: string; edit?: string; reply?: string }) {
	put(path.join(root, "runs", `${arm}-r${repeat}`, "DONE"), "{}");
	const dir = path.join(root, "runs", `${arm}-r${repeat}`, "rtl-debug", "t1");
	put(path.join(dir, "result.json"), JSON.stringify({ pass: false, verdict: "FAIL" }));
	if (files.work !== undefined) put(path.join(dir, "work/rtl/m.sv"), files.work);
	if (files.reply !== undefined) put(path.join(dir, "traces/reply.txt"), files.reply);
	if (files.edit !== undefined) {
		const events = [
			{ type: "tool_call", tool: "write_file", args: { path: "rtl/m.sv" }, content: files.edit },
			{ type: "tool_result", tool: "write_file", ok: true, text: "written" },
		];
		put(path.join(dir, "factory-runtime/20261210-000000-fpga/trace.jsonl"), events.map(e => JSON.stringify(e)).join("\n") + "\n");
	}
}
const src = () => ({ runs: path.join(root, "runs"), arms: ["on", "raw", "cheap"], repeats: 3, fixtureRoot: frozen().fixtureRoot, tasksRoot: path.join(root, "tasks"), project: "rtl-debug" });

describe("recovery set generator", () => {
	needsTools("keeps only compile-OK public-failing candidates and dedupes by content hash", () => {
		setupFrozen();
		trial("on", 1, { edit: GOOD });                              // passes the public reproducer: not a failure
		trial("on", 2, { edit: STILL_BAD });                         // kept
		trial("raw", 1, { work: NO_COMPILE });                       // does not compile
		trial("raw", 2, { work: STILL_BAD.replace("\n", "\r\n") });  // same content as on-r2 up to line endings
		trial("raw", 3, { work: FIXTURE });                          // unchanged fixture: not an attempt
		trial("cheap", 1, { reply: "```json\n" + JSON.stringify({ "rtl/m.sv": GOOD }) + "\n```" }); // passes: not a failure
		const { candidates, skipped } = harvest(src());
		expect(candidates.map(c => `${c.from.arm}-r${c.from.repeat}`).sort()).toEqual(["cheap-r1", "on-r1", "on-r2", "raw-r1", "raw-r2"]);
		expect(skipped["identical to the starting fixture"]).toBe(1);
		const unique = dedupe(candidates);
		expect(unique).toHaveLength(3); // on-r2 with raw-r2, and on-r1 with cheap-r1, merge
		const merged = unique.find(u => u.hash === hashText(STILL_BAD))!;
		expect([merged.first.arm, merged.alsoFrom.map(a => a.arm)]).toEqual(["on", ["raw"]]);
		const { kept, rejected } = verify(unique, src());
		expect(kept.map(k => k.hash)).toEqual([hashText(STILL_BAD)]);
		expect(rejected.map(r => r.why).sort()).toEqual(["compile-error", "pass"]);
	});

	needsTools("writes a project whose files fail the public reproducer, with no reference and no judge text in task.md", () => {
		setupFrozen();
		trial("on", 1, { edit: STILL_BAD });
		const { kept } = verify(dedupe(harvest(src()).candidates), src());
		const manifest = writeSet({ layout: out(), frozen: frozen(), project: "rtl-recovery", source: "runs", perTask: 2, selected: kept });
		const [entry] = manifest.entries;
		expect(entry!.id).toBe(recoveryId("t1", hashText(STILL_BAD)));
		expect(entry!.provenance).toMatchObject({ arm: "on", repeat: 1, attempt: 1, kind: "factory-first-attempt" });
		const dir = path.join(out().tasksRoot, entry!.id);
		const task = JSON.parse(readFileSync(path.join(dir, "task.json"), "utf8"));
		expect(task.files).toEqual([entry!.file]);
		expect(task.supportFiles).toContain(`checks/${path.posix.basename(entry!.file)}`);
		const md = readFileSync(path.join(dir, "task.md"), "utf8");
		expect(md).toContain(entry!.file);
		expect(md).not.toContain("rtl/m.sv");
		expect(md).toMatch(/earlier attempt.*public reproducer still fails/);
		expect(md).not.toContain(JUDGE_SENTINEL);
		// The private judge is copied; the reference is not, anywhere.
		expect(readFileSync(path.join(dir, "check/tb.sv"), "utf8")).toContain(JUDGE_SENTINEL);
		const walk = (d: string): string[] => readdirSync(d).flatMap(n => { const p = path.join(d, n); return statSync(p).isDirectory() ? [p, ...walk(p)] : [p]; });
		for (const p of [...walk(out().tasksRoot), ...walk(out().fixtureRoot)]) {
			expect(path.basename(p)).not.toBe("reference");
			if (statSync(p).isFile()) expect(readFileSync(p, "utf8")).not.toContain(REFERENCE_SENTINEL);
		}
		// The written starting RTL still fails the public reproducer from the written fixtures.
		const name = path.posix.basename(entry!.file);
		const o = out().fixtureRoot;
		expect(runPublic(path.join(o, "checks/factory-repro.mjs"), path.join(o, "checks", name), name, readFileSync(path.join(o, entry!.file), "utf8")).kind).toBe("fail");
		// Writing again replaces the previous set instead of accumulating stale folders.
		writeSet({ layout: out(), frozen: frozen(), project: "rtl-recovery", source: "runs", perTask: 2, selected: [] });
		expect(existsSync(dir)).toBe(false);
		expect(existsSync(path.join(o, entry!.file))).toBe(false);
	});
});

it("prefers a different arm per pick and caps per task", () => {
	const v = (arm: string, repeat: number, hash: string) => ({ task: "t", file: "rtl/m.sv", text: "", hash, first: { arm, repeat, trial: "x", attempt: 1, kind: "raw-answer" as const }, alsoFrom: [], public: "fail" as const });
	const picked = select([v("raw", 1, "a"), v("raw", 2, "b"), v("on", 3, "c"), v("on", 1, "d")], 2, ["on", "raw", "cheap", "off"]);
	expect(picked.map(p => p.first.arm)).toEqual(["on", "raw"]);
	expect(select([v("raw", 1, "a"), v("raw", 2, "b")], 5, ["on", "raw"])).toHaveLength(2);
	expect(recoveryFile("rtl/d2_fsm_lock.sv", "abcdef0123456789")).toBe("rtl/d2_fsm_lock_rabcdef01.sv");
});

it("reads a raw answer the way the evaluator does", () => {
	expect(parseRawAnswer(JSON.stringify({ "rtl/m.sv": "x" }), "rtl/m.sv")).toBe("x");
	expect(parseRawAnswer("not json", "rtl/m.sv")).toBeUndefined();
	expect(parseRawAnswer(JSON.stringify({ "other.sv": "x" }), "rtl/m.sv")).toBeUndefined();
});

describe("paired driver arms", () => {
	it("parses name=workflow@checkout and rejects malformed or duplicate arms", () => {
		expect(parseArms(["a=wf.json", "b=examples/eval/workflows/x.json@C:/work/tree-old"])).toEqual([
			{ name: "a", workflow: "wf.json" }, { name: "b", workflow: "examples/eval/workflows/x.json", dir: "C:/work/tree-old" }]);
		expect(() => parseArms(["a=wf.json@"])).toThrow();
		expect(() => parseArms(["a=@C:/x"])).toThrow();
		expect(() => parseArms(["a=x.json", "a=y.json"])).toThrow(/unique/);
	});

	it("rotates three arms so each goes first equally often", () => {
		const arms = parseArms(["a=a.json", "b=b.json", "c=c.json"]);
		const s = buildSchedule(["t0", "t1", "t2"], arms, 1);
		expect(s).toHaveLength(9);
		expect(s.filter(e => e.position === 1).map(e => e.arm).sort()).toEqual(["a", "b", "c"]);
		expect(() => buildSchedule(["t0"], parseArms(["a=a.json"]), 1)).toThrow();
	});

	it("discovers recovery tasks by their rec- prefix", () => {
		for (const d of ["rec-x-1", "rec-y-2", "manifest-dir"]) mkdirSync(path.join(root, "examples/eval/tasks/rtl-recovery", d), { recursive: true });
		put(path.join(root, "examples/eval/tasks/rtl-recovery/manifest.json"), "{}");
		expect(discoverTasks(root, "rtl-recovery")).toEqual(["rec-x-1", "rec-y-2"]);
		expect(() => discoverTasks(root, "nope")).toThrow();
	});

	it("runs a checkout that does not know rtl-recovery through rtl-debug with the recovery fixtures", () => {
		const old = path.join(root, "old"), fresh = path.join(root, "fresh");
		put(path.join(old, "examples/eval/scripts/project_tasks.ts"), "const sources = ['rtl-debug'];");
		put(path.join(fresh, "examples/eval/scripts/project_tasks.ts"), "const re = /(rtl-debug|rtl-recovery)/;");
		expect(projectMode("rtl-recovery", old)).toBe("staged");
		expect(projectMode("rtl-recovery", fresh)).toBe("native");
		expect(projectMode("rtl-debug", old)).toBe("native");
		const opts = { server: "s", seconds: 75, out: path.join(root, "o"), project: "rtl-recovery" };
		const entry = { task: "rec-x-1", dir: "a-r1/rec-x-1" };
		const stagedArgs = trialArgs(opts, entry, { name: "a", workflow: "wf.json", dir: old });
		expect(stagedArgs).toContain("rtl-debug/rec-x-1");
		expect(stagedArgs.join(" ")).toMatch(/--source rtl-debug=.*fixtures[\\/]rtl-recovery/);
		expect(stagedArgs).toContain(path.join(old, "examples/eval/scripts/project_tasks.ts"));
		expect(stagedArgs).toContain(path.resolve(old, "wf.json"));
		const nativeArgs = trialArgs(opts, entry, { name: "b", workflow: "wf.json", dir: fresh });
		expect(nativeArgs).toContain("rtl-recovery/rec-x-1");
		expect(nativeArgs.join(" ")).toMatch(/--source rtl-recovery=/);
		expect(trialArgs({ ...opts, project: "rtl-debug" }, { task: "d2-x", dir: "d" }, { name: "c", workflow: "wf.json" })).not.toContain("--source");
	});
});

it("the repair-only recovery workflow is valid and keeps cheap-first's check-then-repair shape", () => {
	const wf = JSON.parse(readFileSync(path.join(evalRoot, "workflows/recovery-repair-only.json"), "utf8"));
	expect(validateWorkflow(wf, ["local12"])).toEqual([]);
	expect(wf.steps.map((s: { id: string; type: string }) => `${s.id}:${s.type}`)).toEqual(["check:command", "repair:agent"]);
	expect(wf.steps[0].onFail.goTo).toBe("repair");
	expect(wf.steps.some((s: { type: string }) => s.type === "raw" || s.type === "judge")).toBe(false);
});
