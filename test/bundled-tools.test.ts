import { describe, expect, it } from "vitest";
import path from "node:path";
import { withBundledTools } from "../desktop/icarus-path.mjs";
import { TOOLS } from "../scripts/fetch-tools.mjs";

// The desktop app ships ripgrep (Windows, Linux) and Verilator (Linux) as a fallback; a user's own install wins.
describe("bundled tools on the app's PATH", () => {
	const files = (list: string[]) => (p: string) => list.includes(p);

	it("adds the bundled ripgrep and Verilator after the user's PATH on Linux, with VERILATOR_ROOT", () => {
		const tools = "/opt/Agent Bench/resources/tools";
		const env = withBundledTools({ PATH: "/usr/bin:/bin" }, tools, {
			platform: "linux", pathApi: path.posix,
			exists: files([`${tools}/bin/rg`, `${tools}/verilator/bin/verilator`, `${tools}/verilator/bin/verilator_bin`]),
		});
		expect(env.PATH).toBe(`/usr/bin:/bin:${tools}/bin:${tools}/verilator/bin`);
		expect(env.VERILATOR_ROOT).toBe(`${tools}/verilator`);
	});

	it("keeps the user's own ripgrep and Verilator and never sets VERILATOR_ROOT for them", () => {
		const tools = "/opt/ab/tools";
		const env = withBundledTools({ PATH: "/usr/local/bin:/usr/bin" }, tools, {
			platform: "linux", pathApi: path.posix,
			exists: files(["/usr/local/bin/rg", "/usr/bin/verilator", `${tools}/bin/rg`, `${tools}/verilator/bin/verilator`, `${tools}/verilator/bin/verilator_bin`]),
		});
		expect(env.PATH).toBe("/usr/local/bin:/usr/bin");
		expect(env.VERILATOR_ROOT).toBeUndefined();
	});

	it("adds rg.exe on Windows under the existing Path key", () => {
		const tools = "C:\\Program Files\\Agent Bench\\resources\\tools";
		const env = withBundledTools({ Path: "C:\\Windows\\system32" }, tools, {
			platform: "win32", pathApi: path.win32, exists: files([`${tools}\\bin\\rg.exe`]),
		});
		expect(env.Path).toBe(`C:\\Windows\\system32;${tools}\\bin`);
		expect(env.PATH).toBeUndefined();
	});

	it("changes nothing when the app has no bundled tools", () => {
		const env = { PATH: "/usr/bin" };
		expect(withBundledTools(env, "/missing", { platform: "linux", pathApi: path.posix, exists: () => false })).toEqual(env);
	});
});

describe("pinned tool downloads", () => {
	it("pins every download to HTTPS or the Ubuntu archive with a SHA-256", () => {
		for (const [platform, tools] of Object.entries(TOOLS)) {
			for (const tool of tools) {
				expect(tool.sha256, `${platform} ${tool.name}`).toMatch(/^[0-9a-f]{64}$/);
				expect(tool.url).toMatch(/^(https:\/\/github\.com\/BurntSushi\/ripgrep\/releases\/download\/|http:\/\/archive\.ubuntu\.com\/ubuntu\/pool\/)/);
				expect(tool.license).toBeTruthy();
			}
		}
		expect(TOOLS.win32.map((t) => t.name)).toEqual(["ripgrep"]);
		expect(TOOLS.linux.map((t) => t.name)).toEqual(["ripgrep", "verilator"]);
	});
});
