import { describe, expect, it } from "vitest";
import {
	flattenTreeFiles,
	parseColumnList,
	parseCsvHeaders,
	parseFiniteNumber,
	parseIntInRange,
} from "./calc-helpers.ts";

describe("calc-helpers", () => {
	it("parses finite numbers and rejects blank or NaN", () => {
		expect(parseFiniteNumber(" -3.25 ", "Value")).toBe(-3.25);
		expect(() => parseFiniteNumber("", "Value")).toThrow("Value is required.");
		expect(() => parseFiniteNumber("abc", "Value")).toThrow("Value must be a number.");
	});

	it("parses integers within range", () => {
		expect(parseIntInRange("16", "Width", 1, 64)).toBe(16);
		expect(() => parseIntInRange("1.5", "Width", 1, 64)).toThrow();
		expect(() => parseIntInRange("65", "Width", 1, 64)).toThrow("Width must be between 1 and 64.");
	});

	it("extracts CSV headers and column lists", () => {
		expect(parseCsvHeaders("t, i, q\n0, 1, 2\n")).toEqual(["t", "i", "q"]);
		expect(parseCsvHeaders("")).toEqual([]);
		expect(parseColumnList("i, q , ")).toEqual(["i", "q"]);
	});

	it("flattens tree files with CSVs sorted first", () => {
		const files = flattenTreeFiles([
			{ name: "rtl", path: "rtl", children: [{ name: "top.v", path: "rtl/top.v" }] },
			{ name: "sim.csv", path: "sim.csv" },
			{ name: "gold.csv", path: "gold.csv" },
		]);
		expect(files).toEqual(["gold.csv", "sim.csv", "rtl/top.v"]);
	});
});
