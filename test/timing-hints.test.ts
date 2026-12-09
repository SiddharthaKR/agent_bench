import { describe, expect, it } from "vitest";
import { parseMismatches, timingHint, timingVerdict } from "../src/error-library/timing.ts";
import { commandSimHints } from "../src/tools/sim_hints.ts";

const rows = (pairs: [number | string, number | string][], signal = "q") => pairs.map(([exp, got], i) => `time ${85 + i * 10} ns: ${signal} expected ${exp}, got ${got}`);

describe("parseMismatches", () => {
	it("reads the common bench formats with optional time and signal", () => {
		const found = parseMismatches([
			"ERROR: tb.sv:9: time 85 ns: count expected 1, got 0 (button=1)",
			"Mismatch @ 120 q expected 4'h5 got 4'h4",
			"t=130 exp=7 got=6",
			"FAIL a got 12 wanted 22",
			"at 150ns out expected 0x0A but got 0x0b",
			"expected 3, got 3",
		]);
		expect(found).toEqual([
			{ expected: "1", got: "0", signal: "count", time: 85 },
			{ expected: "5", got: "4", signal: "q", time: 120 },
			{ expected: "7", got: "6", signal: "", time: 130 },
			{ expected: "22", got: "12", signal: "a" },
			{ expected: "10", got: "11", signal: "out", time: 150 },
		]);
	});
});

describe("timingVerdict", () => {
	it("finds an output late by one and by two clocks", () => {
		expect(timingVerdict(rows([[1, 0], [2, 1], [3, 2], [4, 3]]))).toMatchObject({ kind: "late", cycles: 1 });
		expect(timingVerdict(rows([[1, 0], [2, 9], [3, 1], [4, 2], [5, 3]]))).toMatchObject({ kind: "late", cycles: 2 });
	});
	it("finds an output early by one clock", () => {
		expect(timingVerdict(rows([[1, 2], [2, 3], [3, 4], [4, 5]]))).toMatchObject({ kind: "early", cycles: 1 });
	});
	it("finds an output stuck at the reset value, also from a single zero", () => {
		expect(timingVerdict(rows([[1, 0], [1, 0], [2, 0]]))).toMatchObject({ kind: "stuck", value: "0", possibly: false });
		expect(timingVerdict(rows([[5, 0]]))).toMatchObject({ kind: "stuck", value: "0", possibly: true });
		expect(timingVerdict(rows([[5, 3]]))).toBeUndefined();
	});
	it("finds x or z, also from a single line", () => {
		expect(timingVerdict(["FAIL q expected 1, got x"])).toMatchObject({ kind: "x-after-reset" });
		expect(timingVerdict(rows([[1, "4'bxxxx"], [2, 5]]))).toMatchObject({ kind: "x-after-reset" });
		expect(timingVerdict(["q expected 15, got 0xff"])).toBeUndefined();
	});
	it("gives no verdict for unrelated mismatches", () => {
		expect(timingVerdict(rows([[1, 7], [2, 9], [3, 5], [4, 12], [5, 8]]))).toBeUndefined();
		expect(timingVerdict(rows([[1, 2], [2, 3]]))).toBeUndefined();
		expect(timingVerdict(["no values here", "ERROR something broke"])).toBeUndefined();
	});
	it("judges signals separately", () => {
		const mixed = [...rows([[1, 0], [2, 1], [3, 2]], "a"), ...rows([[9, 4]], "b")];
		expect(timingVerdict(mixed)).toMatchObject({ kind: "late", cycles: 1 });
	});
});

describe("hint text", () => {
	it("names the cycles and reuses the library wording", () => {
		expect(timingHint(rows([[1, 0], [2, 1], [3, 2]]))?.text).toContain("late by 1 clock cycle (");
		expect(timingHint(rows([[1, 0], [2, 1], [3, 2]]))?.text).toContain("Keep one registered stage");
		expect(timingHint(rows([[1, 2], [2, 3], [3, 4]]))?.text).toContain("early by 1 clock cycle");
		expect(timingHint(rows([[1, 0], [2, 0]]))?.text).toContain("every result is 0");
		expect(timingHint(["q expected 1, got x"])?.text).toContain("x or z");
	});
	it("is off unless asked and does not repeat the older hints", () => {
		const late = rows([[1, 0], [2, 1], [3, 2]]).map((line) => `FAIL ${line}`);
		expect(commandSimHints(late, late, false)).toEqual([]);
		const on = commandSimHints(late, late, true);
		expect(on).toHaveLength(1);
		expect(on[0]).toContain("late by 1 clock cycle");
	});
});
