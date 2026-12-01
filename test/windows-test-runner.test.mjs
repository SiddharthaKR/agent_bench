import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildWindowsTestEnv, withGitBashOnPath } from "../scripts/test-windows.mjs";

describe("Windows test runner environment", () => {
	it("puts native Git Bash first without duplicating it", () => {
		const git = "C:\\Program Files\\Git\\bin";
		const exists = (file) => file === path.win32.join(git, "bash.exe");
		const env = withGitBashOnPath({ Path: `C:\\Windows;${git}` }, { exists, pathApi: path.win32 });
		expect(env.Path.split(";")).toEqual([git, "C:\\Windows"]);
	});

	it("adds both Git Bash and a complete Icarus pair", () => {
		const files = new Set([
			"c:\\program files\\git\\bin\\bash.exe",
			"c:\\iverilog\\bin\\iverilog.exe",
			"c:\\iverilog\\bin\\vvp.exe",
		]);
		const exists = (file) => files.has(path.win32.resolve(file).toLowerCase());
		const env = buildWindowsTestEnv({ Path: "C:\\Windows", ProgramFiles: "C:\\Program Files", SystemDrive: "C:" }, { exists, pathApi: path.win32 });
		expect(env.Path.split(";")).toEqual(["C:\\Program Files\\Git\\bin", "C:\\Windows", "C:\\iverilog\\bin"]);
	});
});
