import { mkdirSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const PREFIX = "ab-vitest-";
const KEYS = ["TEMP", "TMP", "TMPDIR"];
const remove = (dir) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still in use: the next run clears it */ } };

function running(pid) {
	try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

/** Gives the run one temporary folder, so whatever its tests leave behind goes with it. Returns the cleanup. */
export function startRunTemp(base = os.tmpdir()) {
	// An interrupted run never reaches its cleanup: remove folders whose run is no longer alive.
	for (const name of readdirSync(base)) {
		const pid = name.startsWith(PREFIX) ? Number(name.slice(PREFIX.length)) : 0;
		if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && !running(pid)) remove(path.join(base, name));
	}
	const dir = path.join(base, PREFIX + process.pid);
	mkdirSync(dir, { recursive: true });
	const saved = KEYS.map((key) => [key, process.env[key]]);
	for (const key of KEYS) process.env[key] = dir;
	return () => {
		for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
		remove(dir);
	};
}

/** Vitest global setup: runs once before the workers start; the returned function runs after the last one. */
export default () => startRunTemp();
