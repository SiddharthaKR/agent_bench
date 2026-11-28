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

	it("rejects blank cells in simulation or golden CSV", () => {
		expect(() => compareCsv("i,q\n,0.0\n", "i,q\n0.0,0.0\n", { columns: ["i", "q"] })).toThrow(/blank/i);
		expect(() => compareCsv("i,q\n0.0,0.0\n", "i,q\n0.0,\n", { columns: ["i", "q"] })).toThrow(/blank/i);
		expect(() => compareCsv("i\n0.0\n", "i\n0.0\n", { columns: ["i"] })).not.toThrow();
	});

	it("requires every golden key to be present once in keyed mode", () => {
		const golden = "idx,val\n1,5\n2,6\n";
		expect(() => compareCsv("idx,val\n1,5\n", golden, { columns: ["val"], keyColumn: "idx" })).toThrow(/missing/i);
		expect(() => compareCsv("idx,val\n1,5\n1,5\n", golden, { columns: ["val"], keyColumn: "idx" })).toThrow(/duplicate/i);
		expect(() => compareCsv("idx,val\n1,5\n", "idx,val\n1,5\n1,6\n", { columns: ["val"], keyColumn: "idx" })).toThrow(/duplicate/i);
	});
});
