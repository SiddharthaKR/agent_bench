import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";

const win = path.win32;

describe("desktop Icarus PATH discovery", () => {
	it("adds the standard install only when both executables exist, without mutating the input env", () => {
		const env = { Path: "C:\\Windows\\System32" };
		const bin = "C:\\iverilog\\bin";
		const result = withIcarusOnPath(env, {
			platform: "win32",
			pathApi: win,
			exists: (file) => file === win.join(bin, "iverilog.exe") || file === win.join(bin, "vvp.exe"),
		});

		expect(result).toEqual({ Path: `C:\\Windows\\System32${win.delimiter}${bin}` });
		expect(env).toEqual({ Path: "C:\\Windows\\System32" });
	});

	it("does not add an incomplete install or create a second PATH key", () => {
		const env = { Path: "C:\\Windows\\System32" };
		const result = withIcarusOnPath(env, {
			platform: "win32",
			pathApi: win,
			exists: (file) => file.endsWith("\\iverilog.exe"),
		});
		expect(result).toEqual(env);
	});

	it("does not change non-Windows environments", () => {
		const env = { PATH: "/usr/bin" };
		const result = withIcarusOnPath(env, { platform: "linux", exists: () => true });
		expect(result).toEqual(env);
	});

	it("keeps an already-listed Icarus directory from being appended twice", () => {
		const env = { Path: `C:\\Windows\\System32${win.delimiter}C:\\iverilog\\bin` };
		const result = withIcarusOnPath(env, {
			platform: "win32",
			pathApi: win,
			exists: () => true,
		});
		expect(result).toEqual(env);
	});

	it.runIf(process.platform === "win32")("lets a child process resolve both installed executables without changing process.env", () => {
		const originalPath = process.env.Path ?? process.env.PATH;
		const childEnv = withIcarusOnPath(process.env);
		for (const executable of ["iverilog", "vvp"]) {
			const result = spawnSync(executable, ["-V"], { encoding: "utf8", env: childEnv });
			expect(result.error).toBeUndefined();
			expect(result.status, result.stderr).toBe(0);
		}
		expect(process.env.Path ?? process.env.PATH).toBe(originalPath);
	});
});
