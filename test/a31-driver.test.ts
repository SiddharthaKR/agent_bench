import { describe, expect, it } from "vitest";
import { exceptionLines, scoreTrial, summarize } from "../evals/a31/driver.ts";
import { readFileSync } from "node:fs";

describe("A3.1 driver", () => {
	it("passes exceptions and tracebacks to the author but not fault-dependent lines", () => {
		const diag = ["cocotb test t raised: Test failed", "Traceback (most recent call last):", "TypeError: t() takes 0 positional arguments but 1 was given", "AssertionError: CORE.WRAP: t=5ns", "DETAIL CORE.WRAP t=5ns", "CHECK CORE.WRAP FAIL evals=3"].join("\n");
		const out = exceptionLines(diag);
		expect(out).toContain("TypeError");
		expect(out).toContain("raised");
		expect(out).not.toMatch(/AssertionError|DETAIL|CHECK/);
		expect(exceptionLines("x\n".repeat(50) + "Error: " + "y".repeat(2000)).length).toBeLessThanOrEqual(700);
	});
	it("shows both arms the structure rule without design checks", () => {
		const src = readFileSync(new URL("../evals/a31/driver.ts", import.meta.url), "utf8");
		expect(src).toContain("@cocotb.test()\nasync def test_name(dut):");
		expect(src).toContain("Never declare, copy or redeclare the module led_pattern");
		expect(src).not.toMatch(/a31-private|judge_tb|faults\.json/);
	});
	it("scores unusable benches as zero and splits repair passes by usability", () => {
		const good = scoreTrial({ bench: { runnable: true, acceptsGood: true, faultsDetected: ["div_plus1", "wrap_to_one"], raceSuspect: true }, rtl: { pass: true } });
		const bad = scoreTrial({ bench: { runnable: true, acceptsGood: false, faultsDetected: ["a", "b", "c"], raceSuspect: true }, rtl: { pass: true } });
		expect(good).toMatchObject({ usableBench: true, faultsCaught: 2, faultsCaughtExclOverlap: 1, raceSuspect: true });
		expect(bad).toMatchObject({ usableBench: false, faultsCaught: 0, raceSuspect: null });
		const s = summarize([{ arm: "sv", score: good }, { arm: "sv", score: bad }, { arm: "cocotb", score: bad }]) as Record<string, Record<string, unknown>>;
		expect(s.sv).toMatchObject({ trials: 2, usable: 1, faultsCaught: 2, repairPassOverall: 2, repairPassUsableBench: "1/1", repairPassUnusableBench: "1/1" });
		expect(s.cocotb).toMatchObject({ usable: 0, repairPassUsableBench: "0/0" });
	});
});

import { compileFeedback } from "../evals/a31/driver.ts";
describe("A3.1 SV compile feedback", () => {
	it("gives the first two error lines and the quoted source line, without paths", () => {
		const src = ["module led_pattern_tb;", "  task t;", "    checks++;", "    logic [3:0] expected;", "  endtask", "endmodule"].join("\n");
		const out = "C:\\work\\a\\bench.sv:4: syntax error\nC:\\work\\a\\bench.sv:4: error: malformed statement\nC:\\work\\a\\bench.sv:5: error: third\nElaboration failed";
		const fb = compileFeedback(out, src);
		expect(fb).toContain("bench.sv:4: syntax error");
		expect(fb).toContain("malformed statement");
		expect(fb).not.toContain("third");
		expect(fb).toContain("logic [3:0] expected;");
		expect(fb).not.toContain("C:\\work");
	});
});
