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

	it("does not change macOS environments", () => {
		const env = { PATH: "/usr/bin" };
		const result = withIcarusOnPath(env, { platform: "darwin", exists: () => true });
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

describe("desktop tool PATH discovery on Linux", () => {
	const posix = path.posix;
	const files = (list) => (file) => list.includes(file);
	const linux = (env, present, extra = {}) => withIcarusOnPath(env, {
		platform: "linux", pathApi: posix, exists: files(present), listDir: () => [], ...extra,
	});

	it("adds a standard Icarus directory when both executables exist and PATH lacks them", () => {
		const result = linux({ PATH: "/usr/bin" }, ["/opt/iverilog/bin/iverilog", "/opt/iverilog/bin/vvp"]);
		expect(result.PATH).toBe("/usr/bin:/opt/iverilog/bin");
	});

	it("leaves PATH alone when Icarus is already on it", () => {
		const env = { PATH: "/usr/bin:/usr/local/bin" };
		expect(linux(env, ["/usr/local/bin/iverilog", "/usr/local/bin/vvp"])).toEqual(env);
	});

	it("adds the newest Vivado bin and sets XILINX_VIVADO when vivado is not on PATH", () => {
		const result = linux({ PATH: "/usr/bin" }, [
			"/tools/Xilinx/2023.2/Vivado/bin/vivado",
			"/tools/Xilinx/2024.1/Vivado/bin/vivado",
		], { listDir: (dir) => (dir === "/tools/Xilinx" ? ["2023.2", "2024.1", "notes"] : []) });
		expect(result.PATH).toBe("/usr/bin:/tools/Xilinx/2024.1/Vivado/bin");
		expect(result.XILINX_VIVADO).toBe("/tools/Xilinx/2024.1/Vivado");
	});

	it("uses XILINX_VIVADO when it points at a real install", () => {
		const result = linux({ PATH: "/usr/bin", XILINX_VIVADO: "/data/v/Vivado" }, ["/data/v/Vivado/bin/vivado"]);
		expect(result.PATH).toBe("/usr/bin:/data/v/Vivado/bin");
	});

	it("does nothing for Vivado when it is already on PATH or not installed", () => {
		const env = { PATH: "/usr/bin:/x/Vivado/bin" };
		expect(linux(env, ["/x/Vivado/bin/vivado"])).toEqual(env);
		expect(linux({ PATH: "/usr/bin" }, [])).toEqual({ PATH: "/usr/bin" });
	});
});
