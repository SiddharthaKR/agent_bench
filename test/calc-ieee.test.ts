import { describe, expect, it } from "vitest";
import { bitsToFloat, FIXED_PRESETS, floatToBits } from "../src/calc/ieee.ts";
import { parseQFormat } from "../src/calc/fixed.ts";

describe("IEEE float bit patterns", () => {
	it("encodes float32, float16 and bfloat16 known values", () => {
		expect(floatToBits(1, "float32").hex).toBe("0x3F800000");
		expect(floatToBits(-2.5, "float32").hex).toBe("0xC0200000");
		expect(floatToBits(1, "float16").hex).toBe("0x3C00");
		expect(floatToBits(65504, "float16").hex).toBe("0x7BFF");
		expect(floatToBits(1, "bfloat16").hex).toBe("0x3F80");
		expect(floatToBits(0.1, "float32").hex).toBe("0x3DCCCCCD");
	});

	it("shows the stored value, its error and the sign|exponent|mantissa split", () => {
		const r = floatToBits(0.1, "float16");
		expect(r.hex).toBe("0x2E66");
		expect(r.value).toBeCloseTo(0.0999755859375, 12);
		expect(r.error).toBeCloseTo(0.0999755859375 - 0.1, 12);
		expect(r.fields).toBe("0|01011|1001100110");
	});

	it("rounds to nearest even and handles overflow, subnormals, inf and NaN", () => {
		expect(floatToBits(70000, "float16").hex).toBe("0x7C00");
		expect(floatToBits(5.960464477539063e-8, "float16").hex).toBe("0x0001");
		expect(floatToBits(Number.POSITIVE_INFINITY, "bfloat16").hex).toBe("0x7F80");
		expect(floatToBits(Number.NaN, "float32").kind).toBe("nan");
		// 1 + 2^-8 sits halfway between two bfloat16 values; ties go to the even one (1.0).
		expect(floatToBits(1 + 2 ** -8, "bfloat16").hex).toBe("0x3F80");
	});

	it("decodes hex, binary and Verilog literals back to a float", () => {
		expect(bitsToFloat("3F800000", "float32").value).toBe(1);
		expect(bitsToFloat("32'hC0200000", "float32").value).toBe(-2.5);
		expect(bitsToFloat("0x3C00", "float16").value).toBe(1);
		expect(bitsToFloat("7C00", "float16").kind).toBe("inf");
		expect(bitsToFloat("0001", "float16").kind).toBe("subnormal");
		expect(bitsToFloat("3F80", "bfloat16").value).toBe(1);
		expect(() => bitsToFloat("1FFFF", "float16")).toThrow(/does not fit/);
	});
});

describe("fixed-point presets", () => {
	it("every preset has a valid format and a reason", () => {
		expect(FIXED_PRESETS.length).toBeGreaterThanOrEqual(6);
		for (const preset of FIXED_PRESETS) {
			expect(() => parseQFormat(preset.format)).not.toThrow();
			expect(preset.use.length).toBeGreaterThan(5);
		}
		expect(FIXED_PRESETS.map((p) => p.format)).toEqual(expect.arrayContaining(["Q1.15", "Q1.31", "Q1.17", "Q1.26", "Q48.0"]));
	});
});
