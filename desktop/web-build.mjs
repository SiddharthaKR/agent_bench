import { existsSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

function newestMtime(target) {
	let stat;
	try { stat = statSync(target); } catch { return 0; }
	if (!stat.isDirectory()) return stat.mtimeMs;
	let newest = 0;
	for (const entry of readdirSync(target)) newest = Math.max(newest, newestMtime(path.join(target, entry)));
	return newest;
}

/** True when web/dist is missing or older than the web sources, so a served UI would not match them. */
export function webBuildIsStale(root) {
	const built = path.join(root, "web", "dist", "index.html");
	if (!existsSync(built)) return true;
	const sources = ["src", "public", "index.html", "package.json", "vite.config.ts", "tsconfig.json"].map((name) => path.join(root, "web", name));
	return Math.max(...sources.map(newestMtime)) > statSync(built).mtimeMs;
}

/** Rebuilds web/dist when it is stale; returns the process exit code (0 when nothing to do or the build passed). */
export function ensureWebBuild(root) {
	if (!webBuildIsStale(root)) return 0;
	console.log("web/dist is missing or older than web/src: running npm run web:build.");
	const build = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "web:build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
	if (build.error) console.error(build.error);
	return build.error ? 1 : (build.status ?? 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exit(ensureWebBuild(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")));
}
