import { expect, it, vi } from "vitest";
import { extractTurnLearningContext, proposeSkillFromTurn } from "../src/skill-learn.ts";
import type { SessionEvent } from "../src/shared/api.ts";

const steps: SessionEvent[] = [
	{ type: "user", id: "u1", text: "Build design" },
	{ type: "step", id: "s1", tool: "compile", target: "design.sv", status: "error", thinking: "", call: "compile design.sv", result: "Syntax error" },
	{ type: "step", id: "s2", tool: "compile", target: "design.sv", status: "ok", thinking: "", call: "compile design.sv", result: "0 errors" },
];
const recovered = [
	{ tool: "compile", target: "design.sv", passed: false },
	{ tool: "compile", target: "design.sv", passed: true },
];

it.each(["failed", "stale", "incomplete", "not-run", "not-applicable"] as const)("rejects direct skill requests for %s before any model call", async verification => {
	const fetchFn = vi.fn<typeof fetch>();
	const events: SessionEvent[] = [...steps, {
		type: "walkthrough", id: "w1", turn: 1, files: [], checks: recovered,
		verification, modelCalls: 1, toolCalls: 2, seconds: 1,
	}];
	await expect(proposeSkillFromTurn({ events, walkthroughId: "w1", sessionId: "s", turn: 1, server: { baseUrl: "http://x/v1", model: "m" }, fetchFn })).rejects.toThrow(/verified/i);
	expect(fetchFn).not.toHaveBeenCalled();
});
it("does not fall back to another turn when a requested walkthrough is missing", async () => {
	const fetchFn = vi.fn<typeof fetch>();
	await expect(proposeSkillFromTurn({ events: steps, walkthroughId: "missing", sessionId: "s", turn: 1, server: { baseUrl: "http://x/v1", model: "m" }, fetchFn })).rejects.toThrow(/verified/i);
	expect(fetchFn).not.toHaveBeenCalled();
});

it.each([
	[{ ...recovered[0]! }, { ...recovered[1]!, ranBeforeLastEdit: true }],
	[{ ...recovered[0]! }, { ...recovered[1]!, incomplete: true }],
	[...recovered, { ...recovered[0]! }],
	[recovered[0]!, { tool: "lint", target: "design.sv", passed: true }],
].map(checks => ({ checks })))("rejects inconsistent legacy success with invalid recovery: %j", async ({ checks }) => {
	const fetchFn = vi.fn<typeof fetch>();
	const events: SessionEvent[] = [...steps, { type: "walkthrough", id: "w1", files: [], checks, verification: "passed", modelCalls: 1, toolCalls: 2, seconds: 1 }];
	await expect(proposeSkillFromTurn({ events, walkthroughId: "w1", sessionId: "s", turn: 1, server: { baseUrl: "http://x/v1", model: "m" }, fetchFn })).rejects.toThrow(/verified/i);
	expect(fetchFn).not.toHaveBeenCalled();
});

it("does not describe a different tool's success as fixing the failed check", () => {
	expect(extractTurnLearningContext([...steps.slice(0, 2), { ...steps[2]!, tool: "lint" } as SessionEvent])).toBeNull();
});

it("rejects a request for a different turn", async () => {
	const fetchFn = vi.fn<typeof fetch>();
	const events: SessionEvent[] = [...steps, { type: "walkthrough", id: "w1", turn: 2, files: [], checks: recovered, verification: "passed", modelCalls: 1, toolCalls: 2, seconds: 1 }];
	await expect(proposeSkillFromTurn({ events, walkthroughId: "w1", sessionId: "s", turn: 1, server: { baseUrl: "http://x/v1", model: "m" }, fetchFn })).rejects.toThrow(/verified/i);
	expect(fetchFn).not.toHaveBeenCalled();
});
