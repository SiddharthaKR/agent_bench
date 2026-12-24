import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withBundledTools } from "../desktop/icarus-path.mjs";
import { download, fetchTools, TOOLS } from "../scripts/fetch-tools.mjs";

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

describe("downloading a bundled tool", () => {
	// Node's fetch ignores https_proxy and the system's certificates, so it fails on many office networks where curl works.
	const blocked = () => vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND github.com") }); });
	const curl = spawnSync("curl", ["--version"], { windowsHide: true }).status === 0;
	let dir = "";
	beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "bundled-tools-")); await mkdir(path.join(dir, "out")); });
	afterEach(async () => { vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });
	const tool = async (text: string, sha256 = createHash("sha256").update(text).digest("hex")) => {
		await writeFile(path.join(dir, "tool.tar.gz"), text);
		return { name: "tool", url: pathToFileURL(path.join(dir, "tool.tar.gz")).href, sha256 };
	};

	it.skipIf(!curl)("uses curl when Node cannot reach the server", async () => {
		blocked();
		expect(await readFile(await download(await tool("archive"), path.join(dir, "out")), "utf8")).toBe("archive");
	});
	it.skipIf(!curl)("still refuses a file that does not match its pinned hash", async () => {
		blocked();
		await expect(download(await tool("changed", "0".repeat(64)), path.join(dir, "out"))).rejects.toThrow(/does not match the pinned/);
	});
	it("names the address and the real reason when both fail", async () => {
		blocked();
		const missing = { ...(await tool("x")), url: pathToFileURL(path.join(dir, "missing.tar.gz")).href };
		await expect(download(missing, path.join(dir, "out"))).rejects.toThrow(/missing\.tar\.gz[\s\S]*ENOTFOUND github\.com[\s\S]*curl[\s\S]*https_proxy/);
	});

	// The bundled tools are optional: the app uses the user's own copies, so a build never stops for one.
	const archive = async (name: string) => {
		await mkdir(path.join(dir, name));
		for (const file of [name, "LICENSE"]) await writeFile(path.join(dir, name, file), file);
		expect(spawnSync("tar", ["-czf", `${name}.tar.gz`, name], { cwd: dir, windowsHide: true }).status).toBe(0);
		const file = path.join(dir, `${name}.tar.gz`);
		return { name, version: "1.0", license: "MIT", url: pathToFileURL(file).href, sha256: createHash("sha256").update(await readFile(file)).digest("hex"), files: { [name]: `bin/${name}` }, licenses: ["LICENSE"] };
	};
	it.skipIf(!curl)("bundles what it can, lists what is missing with the reason, and tries again in the next build", async () => {
		blocked();
		const [good, other] = [await archive("good"), await archive("other")];
		const out = path.join(dir, "tools"), note = `${out}.missing.txt`;
		await fetchTools("linux", out, [{ ...other, url: `${other.url}.gone` }, good]);
		expect(existsSync(path.join(out, "bin", "good"))).toBe(true);
		expect(await readFile(path.join(out, "THIRD-PARTY.txt"), "utf8")).not.toContain("other");
		expect(await readFile(note, "utf8")).toMatch(/WARNING[\s\S]*other 1\.0[\s\S]*ENOTFOUND github\.com/);
		await fetchTools("linux", out, [other, good]);
		expect(existsSync(path.join(out, "bin", "other"))).toBe(true);
		expect(existsSync(note)).toBe(false);
	});
	it.skipIf(!curl)("never bundles a file that does not match its pinned hash, and says so", async () => {
		blocked();
		const out = path.join(dir, "tools");
		await fetchTools("linux", out, [{ ...(await archive("bad")), sha256: "0".repeat(64) }]);
		expect(existsSync(path.join(out, "bin", "bad"))).toBe(false);
		expect(await readFile(`${out}.missing.txt`, "utf8")).toMatch(/bad 1\.0[\s\S]*does not match the pinned/);
	});
	it("the Linux build prints the note after everything else", async () => {
		const script = await readFile("scripts/linux/build-desktop.sh", "utf8");
		expect(script.trimEnd().split("\n").slice(-3).join("\n")).toContain("vendor/tools/linux.missing.txt");
	});
});
