import { execFile, type ChildProcess, type ExecFileOptions } from "node:child_process";
import { rm } from "node:fs/promises";
import { killTree } from "../src/tools/exec.ts";

/**
 * Codex reviews 9-10 (CR-13): the child processes a test starts in a temporary folder. When the test times out under
 * load, its cleanup stops them (with everything they started) before removing the folder, instead of failing again with
 * EBUSY next to the timeout. The timeout itself is still reported.
 */
export function childTracker() {
	const children = new Set<ChildProcess>();
	const run = (file: string, args: readonly string[], options: ExecFileOptions = {}) =>
		new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
			const child = execFile(file, args, { ...options, encoding: "utf8" }, (error, stdout, stderr) => {
				children.delete(child);
				if (error) reject(Object.assign(error, { stdout, stderr }));
				else resolve({ stdout: String(stdout), stderr: String(stderr) });
			});
			children.add(child);
		});
	const stop = async () => {
		for (const child of [...children]) {
			if (child.exitCode === null && child.signalCode === null) {
				const exited = new Promise<void>((resolve) => { child.once("exit", () => resolve()); setTimeout(resolve, 5000); });
				await killTree(child);
				await exited;
			}
			children.delete(child);
		}
	};
	return { run, stop, get running() { return children.size; } };
}

/** Removes a test folder, retrying while Windows still releases files of processes that just ended. */
export function removeTestDir(dir: string): Promise<void> {
	return rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
