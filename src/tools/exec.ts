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

export interface KillTreeResult {
	ok: boolean;
	error?: string;
}

/** Stops a shell and everything it started (a Vivado or simulator run, not just the shell). */
export function killTree(
	child: { pid?: number; kill: () => boolean },
	options?: { spawnFn?: typeof spawn; timeoutMs?: number; platform?: NodeJS.Platform },
): Promise<KillTreeResult> {
	if (child.pid === undefined) return Promise.resolve({ ok: true });
	const platform = options?.platform ?? process.platform;
	if (platform !== "win32") {
		try {
			process.kill(-child.pid, "SIGTERM");
			return Promise.resolve({ ok: true });
		} catch (err) {
			try { child.kill(); } catch { /* ignore fallback kill error */ }
			return Promise.resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
		}
	}
	return new Promise<KillTreeResult>((resolve) => {
		let settled = false;
		let output = "";
		let timer: NodeJS.Timeout | undefined;
		const finish = (result: KillTreeResult) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			resolve(result);
		};
		let killer: ReturnType<typeof spawn>;
		try {
			killer = (options?.spawnFn ?? spawn)("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
				windowsHide: true,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (err) {
			try { child.kill(); } catch { /* ignore fallback kill error */ }
			finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
			return;
		}
		const append = (chunk: Buffer | string) => {
			output = (output + String(chunk)).slice(-1000);
		};
		killer.stdout?.on("data", append);
		killer.stderr?.on("data", append);
		killer.on("error", (err) => {
			try { child.kill(); } catch { /* ignore fallback kill error */ }
			finish({ ok: false, error: err.message });
		});
		killer.on("close", (code) => {
			if (code === 0) {
				finish({ ok: true });
				return;
			}
			try { child.kill(); } catch { /* ignore fallback kill error */ }
			finish({ ok: false, error: output.trim() || `taskkill exited with code ${code ?? "null"}.` });
		});
		timer = setTimeout(() => {
			try { killer.kill(); } catch { /* ignore */ }
			try { child.kill(); } catch { /* ignore fallback kill error */ }
			finish({ ok: false, error: "taskkill timed out." });
		}, options?.timeoutMs ?? 3000);
	});
}

export function runShellCommand(
	command: string,
	options: { cwd: string; timeoutMs: number; signal?: AbortSignal; killGraceMs?: number; killTreeFn?: typeof killTree },
): Promise<ExecResult> {
	return new Promise<ExecResult>((resolve) => {
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let done = false;
		let stopping = false;
		let timer: NodeJS.Timeout | undefined;
		let graceTimer: NodeJS.Timeout | undefined;

		let child: ReturnType<typeof spawnShell>;
		const finish = (result: ExecResult) => {
			if (done) return;
			done = true;
			if (timer) clearTimeout(timer);
			if (graceTimer) clearTimeout(graceTimer);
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

		const stopChild = () => {
			if (stopping || done) return;
			stopping = true;
			void (options.killTreeFn ?? killTree)(child).then((res) => {
				if (done) return;
				if (!res.ok) {
					const note = `Failed to stop process tree: ${res.error ?? "unknown error"}`;
					stderr = (stderr ? `${stderr}\n${note}` : note).slice(-MAX_CHARS);
				}
				graceTimer = setTimeout(() => {
					if (done) return;
					child.stdout.destroy();
					child.stderr.destroy();
					finish({ code: null, stdout, stderr, timedOut, notFound: false });
				}, options.killGraceMs ?? 2000);
			});
		};

		function onAbort() {
			stopChild();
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
			stopChild();
		}, options.timeoutMs);
		if (options.signal) {
			if (options.signal.aborted) stopChild();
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
