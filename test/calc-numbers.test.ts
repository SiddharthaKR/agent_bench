import { describe, expect, it } from "vitest";
import { bitSlice, convertNumber, signExtend } from "../src/calc/numbers.ts";

describe("convertNumber", () => {
	it("converts hex, binary, and decimal with two's complement at a width", () => {
		const res = convertNumber("-5", 8);
		expect(res.unsigned).toBe(251n);
		expect(res.signed).toBe(-5n);
		expect(res.hex).toBe("0xFB");
		expect(res.binary).toBe("0b11111011");

		const fromHex = convertNumber("0xFF", 8);
		expect(fromHex.signed).toBe(-1n);
		expect(fromHex.unsigned).toBe(255n);
	});

	it("rejects widths outside 1..64", () => {
		expect(() => convertNumber("0x1", 0)).toThrow();
		expect(() => convertNumber("0x1", 65)).toThrow();
	});
});

describe("signExtend", () => {
	it("sign-extends from narrower width to wider width", () => {
		const res = signExtend("0x85", 8, 16);
		expect(res.hex).toBe("0xFF85");
		expect(res.signed).toBe(-123n);
	});
});

describe("bitSlice", () => {
	it("extracts [hi:lo] slice", () => {
		const res = bitSlice("0xABCD", 16, 11, 4);
		expect(res.hex).toBe("0xBC");
		expect(res.unsigned).toBe(0xbcn);
		expect(res.width).toBe(8);
	});
});
