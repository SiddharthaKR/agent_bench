import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

type Resource = { from: string; to: string };
type Manifest = { version: string; scripts: Record<string, string>; build?: { extraResources?: Resource[] } };
type BuildConfig = { npmRebuild: boolean; extraResources: Resource[]; asarUnpack?: string[]; files: string[] };
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Manifest;
const { createConfig } = require("../desktop/build-config.cjs") as { createConfig: (platform: string) => BuildConfig };
const pkg = require("../package.json") as { build: { extraResources: Resource[] } };

describe("desktop package resources", () => {
	it("ships the error library beside the bundled server", () => {
		expect(manifest.build?.extraResources).toContainEqual({ from: "library", to: "library" });
	});

	it("is the preview version and the installer filename carries it", () => {
		expect(manifest.version).toMatch(/^0\.3\.0-preview\.1$/);
		const config = createConfig("win32") as BuildConfig & { artifactName?: string };
		expect(config.artifactName ?? "${productName} Setup ${version}.${ext}").toContain("${version}");
	});

	it("builds the desktop app with the preview build config", () => {
		expect(manifest.scripts["desktop:dist"]).toContain("--config desktop/electron-builder.cjs");
	});

	it("skips the native rebuild on Windows only", () => {
		expect(createConfig("win32").npmRebuild).toBe(false);
		expect(createConfig("linux").npmRebuild).toBe(true);
		expect(createConfig("darwin").npmRebuild).toBe(true);
		expect(createConfig("win32").asarUnpack).toContain("node_modules/node-pty/**");
	});

	it("ships the same config.json, with the team's model servers, on every platform", () => {
		for (const platform of ["win32", "linux", "darwin"]) {
			const config = createConfig(platform);
			expect(config.extraResources.slice(0, pkg.build.extraResources.length)).toEqual(pkg.build.extraResources);
			expect(config.extraResources).toContainEqual({ from: "config.json", to: "config.json" });
		}
		expect(existsSync(path.join(root, "desktop", "preview-config.json"))).toBe(false);
	});

	it("ships the fetched ripgrep and Verilator as resources/tools on Windows and Linux only", () => {
		const tools = (platform: string) => createConfig(platform).extraResources.filter((entry) => entry.to === "tools");
		expect(tools("win32")).toEqual([{ from: "vendor/tools/win32", to: "tools" }]);
		expect(tools("linux")).toEqual([{ from: "vendor/tools/linux", to: "tools" }]);
		expect(tools("darwin")).toEqual([]);
		expect(manifest.scripts["desktop:dist"]).toContain("node scripts/fetch-tools.mjs && electron-builder");
	});
});

describe("Linux .deb metadata", () => {
	type DebConfig = BuildConfig & { linux: { maintainer: string; category?: string }; extraMetadata: { homepage: string } };
	const saved = { m: process.env.AGENT_BENCH_DEB_MAINTAINER, h: process.env.AGENT_BENCH_HOMEPAGE };
	afterEach(() => {
		for (const [key, value] of [["AGENT_BENCH_DEB_MAINTAINER", saved.m], ["AGENT_BENCH_HOMEPAGE", saved.h]] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	it("has a generic default maintainer and homepage, with no personal or repository details", () => {
		delete process.env.AGENT_BENCH_DEB_MAINTAINER;
		delete process.env.AGENT_BENCH_HOMEPAGE;
		const config = createConfig("linux") as DebConfig;
		expect(config.linux.maintainer).toBe("Agent Bench <agent-bench@localhost>");
		expect(config.extraMetadata.homepage).toBe("http://localhost");
		expect(config.linux.category).toBe("Development");
		expect(JSON.stringify(config)).not.toMatch(/github|gmail/i);
	});

	it("lets the server owner set the maintainer and homepage at build time", () => {
		process.env.AGENT_BENCH_DEB_MAINTAINER = "Lab Server <admin@lab.example>";
		process.env.AGENT_BENCH_HOMEPAGE = "https://lab.example/agent-bench";
		const config = createConfig("linux") as DebConfig;
		expect(config.linux.maintainer).toBe("Lab Server <admin@lab.example>");
		expect(config.extraMetadata.homepage).toBe("https://lab.example/agent-bench");
	});
});

describe("shipped config.json", () => {
	const text = readFileSync(path.join(root, "config.json"), "utf8");

	it("carries no keys or secrets", () => {
		expect(text).not.toMatch(/"(apiKey|api_key|token|accessToken|secret|password)"\s*:/i);
	});
});
