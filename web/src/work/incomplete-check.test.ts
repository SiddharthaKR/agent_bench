import { describe, expect, it } from "vitest";
import { checkMark, walkthroughVerification, type WalkthroughItem } from "./safety.ts";
import { hasRecoveredCheck } from "./skill-learn.ts";

const base = { type: "walkthrough" as const, id: "w", files: [{ path: "a.v", added: 1, removed: 0 }], modelCalls: 1, toolCalls: 1, seconds: 1 };

describe("an incomplete check is not a failure", () => {
	it("Feed and Try Both mark it as not verified", () => {
		expect(checkMark({ passed: false, incomplete: true })).toEqual({ symbol: "?", label: "not verified" });
		expect(checkMark({ passed: false })).toMatchObject({ symbol: "×" });
		expect(checkMark({ passed: true })).toMatchObject({ symbol: "✓" });
	});
	it("a saved walkthrough without a verdict reads incomplete, not failed", () => {
		const item: WalkthroughItem = { ...base, checks: [{ tool: "run_sim", target: "a.v", passed: false, incomplete: true }] };
		expect(walkthroughVerification(item)).toBe("incomplete");
		expect(walkthroughVerification({ ...base, checks: [{ tool: "run_sim", target: "a.v", passed: false }] })).toBe("failed");
	});
	it("does not count as a failure or a recovery for skill learning", () => {
		expect(hasRecoveredCheck([{ passed: false, incomplete: true }, { passed: true }])).toBe(false);
		expect(hasRecoveredCheck([{ passed: false }, { passed: true }])).toBe(true);
	});
});
