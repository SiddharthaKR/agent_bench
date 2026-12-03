import { describe, expect, it } from "vitest";
import { pickModel } from "./model-choice.ts";

// mac-gptoss and mac-qwen point at the same LM Studio, so both get the same live list.
const live = ["openai/gpt-oss-120b", "qwen/qwen3.7-32b", "gemma-4-12b"];

describe("pickModel", () => {
	it("uses each server's configured model when it is loaded, not the first in the shared list", () => {
		expect(pickModel({ configured: "openai/gpt-oss-120b", live, listed: true, isLmStudio: true })).toBe("openai/gpt-oss-120b");
		expect(pickModel({ configured: "qwen/qwen3.7-32b", live, listed: true, isLmStudio: true })).toBe("qwen/qwen3.7-32b");
	});

	it("keeps the user's own pick for that server first", () => {
		expect(pickModel({ chosen: "gemma-4-12b", configured: "qwen/qwen3.7-32b", live, listed: true, isLmStudio: true })).toBe("gemma-4-12b");
	});

	it("falls back to the first loaded model when the configured one is not loaded", () => {
		expect(pickModel({ chosen: "gone", configured: "SET-THE-LM-STUDIO-MODEL-ID", live, listed: true, isLmStudio: true })).toBe("openai/gpt-oss-120b");
	});

	it("reports nothing loaded for a reachable empty LM Studio, and the config model elsewhere", () => {
		expect(pickModel({ configured: "qwen/qwen3.7-32b", live: [], listed: true, isLmStudio: true })).toBe("");
		expect(pickModel({ configured: "qwen/qwen3.7-32b", live: [], listed: false, isLmStudio: true })).toBe("qwen/qwen3.7-32b");
		expect(pickModel({ configured: "gemma4-e4b", live: [], listed: true, isLmStudio: false })).toBe("gemma4-e4b");
	});
});
