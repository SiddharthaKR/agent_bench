import { describe, expect, it } from "vitest";
import { cordicRotation, cordicVectoring } from "../src/calc/cordic.ts";

describe("cordicRotation", () => {
	it("computes sin/cos in rotation mode and tracks gain K and error", () => {
		const res = cordicRotation(Math.PI / 6, 16, 18, true);
		expect(res.iterations).toHaveLength(16);
		expect(res.gain).toBeCloseTo(1.646760258, 6);
		expect(res.cos).toBeCloseTo(Math.cos(Math.PI / 6), 4);
		expect(res.sin).toBeCloseTo(Math.sin(Math.PI / 6), 4);
		expect(res.cosError).toBeLessThan(1e-4);
		expect(res.sinError).toBeLessThan(1e-4);
	});

	it("returns uncompensated values when compensate is false", () => {
		const res = cordicRotation(0, 12, 16, false);
		expect(res.cos).toBeCloseTo(res.gain, 3);
		expect(res.sin).toBeCloseTo(0, 3);
	});

	it("handles angles outside [-pi/2, pi/2]", () => {
		const angle = (3 * Math.PI) / 4;
		const res = cordicRotation(angle, 16, 18, true);
		expect(res.cos).toBeCloseTo(Math.cos(angle), 4);
		expect(res.sin).toBeCloseTo(Math.sin(angle), 4);
	});
});

describe("cordicVectoring", () => {
	it("computes magnitude and atan2 in vectoring mode", () => {
		const res = cordicVectoring(3, 4, 16, 18, true);
		expect(res.magnitude).toBeCloseTo(5, 3);
		expect(res.angle).toBeCloseTo(Math.atan2(4, 3), 4);
		expect(res.magnitudeError).toBeLessThan(1e-3);
		expect(res.angleError).toBeLessThan(1e-4);
	});

	it("handles negative x quadrant", () => {
		const res = cordicVectoring(-1, 1, 16, 18, true);
		expect(res.magnitude).toBeCloseTo(Math.SQRT2, 3);
		expect(res.angle).toBeCloseTo((3 * Math.PI) / 4, 4);
	});
});
