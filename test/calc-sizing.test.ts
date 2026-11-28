import { describe, expect, it } from "vitest";
import {
	accumulatorWidth,
	axiRange,
	bitGrowthAdd,
	bitGrowthMul,
	bramCount,
	clockConvert,
	dbToLinear,
	decimationRate,
	enobFromSinad,
	fifoDepth,
	idealSnr,
	linearToDb,
	mmcmSearch,
	ncoWord,
} from "../src/calc/sizing.ts";

describe("bit growth and accumulator", () => {
	it("computes add, multiply, and accumulator widths", () => {
		expect(bitGrowthAdd(16, 8)).toBe(19);
		expect(bitGrowthMul(16, 18)).toBe(34);
		expect(accumulatorWidth(16, 18, 64)).toBe(40);
	});
});

describe("clock and MMCM", () => {
	it("converts period and frequency", () => {
		expect(clockConvert({ freqMhz: 250 }).periodNs).toBeCloseTo(4, 6);
		expect(clockConvert({ periodNs: 10 }).freqMhz).toBeCloseTo(100, 6);
	});

	it("finds MMCM M, D, O for 100 MHz -> 250 MHz", () => {
		const matches = mmcmSearch({ fInMhz: 100, fOutMhz: 250 });
		expect(matches.length).toBeGreaterThan(0);
		const best = matches[0]!;
		expect(best.fOutMhz).toBeCloseTo(250, 3);
		expect(best.fVcoMhz).toBeGreaterThanOrEqual(800);
		expect(best.fVcoMhz).toBeLessThanOrEqual(1600);
	});
});

describe("FIFO depth", () => {
	it("computes FIFO depth for bursty write and slower read", () => {
		const res = fifoDepth({ writeRateMhz: 200, readRateMhz: 100, burstLength: 64, idleCycles: 100 });
		expect(res.depth).toBe(32);
		expect(res.recommendedPow2).toBe(32);
		expect(res.sustainable).toBe(true);
	});
});

describe("RF/DSP", () => {
	it("computes SNR, ENOB, dB conversions, NCO word, and decimation", () => {
		expect(idealSnr(14)).toBeCloseTo(86.04, 2);
		expect(enobFromSinad(74)).toBeCloseTo(12.0, 2);
		expect(dbToLinear(20, "amplitude")).toBeCloseTo(10, 6);
		expect(linearToDb(100, "power")).toBeCloseTo(20, 6);
		const nco = ncoWord(100, 1000, 32);
		expect(nco.actualFreqMhz).toBeCloseTo(100, 4);
		expect(decimationRate(4000, 8)).toBe(500);
	});
});

describe("BRAM and AXI", () => {
	it("counts UltraScale+ BRAM36, BRAM18, and URAM", () => {
		const res = bramCount(32, 4096);
		expect(res.bram36).toBe(4);
		expect(res.uram).toBe(1);
	});

	it("computes AXI end address and alignment", () => {
		const aligned = axiRange("0x40000000", 0x10000);
		expect(aligned.endHex).toBe("0x4000FFFF");
		expect(aligned.aligned).toBe(true);

		const unaligned = axiRange("0x40001000", 0x10000);
		expect(unaligned.aligned).toBe(false);
	});

	it("lists each MMCM setting once and refuses missing frequencies", () => {
		const matches = mmcmSearch({ fInMhz: 100, fOutMhz: 250, limit: 10 });
		const keys = matches.map((m) => `${m.m}/${m.d}/${m.o}`);
		expect(new Set(keys).size).toBe(keys.length);
		expect(() => mmcmSearch({ fInMhz: Number.NaN, fOutMhz: 250 })).toThrow();
	});
});
