// Detached watchdog for the A3.1 matrix. Resumable: the driver skips trials that already have trial.json.
//   A31_LIVE=1 node evals/a31/run-matrix.mjs <outDir> <graderEntry>
// Removes a stale lock left by a dead process, runs the matrix, kills it if nothing in outDir changes for 50 minutes, and exits
// non-zero (never retries, never patches) so an infrastructure defect is reported rather than hidden.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
const [out, grader] = [resolve(process.argv[2]), process.argv[3]];
const lock = resolve(import.meta.dirname, "../../runs/.local-model.lock");
if (existsSync(lock)) {
	let alive = false;
	try { process.kill(JSON.parse(readFileSync(lock, "utf8")).pid, 0); alive = true; } catch { /* dead */ }
	if (alive) { console.error("lock held by a live process; stopping"); process.exit(3); }
	rmSync(lock, { force: true });
}
const newest = (d) => { let m = 0; for (const e of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) { const p = join(d, e.name); m = Math.max(m, statSync(p).mtimeMs, e.isDirectory() ? newest(p) : 0); } return m; };
const child = spawn(process.execPath, ["--import", "tsx", resolve(import.meta.dirname, "driver.ts"), "matrix", "--out", out, "--grader", grader], { stdio: "inherit", env: process.env, cwd: resolve(import.meta.dirname, "../..") });
let last = Date.now();
const timer = setInterval(() => {
	const m = newest(out); if (m > last) last = m;
	if (Date.now() - last > 50 * 60_000) { console.error("WATCHDOG: no progress for 50 minutes; killing the matrix"); spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"]); }
}, 60_000);
child.on("exit", (code) => { clearInterval(timer); rmSync(lock, { force: true }); console.error(`matrix exited ${code}`); process.exit(code ?? 1); });
