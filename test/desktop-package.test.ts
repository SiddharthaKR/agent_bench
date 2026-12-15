import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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
		expect(manifest.version).toMatch(/^0\.1\.0-preview\.\d+$/);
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
			expect(config.extraResources).toEqual(pkg.build.extraResources);
			expect(config.extraResources).toContainEqual({ from: "config.json", to: "config.json" });
		}
		expect(existsSync(path.join(root, "desktop", "preview-config.json"))).toBe(false);
	});
});

describe("shipped config.json", () => {
	const text = readFileSync(path.join(root, "config.json"), "utf8");

	it("carries no keys or secrets", () => {
		expect(text).not.toMatch(/"(apiKey|api_key|token|accessToken|secret|password)"\s*:/i);
	});
});
