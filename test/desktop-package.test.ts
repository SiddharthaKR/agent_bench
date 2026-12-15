import { readFileSync } from "node:fs";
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

	it("ships the preview config in place of config.json", () => {
		const resources = createConfig("win32").extraResources;
		expect(resources).toContainEqual({ from: "desktop/preview-config.json", to: "config.json" });
		expect(resources.filter((r) => r.to === "config.json")).toHaveLength(1);
		expect(resources.some((r) => r.from === "config.json")).toBe(false);
		expect(createConfig("win32").files).toContain("!desktop/preview-config.json");
	});

	it("keeps the Linux build's config.json and resources as package.json defines them", () => {
		const linux = createConfig("linux");
		expect(linux.extraResources).toEqual(pkg.build.extraResources);
		expect(linux.extraResources.some((r) => r.from === "desktop/preview-config.json")).toBe(false);
	});
});

describe("preview config", () => {
	const text = readFileSync(path.join(root, "desktop", "preview-config.json"), "utf8");
	const config = JSON.parse(text) as { servers: Record<string, Record<string, unknown>> };
	const dev = JSON.parse(readFileSync(path.join(root, "config.json"), "utf8")) as { servers: Record<string, unknown> };

	it("has only the measured loopback Ollama server", () => {
		expect(Object.keys(config.servers)).toEqual(["local12"]);
		expect(config.servers.local12).toEqual({
			baseUrl: "http://127.0.0.1:11434/v1",
			model: "gemma4-12b-ctx16k",
			temperature: 0.2,
			extra: { reasoning_effort: "none" },
		});
	});

	it("contains no private addresses, keys or the internal shim port", () => {
		expect(text).not.toMatch(/\b10\.\d+\.\d+\.\d+/);
		expect(text).not.toMatch(/\b172\.(1[6-9]|2\d|3[01])\.\d+\.\d+/);
		expect(text).not.toMatch(/\b192\.168\.\d+\.\d+/);
		expect(text).not.toContain(":8088");
		expect(text).not.toMatch(/apiKey|api_key|token|secret/i);
	});

	it("leaves the development config untouched", () => {
		expect(Object.keys(dev.servers)).toContain("office");
	});
});
