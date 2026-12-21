import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LoopGuard } from "../src/guard.ts";
import { realExec } from "../src/tools/exec.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { classifyFailure, FailureDebugger, fingerprintSimFailure, PassHistory } from "../src/debug-failure.ts";
import type { ToolContext, ToolOutput } from "../src/types.ts";

const IVERILOG = "C:/iverilog/bin";
const haveIcarus = existsSync(`${IVERILOG}/iverilog.exe`) || process.platform !== "win32";
const bin = (name: string) => existsSync(`${IVERILOG}/${name}.exe`) ? `${IVERILOG}/${name}.exe` : name;
const fixtures = path.join(import.meta.dirname, "fixtures", "debug");

let ws: string;
beforeEach(async () => { ws = await fs.mkdtemp(path.join(os.tmpdir(), "debug-failure-")); });
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

async function stage(dut: string, bench: string): Promise<void> {
	await fs.copyFile(path.join(fixtures, dut), path.join(ws, "counter.v"));
	await fs.copyFile(path.join(fixtures, bench), path.join(ws, "tb_counter.v"));
}
function simulate(): Promise<ToolOutput> {
	const ctx = { workspace: ws, exec: realExec, commands: { compile: [bin("iverilog"), "-g2012", "-o", "{out}", "{files}"], simulate: [bin("vvp"), "{out}"] } } as unknown as ToolContext;
	return runSim.run({ files: "counter.v tb_counter.v" }, ctx);
}

describe.skipIf(!haveIcarus)("D4 fixtures with real Icarus", () => {
	it("faulty DUT with a correct bench: fingerprint, waveform and rtl-defect", async () => {
		await stage("counter_bug.v", "tb_counter.v");
		const out = await simulate();
		expect(out.ok).toBe(false);
		const fp = fingerprintSimFailure(out.text, ["counter.v"])!;
		expect(fp).toMatchObject({ check: "check_count_3", time: "36000", expected: "3", observed: "4", files: ["counter.v"] });
		const debug = new FailureDebugger();
		const reply = await debug.afterSim({ workspace: ws, files: ["counter.v", "tb_counter.v"], ok: false, status: "failed", text: out.text, turn: 1, startedAt: (out as { simOutcome?: { startedAt?: number } }).simOutcome?.startedAt, runReference: async () => true });
		expect(reply.text).toContain("VCD trace near time 36000");
		expect(reply.text).toContain("rtl-defect");
		expect(reply.text.length).toBeLessThan(2500);
	});

	it("correct DUT with a bench that contradicts its own spec: bench-defect, bench is never to be edited", async () => {
		await stage("counter_ok.v", "tb_counter_bad.v");
		const out = await simulate();
		expect(out.ok).toBe(false);
		const fp = fingerprintSimFailure(out.text, [])!;
		const bench = await fs.readFile(path.join(ws, "tb_counter.v"), "utf8");
		const verdict = classifyFailure({ status: "failed", output: out.text, fingerprint: fp, benchFiles: ["tb_counter.v"], benchText: { "tb_counter.v": bench } });
		expect(verdict.kind).toBe("bench-defect");
		expect(verdict.evidence).toMatch(/spec/i);
		expect(verdict.advice).toMatch(/do not edit/i);
	});

	// REL3-C1: a waveform is evidence only for the simulation that wrote it.
	it("never attaches an earlier run's waveform to a later failure", async () => {
		await stage("counter_bug.v", "tb_counter.v");
		const first = await simulate();
		const debug = new FailureDebugger();
		expect((await debug.afterSim({ workspace: ws, files: ["counter.v", "tb_counter.v"], ok: false, status: "failed", text: first.text, turn: 1, startedAt: Date.now() - 60_000 })).text).toContain("VCD trace near time 36000");
		// The same failure again, from a bench that still names the dump file but no longer writes it.
		const bench = path.join(ws, "tb_counter.v");
		await fs.writeFile(bench, (await fs.readFile(bench, "utf8")).replace(/\$dumpvars[^;]*;/g, ""));
		await new Promise((resolve) => setTimeout(resolve, 50));
		const startedAt = Date.now();
		const second = await simulate();
		expect(second.ok).toBe(false);
		const reply = await debug.afterSim({ workspace: ws, files: ["counter.v", "tb_counter.v"], ok: false, status: "failed", text: second.text, turn: 2, startedAt });
		expect(reply.text).not.toContain("VCD trace");
	});

	it("the same failure without evidence stays unknown", async () => {
		await stage("counter_bug.v", "tb_counter.v");
		const out = await simulate();
		const fp = fingerprintSimFailure(out.text, [])!;
		const bench = (await fs.readFile(path.join(ws, "tb_counter.v"), "utf8")).replace(/^\/\/ spec:.*$/gm, "");
		expect(classifyFailure({ status: "failed", output: out.text, fingerprint: fp, benchFiles: ["tb_counter.v"], benchText: { "tb_counter.v": bench } }).kind).toBe("unknown");
	});
});

describe("failure fingerprint and guard", () => {
	const fail = (time: string, extra = "") => `Simulation failed: 1 failure lines, 2 pass lines.\nFAIL check_count_3 time=${time} expected=3 got=4${extra}`;
	it("ignores log noise, temp paths and timestamps", () => {
		const a = fingerprintSimFailure(fail("36000", " (C:\\Temp\\run-1\\a.v:12)"), ["a.v"])!;
		const b = fingerprintSimFailure(fail("36000", " (C:\\Temp\\run-2\\a.v:40)"), ["a.v", "b.v"])!;
		expect(a).toMatchObject({ check: "check_count_3", time: "36000", expected: "3", observed: "4" });
		expect(b.files).toEqual(["a.v", "b.v"]);
	});
	it("stops on the third identical fingerprint across edits even when the text differs", () => {
		const guard = new LoopGuard();
		const fp = (t: string, rev: string) => ({ fp: fingerprintSimFailure(fail("36000", t), [])!, rev });
		expect(guard.noteFailure(fp("", "r1").fp, "r1")).toBeUndefined();
		expect(guard.noteFailure(fp(" x", "r2").fp, "r2")).toBeUndefined();
		const third = guard.noteFailure(fp(" yy", "r3").fp, "r3");
		expect(third).toMatch(/3 times across 3 edits/);
		expect(third).toContain("check_count_3");
		expect(third).toMatch(/do not rewrite/i);
	});
	it("resets on a changed check, a pass or a different mismatch", () => {
		const guard = new LoopGuard();
		const a = fingerprintSimFailure(fail("36000"), [])!;
		guard.noteFailure(a, "r1"); guard.noteFailure(a, "r2");
		expect(guard.noteFailure(fingerprintSimFailure(fail("46000"), [])!, "r3")).toBeUndefined();
		guard.noteFailure(a, "r4"); guard.noteFailure(a, "r5");
		guard.noteFailure(undefined, "r6", true);
		expect(guard.noteFailure(a, "r7")).toBeUndefined();
	});
});

describe("classification from evidence only", () => {
	const base = { status: "failed" as const, output: "", benchFiles: ["tb_x.v"], benchText: {} };
	it("a compile error located in the bench is a bench defect; in the design it is an RTL defect", () => {
		expect(classifyFailure({ ...base, status: "compile-error", output: "tb_x.v:7: syntax error" }).kind).toBe("bench-defect");
		expect(classifyFailure({ ...base, status: "compile-error", output: "dut.v:7: syntax error" }).kind).toBe("rtl-defect");
		expect(classifyFailure({ ...base, status: "compile-error", output: "syntax error" }).kind).toBe("unknown");
	});
	it("a bench that fails the known-good reference is a bench defect; one the reference passes points at the RTL", () => {
		expect(classifyFailure({ ...base, reference: "fails" as const }).kind).toBe("bench-defect");
		expect(classifyFailure({ ...base, reference: "passes" as const }).kind).toBe("rtl-defect");
	});
	it("a compile error in an unprotected bench says to fix it without changing expected values; protected keeps do-not-edit", () => {
		const c = { ...base, status: "compile-error" as const, output: "tb_x.v:7: syntax error" };
		const open = classifyFailure(c).advice;
		expect(open).toMatch(/fix only the testbench/i);
		expect(open).toMatch(/without changing (?:its )?expected values/i);
		expect(open).not.toMatch(/do not edit the bench/i);
		expect(classifyFailure({ ...c, protectedFiles: ["tb_x.v"] }).advice).toMatch(/do not edit/i);
	});
	it("a protected bench is named as protected", () => {
		expect(classifyFailure({ ...base, reference: "fails" as const, protectedFiles: ["tb_x.v"] }).advice).toMatch(/protected/i);
	});
	it("defaults to unknown without evidence", () => {
		expect(classifyFailure(base).kind).toBe("unknown");
	});
});

describe("fingerprint of chat bench forms", () => {
	it.each([
		["FAIL Count_Up_3 got 4 wanted 3", "Count_Up_3", "3", "4"],
		["FAIL count_x got=4 want=3", "count_x", "3", "4"],
		["FAIL count_y exp 3 act 4", "count_y", "3", "4"],
		["FAIL count_z expected 3 got 4", "count_z", "3", "4"],
	])("%s", (line, check, expected, observed) => {
		expect(fingerprintSimFailure(line, [])).toMatchObject({ check, expected, observed });
	});
	it("PASS lines and prose with the words give no values", () => {
		expect(fingerprintSimFailure("PASS got 4 wanted 3\nFAIL boom", [])).not.toHaveProperty("expected");
		expect(fingerprintSimFailure("FAIL x the actress expects more", [])).not.toHaveProperty("observed");
	});
});

describe("preserve working designs", () => {
	it("reports a regression naming the last passing checkpoint", () => {
		const history = new PassHistory();
		expect(history.note("sim a.v t.v", true, 2)).toBeUndefined();
		expect(history.note("sim a.v t.v", true, 4)).toBeUndefined();
		const msg = history.note("sim a.v t.v", false, 6)!;
		expect(msg).toMatch(/Regression/);
		expect(msg).toContain("turn 4");
		expect(msg).toMatch(/restore/i);
		expect(history.note("sim other.v t.v", false, 7)).toBeUndefined();
	});
	it("does not report when the check never passed or was already reported", () => {
		const history = new PassHistory();
		expect(history.note("k", false, 1)).toBeUndefined();
		history.note("k", true, 2);
		expect(history.note("k", false, 3)).toBeDefined();
		expect(history.note("k", false, 4)).toBeUndefined();
	});
});
