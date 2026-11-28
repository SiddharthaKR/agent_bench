import { describe, expect, it } from "vitest";
import { hasRecoveredCheck } from "./skill-learn.ts";

describe("hasRecoveredCheck", () => {
	it("shows propose-skill only when a check failed and later passed", () => {
		expect(hasRecoveredCheck([])).toBe(false);
		expect(hasRecoveredCheck([{ passed: true }])).toBe(false);
		expect(hasRecoveredCheck([{ passed: false }])).toBe(false);
		expect(hasRecoveredCheck([{ passed: false }, { passed: true }])).toBe(true);
	});
});
