import { existsSync } from "node:fs";
import path from "node:path";

/** Return a child-process environment that can find Icarus on Windows, without changing user or system settings. */
export function withIcarusOnPath(env = process.env, options = {}) {
	const platform = options.platform ?? process.platform;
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
