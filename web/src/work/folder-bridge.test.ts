import { describe, expect, it } from "vitest";
import { hasFolderBridge, pickFolder } from "./folder-bridge.ts";

describe("folder-bridge", () => {
	it("shows the Browse button only when window.agentBench is present", () => {
		expect(hasFolderBridge(undefined)).toBe(false);
		expect(hasFolderBridge({})).toBe(false);
		expect(hasFolderBridge({ agentBench: { isApp: false, chooseFolder: async () => null } })).toBe(false);
		expect(hasFolderBridge({ agentBench: { isApp: true, chooseFolder: async () => null } })).toBe(true);
	});

	it("returns the chosen folder from the bridge or null when absent/cancelled", async () => {
		expect(await pickFolder(undefined)).toBeNull();
		expect(await pickFolder({ agentBench: { isApp: true, chooseFolder: async () => null } })).toBeNull();
		expect(await pickFolder({ agentBench: { isApp: true, chooseFolder: async () => "C:/proj" } })).toBe("C:/proj");
	});
});
