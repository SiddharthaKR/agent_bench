import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, "..");

function pathKey(env) {
	return Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "Path";
}

/** Prefer a native Git Bash over the Windows WSL app alias for shell-based tests. */
export function withGitBashOnPath(env = process.env, options = {}) {
	const exists = options.exists ?? existsSync;
	const pathApi = options.pathApi ?? path.win32;
	const key = pathKey(env);
	const dirs = String(env[key] ?? "").split(pathApi.delimiter).filter(Boolean);
	const programFiles = env.ProgramFiles ?? "C:\\Program Files";
	const programFilesX86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
	const candidates = [
		pathApi.join(programFiles, "Git", "bin"),
		pathApi.join(programFiles, "Git", "usr", "bin"),
		pathApi.join(programFilesX86, "Git", "bin"),
		pathApi.join(programFilesX86, "Git", "usr", "bin"),
	].filter((dir) => exists(pathApi.join(dir, "bash.exe")));
	if (!candidates.length) return { ...env };
	const normalized = new Set(candidates.map((dir) => pathApi.resolve(dir).toLowerCase()));
	return { ...env, [key]: [...candidates, ...dirs.filter((dir) => !normalized.has(pathApi.resolve(dir).toLowerCase()))].join(pathApi.delimiter) };
}

export function buildWindowsTestEnv(env = process.env, options = {}) {
	return withIcarusOnPath(withGitBashOnPath(env, options), { ...options, platform: "win32" });
}

function version(command, args, env) {
	const result = spawnSync(command, args, { env, encoding: "utf8", windowsHide: true });
	return result.status === 0 ? String(result.stdout || result.stderr).trim().split(/\r?\n/, 1)[0] : "not found (dependent tests may skip)";
}

export function main(args = process.argv.slice(2)) {
	if (process.platform !== "win32") {
		console.error("test:windows is for Windows. Use npm test on this platform.");
		return 2;
	}
	const env = buildWindowsTestEnv(process.env);
	console.log(`Git Bash: ${version("bash", ["--version"], env)}`);
	console.log(`Icarus: ${version("iverilog", ["-V"], env)}`);
	const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
	if (!existsSync(vitest)) {
		console.error("node_modules is missing. Run npm install first.");
		return 2;
	}
	const defaults = ["run", "--exclude=.claude/**", "--testTimeout=60000", "--hookTimeout=60000"];
	const result = spawnSync(process.execPath, [vitest, ...defaults, ...args], { cwd: root, env, stdio: "inherit", windowsHide: true });
	return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
