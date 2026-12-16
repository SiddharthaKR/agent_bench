import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { desktopLanguage, localizedAppUrl } from "../desktop/ui-language.mjs";

afterEach(() => vi.unstubAllEnvs());
it("defaults to English, accepts the launch flag and defaults Japanese installers to Japanese", () => {
	expect(desktopLanguage()).toBe("en");
	expect(desktopLanguage(["--japanese"])).toBe("ja");
	expect(desktopLanguage([], { agentBenchUiLanguage: "ja" })).toBe("ja");
	expect(desktopLanguage(["--english"], { agentBenchUiLanguage: "ja" })).toBe("en");
	expect(localizedAppUrl("http://127.0.0.1:1234/", "ja")).toBe("http://127.0.0.1:1234/?lang=ja");
	expect(localizedAppUrl("http://127.0.0.1:1234/", "en")).toBe("http://127.0.0.1:1234/");
});
it("keeps Japanese installer identity and output separate while preserving the shipped resources", () => {
	const require = createRequire(import.meta.url);
	const { createConfig } = require("../desktop/build-config.cjs");
	vi.stubEnv("AGENT_BENCH_UI_LANGUAGE", "en");
	const english = createConfig("linux");
	vi.stubEnv("AGENT_BENCH_UI_LANGUAGE", "ja");
	const japanese = createConfig("linux");
	expect(japanese.productName).toBe("Agent Bench Japanese");
	expect(japanese.appId).not.toBe(english.appId);
	expect(japanese.directories.output).toBe("dist-desktop-ja");
	expect(japanese.extraMetadata.agentBenchUiLanguage).toBe("ja");
	expect(japanese.extraMetadata.version).toContain("-ja.");
	expect(japanese.extraResources).toEqual(english.extraResources);
});
