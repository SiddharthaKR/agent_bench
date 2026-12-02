import { describe, expect, it } from "vitest";
import { convertCsvColumn, fixedToFloat, floatToFixed, parseQFormat } from "../src/calc/fixed.ts";

describe("parseQFormat", () => {
	it("parses signed and unsigned Qm.n formats", () => {
		expect(parseQFormat("Q1.15")).toEqual({ m: 1, n: 15, width: 16, signed: true });
		expect(parseQFormat("uq8.8")).toEqual({ m: 8, n: 8, width: 16, signed: false });
		expect(parseQFormat("Q4.4", false)).toEqual({ m: 4, n: 4, width: 8, signed: false });
	});

	it("rejects invalid formats and widths over 64", () => {
		expect(() => parseQFormat("1.15")).toThrow();
		expect(() => parseQFormat("Q0.15", true)).toThrow();
		expect(() => parseQFormat("Q32.33")).toThrow();
	});
});

describe("floatToFixed", () => {
	it("converts positive and negative values in Q1.15 with known codes", () => {
		const pos = floatToFixed(0.5, "Q1.15");
		expect(pos.code).toBe(16384n);
		expect(pos.signedCode).toBe(16384n);
		expect(pos.unsignedCode).toBe(16384n);
		expect(pos.signedBinary).toBe("0b0|100000000000000");
		expect(pos.unsignedBinary).toBe("0b0100000000000000");
		expect(pos.hex).toBe("0x4000");
		expect(pos.binary).toBe("0|100000000000000");
		expect(pos.value).toBe(0.5);
		expect(pos.error).toBe(0);
		expect(pos.saturated).toBe(false);

		const neg = floatToFixed(-1.0, "Q1.15");
		expect(neg.code).toBe(-32768n);
		expect(neg.signedCode).toBe(-32768n);
		expect(neg.unsignedCode).toBe(32768n);
		expect(neg.signedBinary).toBe("0b1|000000000000000");
		expect(neg.unsignedBinary).toBe("0b1000000000000000");
		expect(neg.hex).toBe("0x8000");
		expect(neg.binary).toBe("1|000000000000000");
		expect(neg.value).toBe(-1.0);
		expect(neg.saturated).toBe(false);
	});

	it("supports rounding modes: truncate, half-up, half-even, toward-zero", () => {
		// In Q2.2, LSB = 0.25. 0.375 is 1.5 LSBs; -0.375 is -1.5 LSBs.
		expect(floatToFixed(0.375, "Q2.2", { rounding: "truncate" }).code).toBe(1n);
		expect(floatToFixed(-0.375, "Q2.2", { rounding: "truncate" }).code).toBe(-2n);
		expect(floatToFixed(-0.375, "Q2.2", { rounding: "toward-zero" }).code).toBe(-1n);
		expect(floatToFixed(0.375, "Q2.2", { rounding: "half-up" }).code).toBe(2n);
		expect(floatToFixed(0.625, "Q2.2", { rounding: "half-even" }).code).toBe(2n); // 2.5 -> 2 (even)
		expect(floatToFixed(0.375, "Q2.2", { rounding: "half-even" }).code).toBe(2n); // 1.5 -> 2 (even)
	});

	it("supports saturate and wrap overflow modes", () => {
		const sat = floatToFixed(1.5, "Q1.15", { overflow: "saturate" });
		expect(sat.code).toBe(32767n);
		expect(sat.saturated).toBe(true);

		const wrap = floatToFixed(1.0, "Q1.15", { overflow: "wrap" });
		expect(wrap.code).toBe(-32768n);
		expect(wrap.saturated).toBe(false);
	});
});

describe("fixedToFloat", () => {
	it("decodes hex, binary, and signed integer codes", () => {
		const negative = fixedToFloat("0xC000", "Q1.15");
		expect(negative.value).toBe(-0.5);
		expect(negative.signedCode).toBe(-16384n);
		expect(negative.unsignedCode).toBe(49152n);
		expect(negative.signedBinary).toBe("0b1|100000000000000");
		expect(negative.unsignedBinary).toBe("0b1100000000000000");
		expect(fixedToFloat("0b1100000000000000", "Q1.15").value).toBe(-0.5);
		expect(fixedToFloat(-16384, "Q1.15").value).toBe(-0.5);
		expect(fixedToFloat("0xFF", "UQ4.4").value).toBe(15.9375);
	});
});

describe("convertCsvColumn", () => {
	it("computes max abs error, RMS error, SQNR, and saturated count", () => {
		const csv = "t,val\n0,0.5\n1,0.25\n2,1.5\n";
		const res = convertCsvColumn(csv, "val", "Q1.15");
		expect(res.count).toBe(3);
		expect(res.saturatedCount).toBe(1);
		expect(res.maxAbsError).toBeCloseTo(0.5 + 2 ** -15, 6);
		expect(res.rmsError).toBeGreaterThan(0);
		expect(res.sqnrDb).toBeLessThan(20);
	});

	it("reads fixed-point codes as plain hex, binary or decimal, and Verilog literals", () => {
		expect(fixedToFloat("4000", "Q1.15", undefined, "hex").value).toBe(0.5);
		expect(fixedToFloat("C000", "Q1.15", undefined, "hex").value).toBe(-0.5);
		expect(fixedToFloat("0100_0000_0000_0000", "Q1.15", undefined, "bin").value).toBe(0.5);
		expect(fixedToFloat("16384", "Q1.15", undefined, "dec").value).toBe(0.5);
		expect(fixedToFloat("16'h4000", "Q1.15").value).toBe(0.5);
		expect(fixedToFloat("'hC000", "Q1.15").value).toBe(-0.5);
		expect(fixedToFloat("16'b0100000000000000", "Q1.15").value).toBe(0.5);
		expect(fixedToFloat("-16384", "Q1.15").value).toBe(-0.5);
	});

	it("refuses a code that does not fit the format instead of cutting it", () => {
		expect(() => fixedToFloat("1FFFF", "Q1.15", undefined, "hex")).toThrow(/does not fit/);
		expect(() => fixedToFloat("-40000", "Q1.15", undefined, "dec")).toThrow(/does not fit/);
		expect(() => fixedToFloat("XYZ", "Q1.15", undefined, "hex")).toThrow();
	});
});
