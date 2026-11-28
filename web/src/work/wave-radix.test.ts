import { expect, it } from "vitest";
import { defaultRadix, formatWaveValue, radixChoices, valueAt } from "./wave-radix.ts";

const samples = [{ time: 0, value: "0000" }, { time: 10, value: "1010" }, { time: 20, value: "xx01" }];

it("finds the value in force at a time", () => {
	expect(valueAt(samples, 0)).toBe("0000");
	expect(valueAt(samples, 15)).toBe("1010");
	expect(valueAt(samples, 20)).toBe("xx01");
	expect(valueAt(samples, -1)).toBeUndefined();
	expect(valueAt([], 5)).toBeUndefined();
});

it("defaults to binary for one bit and hex for buses", () => {
	expect(defaultRadix(1)).toBe("bin");
	expect(defaultRadix(8)).toBe("hex");
});

it("offers float formats only for widths that have them", () => {
	expect(radixChoices(1)).toEqual(["bin"]);
	expect(radixChoices(8)).toEqual(["hex", "bin", "unsigned", "signed", "fixed"]);
	expect(radixChoices(16)).toContain("float16");
	expect(radixChoices(16)).toContain("bfloat16");
	expect(radixChoices(32)).toContain("float32");
	expect(radixChoices(32)).not.toContain("float16");
});

it("formats a bus value in each radix", () => {
	expect(formatWaveValue("11110000", 8, "hex")).toBe("0xF0");
	expect(formatWaveValue("11110000", 8, "bin")).toBe("0b11110000");
	expect(formatWaveValue("11110000", 8, "unsigned")).toBe("240");
	expect(formatWaveValue("11110000", 8, "signed")).toBe("-16");
	expect(formatWaveValue("1", 1, "bin")).toBe("1");
	// VCD drops leading zeros: "101" on an 8-bit bus is 0b00000101.
	expect(formatWaveValue("101", 8, "hex")).toBe("0x05");
	expect(formatWaveValue("101", 8, "signed")).toBe("5");
});

it("formats fixed point and float", () => {
	expect(formatWaveValue("1100000000000000", 16, "fixed", "Q1.15")).toBe("-0.5");
	expect(formatWaveValue("0100000000000000", 16, "fixed", "Q1.15")).toBe("0.5");
	expect(formatWaveValue("00111111100000000000000000000000", 32, "float32")).toBe("1");
	expect(formatWaveValue("0011110000000000", 16, "float16")).toBe("1");
	expect(formatWaveValue("0011111110000000", 16, "bfloat16")).toBe("1");
});

it("shows unknown and high-impedance bits as they are, and explains a bad Q format", () => {
	expect(formatWaveValue("xx01", 4, "hex")).toBe("xx01");
	expect(formatWaveValue("z", 1, "bin")).toBe("z");
	expect(formatWaveValue("1010", 4, "fixed", "Q9.9")).toMatch(/Q9\.9.*4 bits/);
	expect(formatWaveValue("1010", 4, "fixed", "banana")).toMatch(/Invalid Q format/);
});

it("accepts the server's hex form (formatVcdValue turns known buses into 0x...)", () => {
	expect(formatWaveValue("0xd7563eae", 32, "unsigned")).toBe("3612753582");
	expect(formatWaveValue("0xd7563eae", 32, "signed")).toBe("-682213714");
	expect(formatWaveValue("0xf0", 8, "bin")).toBe("0b11110000");
	expect(formatWaveValue("0x3f800000", 32, "float32")).toBe("1");
	expect(formatWaveValue("0x4000", 16, "fixed", "Q1.15")).toBe("0.5");
	// A bus whose value had all its leading zeros dropped arrives as a single bit.
	expect(formatWaveValue("1", 8, "hex")).toBe("0x01");
	expect(formatWaveValue("x", 8, "hex")).toBe("x");
});
