import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureWebBuild } from "./web-build.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveElectronBin() {
	try {
		const resolved = createRequire(import.meta.url)("electron");
		if (typeof resolved === "string" && resolved) return resolved;
	} catch { /* Fall back to .bin shim if electron package entry cannot be resolved. */ }
	return path.join(root, "node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");
}

const buildStatus = ensureWebBuild(root);
if (buildStatus !== 0) process.exit(buildStatus);

const electronBin = resolveElectronBin();
const run = spawnSync(electronBin, [".", ...process.argv.slice(2)], { cwd: root, stdio: "inherit", shell: false });
if (run.error) {
	console.error(run.error);
	process.exit(1);
}
process.exit(run.status ?? 1);
