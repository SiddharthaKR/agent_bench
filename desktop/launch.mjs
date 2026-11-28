import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distIndex = path.join(root, "web", "dist", "index.html");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

function resolveElectronBin() {
	try {
		const resolved = createRequire(import.meta.url)("electron");
		if (typeof resolved === "string" && resolved) return resolved;
	} catch { /* Fall back to .bin shim if electron package entry cannot be resolved. */ }
	return path.join(root, "node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");
}

if (!existsSync(distIndex)) {
	const build = spawnSync(npmCmd, ["run", "web:build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
	if (build.error || build.status !== 0) {
		if (build.error) console.error(build.error);
		process.exit(build.status ?? 1);
	}
}

const electronBin = resolveElectronBin();
const run = spawnSync(electronBin, ["."], { cwd: root, stdio: "inherit", shell: false });
if (run.error) {
	console.error(run.error);
	process.exit(1);
}
process.exit(run.status ?? 1);
