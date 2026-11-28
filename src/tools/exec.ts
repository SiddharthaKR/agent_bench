import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import type { Exec, ExecResult } from "../types.ts";

const MAX_CHARS = 200_000;

export function spawnShell(command: string, cwd: string): ChildProcessByStdio<null, Readable, Readable> {
	if (process.platform === "win32") {
		return spawn("cmd.exe", ["/d", "/s", "/c", `"${command}"`], {
			cwd,
			shell: false,
			windowsHide: true,
			windowsVerbatimArguments: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
	}
	return spawn("/bin/sh", ["-c", command], {
		cwd,
		shell: false,
		detached: true, // its own process group, so killTree can stop the shell's children too
		stdio: ["ignore", "pipe", "pipe"],
	});
}

/** Stops a shell and everything it started (a Vivado or simulator run, not just the shell). */
export function killTree(child: { pid?: number; kill: () => boolean }): void {
	if (child.pid === undefined) return;
	try {
		if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
		else process.kill(-child.pid, "SIGTERM");
	} catch { child.kill(); }
}

export function runShellCommand(
	command: string,
	options: { cwd: string; timeoutMs: number; signal?: AbortSignal },
): Promise<ExecResult> {
	return new Promise<ExecResult>((resolve) => {
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let done = false;
		let timer: NodeJS.Timeout | undefined;

		let child: ReturnType<typeof spawnShell>;
		const finish = (result: ExecResult) => {
			if (done) return;
			done = true;
			if (timer) clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			resolve(result);
		};

		try {
			child = spawnShell(command, options.cwd);
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			finish({ code: null, stdout, stderr: String(err), timedOut: false, notFound: code === "ENOENT" });
			return;
		}

		function onAbort() {
			killTree(child);
		}

		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		// Keep the end of long logs: tool errors and summaries are printed last.
		child.stdout.on("data", (d: string) => {
			stdout = (stdout + d).slice(-MAX_CHARS);
		});
		child.stderr.on("data", (d: string) => {
			stderr = (stderr + d).slice(-MAX_CHARS);
		});
		child.on("error", (err: NodeJS.ErrnoException) => {
			finish({ code: null, stdout, stderr: stderr || String(err.message), timedOut, notFound: err.code === "ENOENT" });
		});
		child.on("close", (code) => {
			finish({ code: timedOut ? null : code, stdout, stderr, timedOut, notFound: false });
		});

		timer = setTimeout(() => {
			timedOut = true;
			killTree(child);
		}, options.timeoutMs);
		if (options.signal) {
			if (options.signal.aborted) killTree(child);
			else options.signal.addEventListener("abort", onAbort, { once: true });
		}
	});
}

export const realExec: Exec = (command, args, options) =>
	new Promise<ExecResult>((resolve) => {
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let done = false;
		let timer: NodeJS.Timeout | undefined;

		const finish = (result: ExecResult) => {
			if (done) return;
			done = true;
			if (timer) clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			resolve(result);
		};

		let child;
		try {
			child = spawn(command, args, { cwd: options.cwd, shell: false, windowsHide: true });
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			finish({ code: null, stdout, stderr: String(err), timedOut: false, notFound: code === "ENOENT" });
			return;
		}

		const kill = () => {
			try {
				child.kill();
			} catch {
				// already gone
			}
		};
		function onAbort() {
			kill();
		}

		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (d: string) => {
			if (stdout.length < MAX_CHARS) stdout = (stdout + d).slice(0, MAX_CHARS);
		});
		child.stderr.on("data", (d: string) => {
			if (stderr.length < MAX_CHARS) stderr = (stderr + d).slice(0, MAX_CHARS);
		});
		child.on("error", (err: NodeJS.ErrnoException) => {
			finish({ code: null, stdout, stderr: stderr || String(err.message), timedOut, notFound: err.code === "ENOENT" });
		});
		child.on("close", (code) => {
			finish({ code: timedOut ? null : code, stdout, stderr, timedOut, notFound: false });
		});

		timer = setTimeout(() => {
			timedOut = true;
			kill();
		}, options.timeoutMs);
		if (options.signal) {
			if (options.signal.aborted) kill();
			else options.signal.addEventListener("abort", onAbort, { once: true });
		}
	});
