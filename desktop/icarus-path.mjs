import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

const versionOrder = (a, b) => a.localeCompare(b, "en", { numeric: true });

/**
 * Linux: an app started from the menu does not read the shell profile, so add the usual Icarus
 * directories and the newest Vivado (its bin dir and XILINX_VIVADO, what settings64.sh sets).
 */
function withLinuxToolPaths(env, options) {
	const pathApi = options.pathApi ?? path.posix;
	const exists = options.exists ?? existsSync;
	const listDir = options.listDir ?? ((dir) => { try { return readdirSync(dir); } catch { return []; } });
	const dirs = (env.PATH ?? "").split(pathApi.delimiter).filter(Boolean);
	const onPath = (names) => dirs.some((dir) => names.every((name) => exists(pathApi.join(dir, name))));
	const added = [];
	const result = { ...env };

	if (!onPath(["iverilog", "vvp"])) {
		const candidates = ["/usr/local/bin", "/usr/local/iverilog/bin", "/opt/iverilog/bin", "/opt/icarus/bin", "/snap/bin"];
		const install = candidates.find((dir) => !dirs.includes(dir) && exists(pathApi.join(dir, "iverilog")) && exists(pathApi.join(dir, "vvp")));
		if (install) added.push(install);
	}

	if (!onPath(["vivado"])) {
		const roots = [];
		if (env.XILINX_VIVADO) roots.push(env.XILINX_VIVADO);
		for (const base of ["/tools/Xilinx", "/opt/Xilinx", "/opt/xilinx"]) {
			for (const version of listDir(base).filter((name) => /^\d+(\.\d+)*$/.test(name)).sort(versionOrder).reverse()) {
				roots.push(pathApi.join(base, version, "Vivado"));
			}
		}
		const root = roots.find((dir) => exists(pathApi.join(dir, "bin", "vivado")));
		if (root) {
			added.push(pathApi.join(root, "bin"));
			if (!env.XILINX_VIVADO) result.XILINX_VIVADO = root;
		}
	}
	if (added.length) result.PATH = [...dirs, ...added].join(pathApi.delimiter);
	return result;
}

/**
 * Add the tools the app bundles (scripts/fetch-tools.mjs) after the user's PATH: ripgrep, and Verilator on Linux.
 * A tool the user installed is found first and kept; VERILATOR_ROOT is set only for the bundled Verilator.
 */
export function withBundledTools(env = process.env, toolsDir, options = {}) {
	const platform = options.platform ?? process.platform;
	const pathApi = options.pathApi ?? (platform === "win32" ? path.win32 : path.posix);
	const exists = options.exists ?? existsSync;
	const exe = (name) => (platform === "win32" ? `${name}.exe` : name);
	const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? (platform === "win32" ? "Path" : "PATH");
	const dirs = (env[pathKey] ?? "").split(pathApi.delimiter).filter(Boolean);
	const onPath = (name) => dirs.some((dir) => exists(pathApi.join(dir, exe(name))));
	const added = [];
	const result = { ...env };
	const bin = pathApi.join(toolsDir, "bin");
	if (!onPath("rg") && exists(pathApi.join(bin, exe("rg")))) added.push(bin);
	const verilator = pathApi.join(toolsDir, "verilator");
	if (platform !== "win32" && !onPath("verilator") && exists(pathApi.join(verilator, "bin", "verilator")) && exists(pathApi.join(verilator, "bin", "verilator_bin"))) {
		added.push(pathApi.join(verilator, "bin"));
		result.VERILATOR_ROOT = verilator;
	}
	if (added.length) result[pathKey] = [...dirs, ...added].join(pathApi.delimiter);
	return result;
}

/** Return a child-process environment that can find Icarus (Windows) and Icarus and Vivado (Linux), without changing user or system settings. */
export function withIcarusOnPath(env = process.env, options = {}) {
	const platform = options.platform ?? process.platform;
	if (platform === "linux") return withLinuxToolPaths(env, options);
	if (platform !== "win32") return { ...env };
	const pathApi = options.pathApi ?? path.win32;
	const exists = options.exists ?? existsSync;
	const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "Path";
	const currentPath = env[pathKey] ?? "";
	const dirs = currentPath.split(pathApi.delimiter).filter(Boolean);
	const hasExecutables = (dir) => exists(pathApi.join(dir, "iverilog.exe")) && exists(pathApi.join(dir, "vvp.exe"));

	// Respect a working installation already on PATH before checking the standard install locations.
	if (dirs.some(hasExecutables)) return { ...env };

	const programFiles = env.ProgramFiles;
	const programFilesX86 = env["ProgramFiles(x86)"];
	const systemDrive = env.SystemDrive || "C:";
	const candidates = [
		pathApi.join(systemDrive + "\\", "iverilog", "bin"),
		"C:\\iverilog\\bin",
		...(programFiles ? [pathApi.join(programFiles, "Icarus Verilog", "bin"), pathApi.join(programFiles, "iverilog", "bin")] : []),
		...(programFilesX86 ? [pathApi.join(programFilesX86, "Icarus Verilog", "bin"), pathApi.join(programFilesX86, "iverilog", "bin")] : []),
	];
	const normalizedDirs = new Set(dirs.map((dir) => pathApi.resolve(dir).toLowerCase()));
	const install = candidates.find((dir) => !normalizedDirs.has(pathApi.resolve(dir).toLowerCase()) && hasExecutables(dir));
	if (!install) return { ...env };
	return { ...env, [pathKey]: [...dirs, install].join(pathApi.delimiter) };
}
