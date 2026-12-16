import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Feed } from "./Feed.tsx";
import type { FeedItem } from "./reduce.ts";

type Walkthrough = Extract<FeedItem, { type: "walkthrough" }>;
const recovered = [
	{ tool: "compile", target: "design.sv", passed: false },
	{ tool: "compile", target: "design.sv", passed: true },
];
const base: Walkthrough = {
	type: "walkthrough", id: "w1", files: [{ path: "design.sv", added: 1, removed: 1 }],
	checks: recovered, verification: "passed", modelCalls: 1, toolCalls: 3, seconds: 1,
};
function render(item: Walkthrough) {
	return renderToStaticMarkup(createElement(Feed, {
		item, answer: async () => {}, waiting: false,
		onProposeSkill: async () => ({ name: "rule", description: "rule", text: "rule" }),
	}));
}

it.each(["failed", "stale", "incomplete", "not-run", "not-applicable"] as const)("does not propose learning from a %s workflow", verification => {
	expect(render({ ...base, verification })).not.toContain("Propose a skill");
});
it("uses the authoritative verdict when a legacy verification field disagrees", () => {
	expect(render({ ...base, verdict: { state: "failed", passed: [], remaining: [] } })).not.toContain("Propose a skill");
});
it("does not treat a later failed build as recovered", () => {
	expect(render({ ...base, checks: [...recovered, { tool: "compile", target: "design.sv", passed: false }] })).not.toContain("Propose a skill");
});
it.each([{ ranBeforeLastEdit: true }, { incomplete: true }])("does not learn from an invalid passing result: %j", flags => {
	expect(render({ ...base, checks: [recovered[0]!, { ...recovered[1]!, ...flags }] })).not.toContain("Propose a skill");
});
it("does not call an unrelated successful command a recovery", () => {
	expect(render({ ...base, checks: [recovered[0]!, { tool: "run_shell", target: "pwd", passed: true }] })).not.toContain("Propose a skill");
});
it("keeps proposals for a genuinely recovered and verified workflow", () => {
	expect(render(base)).toContain("Propose a skill");
});
