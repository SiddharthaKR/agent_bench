import { mkdtemp, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { childTracker, removeTestDir } from "./child-cleanup.ts";

// The heavy isolation tests (eval-isolation, starters) run tsc, a web build and vitest in a temporary copy. When one timed
// out under suite load, its cleanup removed the copy while those processes still ran, and the case also failed with EBUSY
// (chain-6, chain-7). The tracker stops a test's process tree before the folder is removed.
it("stops a running child and the process it started, so the folder it works in can be removed", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "child-cleanup-"));
	const script = path.join(dir, "hold.js");
	await writeFile(script, "const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: process.cwd(), stdio: 'ignore' }); setInterval(() => {}, 1000);\n");
	const tracker = childTracker();
	const running = tracker.run(process.execPath, [script], { cwd: dir }).catch(() => undefined);
	await new Promise((r) => setTimeout(r, 1500));
	expect(tracker.running).toBe(1);
	await tracker.stop();
	await running;
	expect(tracker.running).toBe(0);
	await removeTestDir(dir);
	await expect(stat(dir)).rejects.toThrow();
}, 20_000);
