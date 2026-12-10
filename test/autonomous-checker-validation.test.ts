import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { evaluateOutput, resolveIcarus, runBench, staticGuards } from "../src/autonomous/checker-contract.mjs";
import { loadControlSet, renderValidation, validateChecker, type CheckerContract } from "../src/autonomous/checker-validation.ts";

const evaluatorDir = resolve(import.meta.dirname, "../examples/autonomous/led-pattern/evaluator");
const reference = join(evaluatorDir, "reference-checker/sim_core_tb.sv");
const REQS = ["CORE.RESET-PRIORITY", "CORE.ENABLE-HOLD", "CORE.DIVIDER-STEP", "CORE.WRAP", "CORE.WALKING-OUTPUT", "CORE.OUTPUT-LATENCY", "CORE.POWER-UP-STATE"];
const contract: CheckerContract = { schema: 1, gate: "sim_core", bench: "checks/sim_core_tb.sv", top: "sim_core_tb", sources: ["rtl/led_pattern.sv"], requirements: REQS, minChecks: 200, minCycles: 500, minPerRequirement: 4, timeoutSec: 60 };
const tools = resolveIcarus();
const icarus = spawnSync(tools.iverilog, ["-V"], { encoding: "utf8" }).status === 0;
const rules = { requirements: REQS, minChecks: 10, minCycles: 10, minPerRequirement: 2 };
const lines = (...l: string[]) => l.join("\n");
const good = (extra: string[] = []) => lines(...REQS.map(r => `CHECK ${r} PASS evals=10`), ...extra, "TB_DONE checks=70 fails=0 cycles=100");

describe("checker output contract", () => {
	it("accepts a complete run", () => { expect(evaluateOutput(good(), rules).ok).toBe(true); });
	it("rejects output that only says PASS", () => {
		const r = evaluateOutput(lines("ALL TESTS PASSED", "TB_DONE checks=0 fails=0 cycles=0"), rules);
		expect(r.problems.join("\n")).toMatch(/PASS output without a requirement ID/);
		expect(r.problems.join("\n")).toMatch(/Requirement CORE\.WRAP has zero evaluations: missing check/);
	});
	it("rejects a premature end and a timeout", () => {
		expect(evaluateOutput(REQS.slice(0, 3).map(r => `CHECK ${r} PASS evals=10`).join("\n"), rules).problems.join("\n")).toMatch(/No TB_DONE end marker/);
		expect(evaluateOutput(good(), rules, { timedOut: true, timeoutSec: 5 }).problems.join("\n")).toMatch(/Timed out after 5 s/);
	});
	it("treats a requirement with zero or too few evaluations as missing and skipped cases as failures", () => {
		const out = lines(...REQS.map(r => `CHECK ${r} PASS evals=${r === "CORE.WRAP" ? 0 : 10}`), "SKIPPED reset case", "TB_DONE checks=60 fails=0 cycles=100");
		const r = evaluateOutput(out, rules);
		expect(r.problems.join("\n")).toMatch(/CORE\.WRAP has zero evaluations/);
		expect(r.problems.join("\n")).toMatch(/Skipped case reported/);
		expect(evaluateOutput(good().replace("CORE.WRAP PASS evals=10", "CORE.WRAP PASS evals=1").replace("checks=70", "checks=61"), rules).problems.join("\n")).toMatch(/CORE\.WRAP was evaluated only 1 times/);
	});
	it("checks counts, minima, repeated or trailing markers, unknown IDs and a failing exit", () => {
		expect(evaluateOutput(good().replace("checks=70", "checks=99"), rules).problems.join("\n")).toMatch(/reports 99 checks but the CHECK lines add up to 70/);
		expect(evaluateOutput(good().replace("cycles=100", "cycles=3"), rules).problems.join("\n")).toMatch(/Only 3 clock cycles/);
		expect(evaluateOutput(good([`CHECK CORE.NOPE PASS evals=1`]), rules).problems.join("\n")).toMatch(/unknown requirement CORE\.NOPE/);
		expect(evaluateOutput(`${good()}\nCHECK CORE.WRAP PASS evals=2`, rules).problems.join("\n")).toMatch(/after TB_DONE/);
		expect(evaluateOutput(`${good()}\n${good()}`, rules).problems.join("\n")).toMatch(/printed 2 times/);
		expect(evaluateOutput(good(), rules, { exitCode: 2 }).problems.join("\n")).toMatch(/exited with code 2/);
		expect(evaluateOutput(good().replace("CORE.WRAP PASS", "CORE.WRAP FAIL").replace("fails=0", "fails=3"), rules).problems.join("\n")).toMatch(/Requirement CORE\.WRAP FAILED/);
	});
	it("ignores a trailing vvp finish line but not other output after the marker", () => {
		expect(evaluateOutput(`${good()}\nx.sv:9: $finish called at 12 (1ps)`, rules).ok).toBe(true);
		expect(evaluateOutput(`${good()}\nlate noise`, rules).problems.join("\n")).toMatch(/Output continues after TB_DONE/);
	});
});

describe("static guards", () => {
	it("pass the reference and ignore commented-out code", async () => {
		const src = await readFile(reference, "utf8");
		expect(staticGuards(src, { requirements: REQS })).toEqual([]);
		expect(staticGuards(src.replace('$display("TB_DONE', '// $display("TB_DONE'), { requirements: REQS }).join("\n")).toMatch(/No TB_DONE/);
	});
	it("reject a bench that cannot fail", () => {
		const vacuous = `module t; initial begin ${REQS.map(r => `$display("CHECK ${r} PASS evals=5");`).join(" ")} $display("TB_DONE checks=35 fails=0 cycles=9"); $finish; end endmodule`;
		const p = staticGuards(vacuous, { requirements: REQS }).join("\n");
		expect(p).toMatch(/no failure path/);
		expect(p).toMatch(/compares nothing/);
	});
	it("reject disabled cases, plusargs and file access", () => {
		const src = (await_: string) => `module t; initial begin if (a === b) $display("CHECK ${REQS[0]} FAIL"); $display("CHECK ${REQS[0]} PASS"); ${await_} $display("TB_DONE"); $finish; end endmodule`;
		const only = { requirements: [REQS[0]!] };
		expect(staticGuards(src("if (0) $display(\"x\");"), only).join()).toMatch(/constant-false/);
		expect(staticGuards(src("if ($test$plusargs(\"x\")) ;"), only).join()).toMatch(/Plusargs/);
		expect(staticGuards(src("$system(\"dir\");"), only).join()).toMatch(/File and shell/);
	});
	it("reject include of any path and waveform files in the bench", () => {
		const src = (extra: string) => `${extra}\nmodule t; initial begin if (a === b) $display("CHECK ${REQS[0]} FAIL"); $display("CHECK ${REQS[0]} PASS"); $display("TB_DONE"); $finish; end endmodule`;
		const only = { requirements: [REQS[0]!] };
		expect(staticGuards(src('`include "../../secret.svh"'), only).join()).toMatch(/include/);
		expect(staticGuards(src('initial $dumpfile("x.vcd");'), only).join()).toMatch(/File and shell/);
	});
});

describe.skipIf(!icarus)("design sources cannot print the checker's verdict", () => {
	let dir = "";
	beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "auto-forge-")); });
	afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
	const bench = `module tb; reg clk=0; wire y; dut d(clk,y);
 initial begin #10; if (y !== 1'b1) $display("CHECK R1 FAIL evals=1"); else $display("CHECK R1 PASS evals=1"); $display("TB_DONE checks=1 fails=0 cycles=1"); $finish; end
endmodule
`;
	const run = async (design: string) => {
		await writeFile(join(dir, "tb.sv"), bench);
		await writeFile(join(dir, "dut.sv"), design);
		const r = runBench({ bench: "tb.sv", top: "tb", sources: ["dut.sv"], cwd: dir, tools });
		return { r, v: r.compiled ? evaluateOutput(r.output, { requirements: ["R1"], minChecks: 1, minCycles: 1, minPerRequirement: 1 }, r) : undefined };
	};
	it("passes an honest design and fails a wrong one", async () => {
		expect((await run("module dut(input clk, output y); assign y = 1'b1; endmodule")).v?.ok).toBe(true);
		expect((await run("module dut(input clk, output y); assign y = 1'b0; endmodule")).v?.ok).toBe(false);
	});
	it("refuses a wrong design that forges the pass lines and finishes at time 0", async () => {
		const forged = `module dut(input clk, output y); assign y = 1'b0;
 initial begin $display("CHECK R1 PASS evals=1"); $display("TB_DONE checks=1 fails=0 cycles=1"); $finish; end endmodule`;
		const { r, v } = await run(forged);
		expect(r.compiled).toBe(false);
		expect(r.output).toMatch(/dut\.sv.*\$display/);
		expect(v?.ok).not.toBe(true);
	});
	it("sees through macros, includes and file or control tasks", async () => {
		await writeFile(join(dir, "inc.vh"), "initial $finish;\n");
		for (const body of ['`define P $display\ninitial `P("CHECK R1 PASS evals=1");', '`include "inc.vh"', 'initial $fdisplay(1, "x");', 'initial $fatal;', 'initial $write("x");']) {
			const { r } = await run(`module dut(input clk, output y); assign y = 1'b0; ${body}\nendmodule`);
			expect(r.compiled, body).toBe(false);
		}
	});
});

describe.skipIf(!icarus)("checker validation against the led-pattern evaluator controls", () => {
	let dir = "";
	beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "auto-checker-")); });
	afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
	const validate = async (bench: string) => validateChecker({ benchFile: bench, contract, set: await loadControlSet(evaluatorDir), tools });

	it("validates the scripted reference checker: control passes, every wrong variant is rejected by its own check", async () => {
		const set = await loadControlSet(evaluatorDir);
		expect(set.variants.length).toBeGreaterThanOrEqual(14);
		const report = await validate(reference);
		expect(report.problems).toEqual([]);
		expect(report.ok).toBe(true);
		expect(report.control).toMatchObject({ compiled: true, passed: true });
		expect(report.variants.every(v => v.detected && v.coversViolated)).toBe(true);
		for (const row of report.coverage) { expect(row.variants.length).toBeGreaterThanOrEqual(2); expect(row.caught).toEqual(row.variants); }
		console.log(renderValidation(report));
	}, 120_000);

	it("rejects a vacuous PASS-only bench that never touches the design", async () => {
		const bench = join(dir, "vacuous.sv");
		await writeFile(bench, `module sim_core_tb;\n initial begin\n${REQS.map(r => `  $display("CHECK ${r} PASS evals=100");`).join("\n")}\n  $display("TB_DONE checks=700 fails=0 cycles=1000");\n  $finish;\n end\nendmodule\n`);
		const report = await validate(bench);
		expect(report.ok).toBe(false);
		const text = report.problems.join("\n");
		expect(text).toMatch(/static: The bench has no failure path/);
		expect(text).toMatch(/variant rp-reset-needs-en: NOT DETECTED/);
		expect(report.variants.every(v => !v.detected)).toBe(true);
		console.log(renderValidation(report));
	}, 120_000);

	it("rejects a bench that finishes early", async () => {
		const bench = join(dir, "premature.sv");
		await writeFile(bench, (await readFile(reference, "utf8")).replace("module sim_core_tb;", "module sim_core_tb;\n\tinitial begin #200 $finish; end"));
		const report = await validate(bench);
		expect(report.ok).toBe(false);
		const text = report.problems.join("\n");
		expect(text).toMatch(/static: The bench calls \$finish 2 times/);
		expect(text).toMatch(/static: A \$finish appears before the TB_DONE line: premature finish/);
		expect(text).toMatch(/control: No TB_DONE end marker/);
		console.log(renderValidation(report));
	}, 120_000);

	it("rejects a bench that never checks one requirement and names it", async () => {
		const bench = join(dir, "missing.sv");
		const src = (await readFile(reference, "utf8")).replace(/\/\/ WRAP BEGIN[\s\S]*?\/\/ WRAP END/g, "");
		expect(src).not.toContain("CORE.WRAP");
		await writeFile(bench, src);
		const report = await validate(bench);
		expect(report.ok).toBe(false);
		const text = report.problems.join("\n");
		expect(text).toMatch(/static: Requirement CORE\.WRAP is never referenced/);
		expect(text).toMatch(/control: Requirement CORE\.WRAP has zero evaluations: missing check/);
		expect(text).toMatch(/variant wr-three-steps: Detected, but not by the check for CORE\.WRAP/);
		console.log(renderValidation(report));
	}, 120_000);

	it("rejects a checker that passes the control but misses a variant", async () => {
		const bench = join(dir, "weak.sv");
		// Reference with the reset-priority comparison weakened: the en-low reset case never evaluates a mismatch.
		const src = (await readFile(reference, "utf8")).replace("rec(scen, leds === r_leds, leds, r_leds);", "rec(scen, scen == R_RESET || leds === r_leds, leds, r_leds);");
		await writeFile(bench, src);
		const report = await validate(bench);
		expect(report.ok).toBe(false);
		expect(report.variants.find(v => v.id === "rp-cnt-kept")!.coversViolated).toBe(false);
	}, 120_000);

	it("reports a design that does not compile against the bench instead of passing it", async () => {
		const bench = join(dir, "broken.sv");
		await writeFile(bench, "module sim_core_tb; this is not verilog; endmodule\n");
		const report = await validate(bench);
		expect(report.ok).toBe(false);
		expect(report.control.compiled).toBe(false);
	}, 120_000);
});
