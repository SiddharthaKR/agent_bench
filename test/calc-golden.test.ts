import { describe, expect, it } from "vitest";
import { compareCsv } from "../src/calc/golden.ts";

describe("compareCsv", () => {
	it("passes when columns match within LSB tolerance", () => {
		const golden = "idx,i,q\n0,1.0,0.0\n1,0.5,-0.5\n";
		const sim = "idx,i,q\n0,1.0001,0.0\n1,0.5,-0.4999\n";
		const res = compareCsv(sim, golden, {
			columns: ["i", "q"],
			keyColumn: "idx",
			tolerance: 2,
			lsb: 1 / 8192,
			simFile: "sim.csv",
		});
		expect(res.pass).toBe(true);
		expect(res.compared).toBe(4);
		expect(res.problems).toHaveLength(0);
	});

	it("reports first mismatch, largest diff, and Problem rows on failure", () => {
		const golden = "i,q\n1.0,0.0\n0.5,-0.5\n";
		const sim = "i,q\n1.0,0.0\n0.6,-0.5\n";
		const res = compareCsv(sim, golden, {
			columns: ["i", "q"],
			tolerance: 0.01,
			simFile: "out/sim.csv",
		});
		expect(res.pass).toBe(false);
		expect(res.firstMismatch).toEqual({
			row: 3,
			column: "i",
			got: 0.6,
			want: 0.5,
			diff: expect.closeTo(0.1, 6),
		});
		expect(res.largestDiff?.diff).toBeCloseTo(0.1, 6);
		expect(res.problems[0]).toMatchObject({
			file: "out/sim.csv",
			line: 3,
			severity: "error",
			source: "golden_compare",
		});
	});
});
