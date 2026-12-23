// One Vivado per chat session for bd_info and bd_apply's trial on a copy. Starting Vivado and opening a large block
// design takes about 100 s, and each call used to pay it again. Here one `vivado -mode tcl` stays open with one
// disposable copy of the project: bd_info reads it, a bd_apply trial changes it, and the copy's design files are put
// back from the project before the next call. The real project is never opened here: bd_apply applies an approved
// change with its own one-shot batch run, as before. If this Vivado cannot start or dies, the call falls back to that
// one-shot path; AGENT_BENCH_BD_SESSION=off turns this off.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { killTree } from "./exec.ts";

const MAX_CHARS = 2_000_000;
const START_MS = 300_000;
const IDLE_MS = 15 * 60_000;

/** What one command in the shared Vivado gave back, in the shape runVivado gives (code 0 = the script ran to its end). */
export interface ShellResult { code: number | null; output: string; timedOut: boolean; aborted?: boolean; spawnError?: string; died?: boolean }

/** A disposable project copy, as block_design.ts makes it. */
export interface ProjectCopy { root: string; xpr: string; bd: string; dispose: () => Promise<void> }

const live = new Set<ChildProcess>();
/** Folders of the project copies the shared Vivados have open. */
const liveCopies = new Set<string>();
let exitHook = false;
/**
 * Vivado must not outlive the app: on exit, end every shared Vivado and delete its copy (synchronously, the only way
 * left at exit). A hard kill of the app runs no code, so it can leave both behind.
 */
function hookExit(): void {
	if (exitHook) return;
	exitHook = true;
	process.once("exit", () => {
		for (const child of live) {
			if (child.pid === undefined) continue;
			try {
				if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
				else process.kill(-child.pid, "SIGTERM");
			} catch { /* already gone */ }
		}
		for (const root of liveCopies) { try { rmSync(root, { recursive: true, force: true }); } catch { /* in use */ } }
	});
}

/** Braces quote a path for Tcl; a path with a brace cannot be quoted safely. */
export function tclBraced(abs: string): string {
	const slashed = abs.replace(/\\/g, "/");
	if (/[{}]/.test(slashed)) throw new Error(`the path ${slashed} contains a brace, which Vivado's Tcl cannot be given safely`);
	return `{${slashed}}`;
}

/** `vivado -mode tcl` fed through stdin. Each command is a script file sourced inside catch, ended by a marker line. */
export class VivadoShell {
	private child: ChildProcess;
	private buffer = "";
	private waiter?: { token: string; resolve: (r: ShellResult) => void };
	private closed = false;
	private count = 0;

	private constructor(child: ChildProcess) {
		this.child = child;
		live.add(child);
		hookExit();
		const append = (chunk: Buffer) => {
			this.buffer = (this.buffer + chunk.toString("utf8")).slice(-MAX_CHARS);
			this.check();
		};
		child.stdout?.on("data", append);
		child.stderr?.on("data", append);
		child.stdin?.on("error", () => { /* a dead Vivado is reported by close */ });
		child.on("close", () => {
			this.closed = true;
			live.delete(child);
			const pending = this.waiter;
			this.waiter = undefined;
			pending?.resolve({ code: null, output: this.take(), timedOut: false, died: true });
		});
	}

	get alive(): boolean { return !this.closed; }

	/** Starts Vivado and waits until it answers; an error text when it cannot start. */
	static async start(vivado: string, cwd: string, logFile: string, signal?: AbortSignal, startMs = START_MS): Promise<VivadoShell | { error: string }> {
		const args = ["-mode", "tcl", "-nojournal", "-log", logFile];
		let child: ChildProcess;
		try {
			const batch = process.platform === "win32" && /\.(bat|cmd)$/i.test(vivado);
			child = batch
				? spawn("cmd.exe", ["/d", "/s", "/c", `"${[vivado, ...args].map((a) => `"${a}"`).join(" ")}"`], { cwd, shell: false, windowsHide: true, windowsVerbatimArguments: true, stdio: ["pipe", "pipe", "pipe"] })
				: spawn(vivado, args, { cwd, shell: false, windowsHide: true, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
		} catch (error) { return { error: String(error) }; }
		const shell = new VivadoShell(child);
		const spawnError = await new Promise<string | undefined>((resolve) => {
			child.once("error", (error) => resolve(error.message));
			child.once("spawn", () => resolve(undefined));
		});
		if (spawnError) { await shell.kill(); return { error: spawnError }; }
		const ready = await shell.send("", startMs, signal, true);
		if (ready.code !== 0) {
			await shell.kill();
			return { error: ready.died ? `Vivado stopped while starting: ${lastLines(ready.output)}` : ready.timedOut ? `Vivado did not start within ${startMs / 1000} s` : "stopped" };
		}
		return shell;
	}

	/** Runs a Tcl script (written to scriptFile) and resolves when it ends; a timeout or abort ends this Vivado. */
	async exec(script: string, scriptFile: string, timeoutMs: number, signal?: AbortSignal): Promise<ShellResult> {
		if (this.closed) return { code: null, output: "", timedOut: false, died: true };
		await mkdir(path.dirname(scriptFile), { recursive: true });
		await writeFile(scriptFile, script);
		return this.send(scriptFile, timeoutMs, signal, false);
	}

	private send(scriptFile: string, timeoutMs: number, signal: AbortSignal | undefined, ready: boolean): Promise<ShellResult> {
		const token = `${randomUUID().slice(0, 8)}${++this.count}`;
		this.buffer = "";
		return new Promise((resolve) => {
			let settled = false;
			const finish = (result: ShellResult) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", stop);
				resolve(result);
			};
			const stop = () => { finish({ code: null, output: this.take(), timedOut: false, aborted: true }); void this.kill(); };
			const timer = setTimeout(() => { finish({ code: null, output: this.take(), timedOut: true }); void this.kill(); }, timeoutMs);
			this.waiter = { token, resolve: finish };
			if (signal?.aborted) { stop(); return; }
			signal?.addEventListener("abort", stop, { once: true });
			const line = ready
				// The marker is built from a variable, so an echo of this input line never matches it.
				? `set __ab_rc 0; puts "AB_END ${token} $__ab_rc"; flush stdout\n`
				// return (code 2) from the script's top level counts as a normal end.
				: `set __ab_rc [catch {source -notrace ${tclBraced(scriptFile)}} __ab_msg]; puts "\\nAB_END ${token} $__ab_rc [string map {\\n { }} $__ab_msg]"; flush stdout\n`;
			this.child.stdin?.write(line);
		});
	}

	private check(): void {
		if (!this.waiter) return;
		const match = new RegExp(`AB_END ${this.waiter.token} (\\d+)([^\\r\\n]*)`).exec(this.buffer);
		if (!match) return;
		const output = this.buffer.slice(0, match.index).replace(/^(?:Vivado% )+/gm, "");
		const rc = Number(match[1]);
		const message = match[2]!.trim();
		this.buffer = "";
		const { resolve } = this.waiter;
		this.waiter = undefined;
		resolve({ code: rc === 0 || rc === 2 ? 0 : 1, output: rc === 0 || rc === 2 || !message ? output : `${output}\nERROR: ${message}`, timedOut: false });
	}

	private take(): string {
		const output = this.buffer;
		this.buffer = "";
		return output;
	}

	async kill(): Promise<void> {
		if (this.closed) return;
		try { this.child.stdin?.end(); } catch { /* closed */ }
		await killTree(this.child).catch(() => undefined);
	}
}

function lastLines(output: string): string {
	return output.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 300);
}

const sha = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex");

interface Opened { target: string; key: string; copy: ProjectCopy; bdAbs: string; dirty: boolean }

/** Which design a call is for and how to copy its project. */
export interface BdCall {
	vivado: string;
	workspace: string;
	xprAbs: string;
	bdAbs: string;
	makeCopy: () => Promise<ProjectCopy>;
	/** Folder for this call's scripts. */
	dir: string;
	timeoutMs: number;
	signal?: AbortSignal;
}

/**
 * The session's shared Vivado. Calls run one at a time. undefined from info() or trial() means "use the one-shot path":
 * this Vivado could not start, or died during the call.
 */
export class BdVivado {
	private shell?: VivadoShell;
	private opened?: Opened;
	private failed = false;
	private queue: Promise<unknown> = Promise.resolve();
	private idle?: NodeJS.Timeout;
	/** For tests and the log: how many times Vivado was started and the design opened. */
	readonly stats = { starts: 0, opens: 0, restores: 0, restarts: 0 };

	// Written out in full: the task runners start with plain Node, which cannot read a parameter property.
	private readonly options: { idleMs?: number; startMs?: number };

	constructor(options: { idleMs?: number; startMs?: number } = {}) {
		this.options = options;
	}

	get usable(): boolean { return !this.failed && process.env.AGENT_BENCH_BD_SESSION !== "off"; }

	/** Runs `script` (bd_info's read) with the copy open and unchanged. */
	info(call: BdCall, script: string): Promise<ShellResult | undefined> {
		return this.serial(async () => {
			const ready = await this.ready(call);
			if (!ready.ok) return ready.result;
			return this.command(call, script, "bd_info.session.tcl");
		});
	}

	/** Runs a bd_apply trial script on the copy; the copy is put back before the next call. */
	trial(call: BdCall, script: (copy: ProjectCopy) => string): Promise<ShellResult | undefined> {
		return this.serial(async () => {
			const ready = await this.ready(call);
			if (!ready.ok) return ready.result;
			this.opened!.dirty = true;
			return this.command(call, script(this.opened!.copy), "apply.session.tcl");
		});
	}

	async close(): Promise<void> {
		if (this.idle) clearTimeout(this.idle);
		this.idle = undefined;
		await this.queue.catch(() => undefined);
		await this.reset();
	}

	private serial<T>(task: () => Promise<T>): Promise<T> {
		const next = this.queue.catch(() => undefined).then(async () => {
			if (this.idle) clearTimeout(this.idle);
			try { return await task(); }
			finally { this.armIdle(); }
		});
		this.queue = next;
		return next;
	}

	private armIdle(): void {
		if (this.idle) clearTimeout(this.idle);
		if (!this.shell) return;
		this.idle = setTimeout(() => { void this.serial(() => this.reset()); }, this.options.idleMs ?? IDLE_MS);
		this.idle.unref?.();
	}

	/** Ends this Vivado and drops the copy. */
	private async reset(): Promise<void> {
		const { shell, opened } = this;
		this.shell = undefined;
		this.opened = undefined;
		await shell?.kill();
		await opened?.copy.dispose().catch(() => undefined);
	}

	/** One command; a death sends the call to the one-shot path and keeps this session on it. */
	private async command(call: BdCall, script: string, file: string): Promise<ShellResult | undefined> {
		const result = await this.shell!.exec(script, path.join(call.dir, file), call.timeoutMs, call.signal);
		if (result.died) { this.failed = true; await this.reset(); return undefined; }
		if (result.timedOut || result.aborted) await this.reset();
		return result;
	}

	/** Vivado running, this design's copy open, its design files as in the project. */
	private async ready(call: BdCall): Promise<{ ok: true } | { ok: false; result: ShellResult | undefined }> {
		if (!this.usable) return { ok: false, result: undefined };
		if (!this.shell?.alive) {
			await this.reset();
			const logDir = path.join(call.workspace, ".agentbench", "bd");
			await mkdir(logDir, { recursive: true });
			const started = await VivadoShell.start(call.vivado, os.tmpdir(), path.join(logDir, "vivado-session.log"), call.signal, this.options.startMs);
			if ("error" in started) {
				if (call.signal?.aborted) return { ok: false, result: { code: null, output: "", timedOut: false, aborted: true } };
				this.failed = true;
				return { ok: false, result: undefined };
			}
			this.shell = started;
			this.stats.starts++;
		}
		const target = `${call.xprAbs}\u0000${call.bdAbs}`;
		const key = `${await sha(call.bdAbs)}:${await sha(call.xprAbs)}`;
		if (this.opened && (this.opened.target !== target || this.opened.key !== key)) {
			// The project changed (an approved bd_apply, or the user): restart with a new copy. Closing a changed
			// design in place is not safe in every case (see restore).
			return this.restart(call);
		}
		if (!this.opened) {
			const made = await call.makeCopy();
			hookExit();
			liveCopies.add(made.root);
			const copy: ProjectCopy = { ...made, dispose: () => { liveCopies.delete(made.root); return made.dispose(); } };
			const opened = await this.command(call, `open_project ${tclBraced(copy.xpr)}\nopen_bd_design ${tclBraced(copy.bd)}\n`, "open.session.tcl");
			if (!opened || opened.code !== 0) {
				await copy.dispose().catch(() => undefined);
				await this.reset();
				return { ok: false, result: opened };
			}
			this.opened = { target, key, copy, bdAbs: call.bdAbs, dirty: false };
			this.stats.opens++;
			return { ok: true };
		}
		if (this.opened.dirty) {
			const restored = await this.restore(call);
			if (restored === "restart") return this.restart(call);
			if (restored !== "ok") return { ok: false, result: restored };
		}
		return { ok: true };
	}

	/** A fresh Vivado and a new copy; used when the open copy cannot be trusted. */
	private async restart(call: BdCall): Promise<{ ok: true } | { ok: false; result: ShellResult | undefined }> {
		await this.reset();
		this.stats.restarts++;
		return this.ready(call);
	}

	/**
	 * Puts the open copy back exactly as in the project: close the design unsaved, copy its folder again, open it.
	 * The design is closed by its own name: a configured System ILA opens an internal design too, and closing the
	 * list of all open designs as one argument fails (and closing them one by one crashed Vivado 2025.2). Anything
	 * still open afterwards means the copy cannot be trusted, so the caller restarts Vivado.
	 */
	private async restore(call: BdCall): Promise<"ok" | "restart" | ShellResult | undefined> {
		const { copy } = this.opened!;
		const name = path.basename(copy.bd, path.extname(copy.bd));
		if (!/^[\w.-]+$/.test(name)) return "restart";
		const closed = await this.command(call, `close_bd_design [get_bd_designs ${name}]\nif {[llength [get_bd_designs -quiet]]} { error "still open: [get_bd_designs -quiet]" }\n`, "restore.session.tcl");
		if (!closed || closed.timedOut || closed.aborted) return closed;
		if (closed.code !== 0) return "restart";
		try {
			const copyDir = path.dirname(copy.bd);
			await rm(copyDir, { recursive: true, force: true });
			await cp(path.dirname(call.bdAbs), copyDir, { recursive: true });
		} catch { return "restart"; }
		const reopened = await this.command(call, `open_bd_design ${tclBraced(copy.bd)}\n`, "restore.session.tcl");
		if (!reopened || reopened.timedOut || reopened.aborted) return reopened;
		if (reopened.code !== 0) return "restart";
		this.opened!.dirty = false;
		this.stats.restores++;
		return "ok";
	}
}
