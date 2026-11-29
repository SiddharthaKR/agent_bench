import { expect, it } from "vitest";
import { CONTEXTUAL_TUTORIALS, tutorialTargetIds } from "./contextual-tutorials.ts";

it("defines a practical network tutorial with stable Work screen anchors", () => {
	const steps = CONTEXTUAL_TUTORIALS.network;
	expect(steps.map((step) => step.target ?? null)).toEqual([
		null,
		"network-terminal",
		"network-chat",
		"network-result",
		"network-save-run",
		"network-files",
		"network-saved-view",
		"network-compare",
		"network-wireshark",
	]);
	for (const step of steps) if (step.target) expect(step.whenMissing).toBeTruthy();
});

it("keeps capture examples manual and explains remote command approval", () => {
	const copy = CONTEXTUAL_TUTORIALS.network.map((step) => `${step.body}\n${step.code ?? ""}`).join("\n");
	expect(copy).toMatch(/never runs|does not send|does not launch/i);
	expect(copy).toContain("Ask before every remote command");
	expect(copy).toContain("host_fetch");
	expect(copy).toContain("Open in Wireshark");
	expect(copy).toContain("at most 60 seconds");
	expect(copy).toContain(".agentbench/fetched/<basename>");
});

it("exports the stable target ids for the Work screen to register", () => {
	expect(tutorialTargetIds("network")).toEqual([
		"network-terminal", "network-chat", "network-result", "network-save-run", "network-files", "network-saved-view", "network-compare", "network-wireshark",
	]);
});
