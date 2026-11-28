import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distIndex = path.join(root, "web", "dist", "index.html");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const electronBin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");

if (!existsSync(distIndex)) {
	const build = spawnSync(npmCmd, ["run", "web:build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
	if (build.status !== 0) process.exit(build.status ?? 1);
}

const run = spawnSync(electronBin, ["."], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
process.exit(run.status ?? 0);
