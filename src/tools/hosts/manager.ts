import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HostConfig } from "../../config.ts";
import type { ExecResult, ToolContext } from "../../types.ts";
import { killTree, realExec, runShellCommand } from "../exec.ts";

export type ProcBackend = "tmux" | "screen" | "nohup" | "win32";

export interface ProcRecord {
	name: string;
	host: string;
	backend: ProcBackend;
}

export type HostToolContext = ToolContext & {
	hosts?: Record<string, HostConfig>;
	askRemote?: boolean;
	hostManager?: HostManager;
	vivadoLogDigest?: boolean;
	/** Tool call IDs already approved by the session UI proposal flow. */
	approvedHostCommands?: Set<string>;
};

const MAX_FETCH_BYTES = 50 * 1024 * 1024;
const PROC_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const POLL_MS = 250;

export function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function validateProcName(name: string): string | undefined {
	if (!PROC_NAME_RE.test(name)) {
		return `Invalid process name "${name}". Use 1 to 64 letters, digits, dots, underscores or hyphens.`;
	}
	return undefined;
}

export function resolveHost(hostName: string, ctx: HostToolContext): { ok: true; host: HostConfig } | { ok: false; error: string } {
	const name = hostName.trim();
	if (!name) return { ok: false, error: "Give a host name." };
	const host = ctx.hosts?.[name];
	if (!host) {
		return { ok: false, error: `Unknown host "${name}". Add it to hosts in config.json or config.local.json.` };
	}
	return { ok: true, host };
}

export async function runOnHost(
	host: HostConfig,
	cmd: string,
	ctx: ToolContext,
	timeoutMs: number,
): Promise<ExecResult> {
	if (host.ssh) {
		return ctx.exec(
			"ssh",
			["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host.ssh, cmd],
			{ cwd: ctx.workspace, timeoutMs, signal: ctx.signal },
		);
	}
	if (ctx.exec === realExec) {
		return runShellCommand(cmd, { cwd: ctx.workspace, timeoutMs, signal: ctx.signal });
	}
	const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
	const args = process.platform === "win32" ? ["/d", "/s", "/c", cmd] : ["-c", cmd];
	return ctx.exec(shell, args, { cwd: ctx.workspace, timeoutMs, signal: ctx.signal });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) { resolve(); return; }
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		function onAbort() {
			clearTimeout(timer);
			resolve();
		}
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function localWinProcDir(): string {
	return path.join(os.homedir(), ".agentbench", "proc");
}

function isWinPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export class HostManager {
	private readonly workspace: string;
	private readonly started = new Map<string, ProcRecord>();
	private readonly registryPath: string;

	constructor(workspace: string) {
		this.workspace = path.resolve(workspace);
		this.registryPath = path.join(this.workspace, ".agentbench", "hosts-proc.json");
	}

	private async loadRegistry(): Promise<Record<string, ProcRecord>> {
		try {
			const raw = await readFile(this.registryPath, "utf8");
			return JSON.parse(raw) as Record<string, ProcRecord>;
		} catch {
			return {};
		}
	}

	private async saveRecord(record: ProcRecord): Promise<void> {
		this.started.set(record.name, record);
		const reg = await this.loadRegistry();
		reg[record.name] = record;
		await mkdir(path.dirname(this.registryPath), { recursive: true });
		await writeFile(this.registryPath, JSON.stringify(reg, null, "\t") + "\n", "utf8");
	}

	private async removeRecord(name: string): Promise<void> {
		this.started.delete(name);
		const reg = await this.loadRegistry();
		if (Object.hasOwn(reg, name)) {
			delete reg[name];
			await mkdir(path.dirname(this.registryPath), { recursive: true });
			await writeFile(this.registryPath, JSON.stringify(reg, null, "\t") + "\n", "utf8");
		}
	}

	private async resolveProcess(name: string, ctx: HostToolContext): Promise<{ ok: true; record: ProcRecord; host: HostConfig } | { ok: false; error: string }> {
		const badName = validateProcName(name);
		if (badName) return { ok: false, error: badName };
		let record = this.started.get(name);
		if (!record) {
			const reg = await this.loadRegistry();
			record = reg[name];
		}
		if (record) {
			const host = ctx.hosts?.[record.host];
			if (!host) return { ok: false, error: `Host "${record.host}" for process "${name}" is not configured.` };
			return { ok: true, record, host };
		}
		// Fallback: probe configured hosts for ~/.agentbench/proc/<name>.kind or .pid
		for (const [hostName, host] of Object.entries(ctx.hosts ?? {})) {
			if (!host.ssh && process.platform === "win32" && ctx.exec === realExec) {
				try {
					const kind = (await readFile(path.join(localWinProcDir(), `${name}.kind`), "utf8")).trim() as ProcBackend;
					return { ok: true, record: { name, host: hostName, backend: kind || "win32" }, host };
				} catch {
					continue;
				}
			}
			const probe = await runOnHost(
				host,
				`if [ -f "$HOME/.agentbench/proc/${name}.kind" ]; then cat "$HOME/.agentbench/proc/${name}.kind"; elif [ -f "$HOME/.agentbench/proc/${name}.pid" ]; then echo nohup; fi`,
				ctx,
				10_000,
			);
			const kind = probe.stdout.trim() as ProcBackend;
			if (probe.code === 0 && (kind === "tmux" || kind === "screen" || kind === "nohup")) {
				const found: ProcRecord = { name, host: hostName, backend: kind };
				this.started.set(name, found);
				return { ok: true, record: found, host };
			}
		}
		return { ok: false, error: `No running or recorded process named "${name}".` };
	}

	async start(
		hostName: string,
		cmd: string,
		name: string,
		ctx: HostToolContext,
		ready?: string,
		readySeconds = 30,
	): Promise<{ ok: boolean; text: string }> {
		const badName = validateProcName(name);
		if (badName) return { ok: false, text: badName };
		const resolved = resolveHost(hostName, ctx);
		if (!resolved.ok) return { ok: false, text: resolved.error };
		const { host } = resolved;

		const isLocalWin = !host.ssh && process.platform === "win32" && ctx.exec === realExec;
		let backend: ProcBackend;

		if (isLocalWin) {
			const dir = localWinProcDir();
			await mkdir(dir, { recursive: true });
			const pidPath = path.join(dir, `${name}.pid`);
			const logPath = path.join(dir, `${name}.log`);
			const kindPath = path.join(dir, `${name}.kind`);
			try {
				const existingPid = Number((await readFile(pidPath, "utf8")).trim());
				if (Number.isInteger(existingPid) && existingPid > 0 && isWinPidAlive(existingPid)) {
					return { ok: false, text: `Process "${name}" is already running (PID ${existingPid}).` };
				}
			} catch { /* not running */ }
			await writeFile(logPath, "", "utf8");
			const outFd = openSync(logPath, "a");
			try {
				const child = spawn("cmd.exe", ["/d", "/s", "/c", `"${cmd}"`], {
					cwd: ctx.workspace,
					detached: true,
					windowsHide: true,
					windowsVerbatimArguments: true,
					stdio: ["ignore", outFd, outFd],
				});
				child.unref();
				if (!child.pid) return { ok: false, text: `Failed to start "${name}".` };
				await writeFile(pidPath, String(child.pid), "utf8");
				await writeFile(kindPath, "win32", "utf8");
			} finally {
				closeSync(outFd);
			}
			backend = "win32";
		} else {
			const procDir = `"$HOME/.agentbench/proc"`;
			const pidFile = `"$HOME/.agentbench/proc/${name}.pid"`;
			const logFile = `"$HOME/.agentbench/proc/${name}.log"`;
			const kindFile = `"$HOME/.agentbench/proc/${name}.kind"`;
			const session = `ab-${name}`;
			const quotedCmd = shellQuote(cmd);
			const script = [
				`mkdir -p ${procDir}`,
				`if [ -f ${pidFile} ] && kill -0 "$(cat ${pidFile})" 2>/dev/null; then echo "ALREADY_RUNNING"; exit 1; fi`,
				`: > ${logFile}`,
				`if command -v tmux >/dev/null 2>&1; then`,
				`  tmux new-session -d -s ${shellQuote(session)} "exec > ${logFile} 2>&1; sh -c ${shellQuote(cmd)}"`,
				`  tmux list-panes -t ${shellQuote(session)} -F '#{pane_pid}' 2>/dev/null | head -n 1 > ${pidFile}`,
				`  echo tmux > ${kindFile}`,
				`  echo BACKEND=tmux`,
				`elif command -v screen >/dev/null 2>&1; then`,
				`  screen -dmS ${shellQuote(session)} sh -c "exec > ${logFile} 2>&1; sh -c ${shellQuote(cmd)}"`,
				`  pgrep -f ${shellQuote(session)} | head -n 1 > ${pidFile} || true`,
				`  echo screen > ${kindFile}`,
				`  echo BACKEND=screen`,
				`else`,
				`  nohup sh -c ${quotedCmd} > ${logFile} 2>&1 < /dev/null &`,
				`  echo $! > ${pidFile}`,
				`  echo nohup > ${kindFile}`,
				`  echo BACKEND=nohup`,
				`fi`,
			].join("\n");
			const res = await runOnHost(host, script, ctx, 20_000);
			if (res.stdout.includes("ALREADY_RUNNING")) {
				return { ok: false, text: `Process "${name}" is already running on ${hostName}.` };
			}
			if (res.timedOut || res.code !== 0) {
				const msg = [res.stdout, res.stderr].filter(Boolean).join("\n").trim() || `Exit code ${res.code ?? "none"}`;
				return { ok: false, text: `Failed to start "${name}" on ${hostName}: ${msg}` };
			}
			const match = /BACKEND=(tmux|screen|nohup)/.exec(res.stdout);
			backend = (match?.[1] as ProcBackend | undefined) ?? "nohup";
		}

		await this.saveRecord({ name, host: hostName, backend });

		if (ready) {
			const waited = await this.wait(name, ready, readySeconds, ctx);
			if (!waited.ok) return waited;
			return { ok: true, text: `Started "${name}" on ${hostName} (${backend}). ${waited.text}` };
		}
		return { ok: true, text: `Started "${name}" on ${hostName} (${backend}).` };
	}

	async logs(name: string, lines: number, ctx: HostToolContext): Promise<{ ok: boolean; text: string }> {
		const resolved = await this.resolveProcess(name, ctx);
		if (!resolved.ok) return { ok: false, text: resolved.error };
		const count = Number.isInteger(lines) && lines > 0 ? lines : 50;
		const { record, host } = resolved;

		if (!host.ssh && process.platform === "win32" && ctx.exec === realExec) {
			try {
				const raw = await readFile(path.join(localWinProcDir(), `${name}.log`), "utf8");
				const all = raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
				return { ok: true, text: all.slice(-count).join("\n") };
			} catch (err) {
				return { ok: false, text: `Could not read log for "${name}": ${err instanceof Error ? err.message : String(err)}` };
			}
		}

		const res = await runOnHost(host, `tail -n ${count} "$HOME/.agentbench/proc/${record.name}.log" 2>&1`, ctx, 15_000);
		const text = [res.stdout, res.stderr].filter(Boolean).join("\n").trimEnd();
		return { ok: res.code === 0, text: text || "(log is empty)" };
	}

	async send(name: string, text: string, ctx: HostToolContext): Promise<{ ok: boolean; text: string }> {
		const resolved = await this.resolveProcess(name, ctx);
		if (!resolved.ok) return { ok: false, text: resolved.error };
		const { record, host } = resolved;

		if (record.backend === "nohup" || record.backend === "win32") {
			return {
				ok: false,
				text: `Cannot send input to "${name}": it was started with ${record.backend} (no interactive terminal).`,
			};
		}

		const session = `ab-${record.name}`;
		const cmd = record.backend === "tmux"
			? `tmux send-keys -t ${shellQuote(session)} -l -- ${shellQuote(text)} && tmux send-keys -t ${shellQuote(session)} Enter`
			: `screen -S ${shellQuote(session)} -X stuff ${shellQuote(text + "\n")}`;
		const res = await runOnHost(host, cmd, ctx, 10_000);
		if (res.code !== 0 || res.timedOut) {
			const msg = [res.stdout, res.stderr].filter(Boolean).join("\n").trim() || `Exit code ${res.code ?? "none"}`;
			return { ok: false, text: `Failed to send input to "${name}": ${msg}` };
		}
		return { ok: true, text: `Sent input to "${name}".` };
	}

	private async isAlive(record: ProcRecord, host: HostConfig, ctx: HostToolContext): Promise<boolean> {
		if (!host.ssh && process.platform === "win32" && ctx.exec === realExec) {
			try {
				const pid = Number((await readFile(path.join(localWinProcDir(), `${record.name}.pid`), "utf8")).trim());
				return Number.isInteger(pid) && pid > 0 && isWinPidAlive(pid);
			} catch {
				return false;
			}
		}
		const session = `ab-${record.name}`;
		const pidFile = `"$HOME/.agentbench/proc/${record.name}.pid"`;
		const check = record.backend === "tmux"
			? `if tmux has-session -t ${shellQuote(session)} 2>/dev/null || ( [ -f ${pidFile} ] && kill -0 "$(cat ${pidFile})" 2>/dev/null ); then echo __ALIVE__; else echo DEAD; fi`
			: `if [ -f ${pidFile} ] && kill -0 "$(cat ${pidFile})" 2>/dev/null; then echo __ALIVE__; else echo DEAD; fi`;
		const res = await runOnHost(host, check, ctx, 10_000);
		return res.stdout.includes("__ALIVE__") && !res.stdout.includes("DEAD");
	}

	async wait(name: string, until: string | undefined, seconds: number, ctx: HostToolContext): Promise<{ ok: boolean; text: string }> {
		const resolved = await this.resolveProcess(name, ctx);
		if (!resolved.ok) return { ok: false, text: resolved.error };
		const { record, host } = resolved;
		const limitSec = seconds > 0 ? seconds : 30;
		const deadline = Date.now() + limitSec * 1000;

		while (true) {
			if (ctx.signal?.aborted) {
				return { ok: false, text: `Aborted waiting for "${name}".` };
			}
			if (until) {
				const logRes = await this.logs(name, 200, ctx);
				if (logRes.ok && logRes.text.includes(until)) {
					return { ok: true, text: `Matched "${until}" in "${name}" log.` };
				}
			}
			const alive = await this.isAlive(record, host, ctx);
			if (!alive) {
				return { ok: true, text: `Process "${name}" exited.` };
			}
			if (Date.now() >= deadline) {
				return {
					ok: false,
					text: until
						? `Timed out after ${limitSec} s waiting for "${until}" in "${name}".`
						: `Timed out after ${limitSec} s waiting for "${name}" to exit.`,
				};
			}
			await sleep(Math.min(POLL_MS, Math.max(10, deadline - Date.now())), ctx.signal);
		}
	}

	async stop(name: string, ctx: HostToolContext): Promise<{ ok: boolean; text: string }> {
		const resolved = await this.resolveProcess(name, ctx);
		if (!resolved.ok) return { ok: false, text: resolved.error };
		const { record, host } = resolved;

		if (!host.ssh && process.platform === "win32" && ctx.exec === realExec) {
			try {
				const pid = Number((await readFile(path.join(localWinProcDir(), `${record.name}.pid`), "utf8")).trim());
				if (Number.isInteger(pid) && pid > 0 && isWinPidAlive(pid)) {
					await killTree({ pid, kill: () => process.kill(pid) });
				}
			} catch { /* already gone */ }
			await this.removeRecord(record.name);
			return { ok: true, text: `Stopped "${record.name}".` };
		}

		const session = `ab-${record.name}`;
		const pidFile = `"$HOME/.agentbench/proc/${record.name}.pid"`;
		const kindFile = `"$HOME/.agentbench/proc/${record.name}.kind"`;
		const lines: string[] = [];
		if (record.backend === "tmux") {
			lines.push(`tmux kill-session -t ${shellQuote(session)} 2>/dev/null || true`);
		} else if (record.backend === "screen") {
			lines.push(`screen -S ${shellQuote(session)} -X quit 2>/dev/null || true`);
		}
		lines.push(
			`if [ -f ${pidFile} ]; then`,
			`  PID="$(cat ${pidFile})"`,
			`  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then`,
			`    kill -TERM -"$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null || true`,
			`    sleep 0.2`,
			`    kill -KILL -"$PID" 2>/dev/null || kill -KILL "$PID" 2>/dev/null || true`,
			`  fi`,
			`  rm -f ${pidFile} ${kindFile}`,
			`fi`,
		);
		const res = await runOnHost(host, lines.join("\n"), ctx, 15_000);
		await this.removeRecord(record.name);
		if (res.timedOut) return { ok: false, text: `Timed out stopping "${record.name}".` };
		return { ok: true, text: `Stopped "${record.name}" (exit ${res.code ?? 0}).` };
	}

	async stopAll(ctx?: HostToolContext): Promise<void> {
		if (!ctx) return;
		const reg = await this.loadRegistry();
		const names = [...new Set([...this.started.keys(), ...Object.keys(reg)])];
		for (const name of names) {
			await this.stop(name, ctx).catch(() => {});
		}
	}

	async fetch(hostName: string, remotePath: string, ctx: HostToolContext): Promise<{ ok: boolean; text: string }> {
		const resolved = resolveHost(hostName, ctx);
		if (!resolved.ok) return { ok: false, text: resolved.error };
		const target = remotePath.trim();
		if (!target) return { ok: false, text: "Give a file path to fetch." };
		const base = path.posix.basename(target.replace(/\\/g, "/"));
		if (!base || base === "." || base === "..") return { ok: false, text: "Invalid file path." };

		const destDir = path.join(this.workspace, ".agentbench", "fetched");
		const destPath = path.join(destDir, base);
		const relDest = `.agentbench/fetched/${base}`;

		if (!resolved.host.ssh) {
			let info;
			try {
				info = await stat(target);
			} catch (err) {
				return { ok: false, text: `Cannot read "${target}": ${err instanceof Error ? err.message : String(err)}` };
			}
			if (info.size > MAX_FETCH_BYTES) {
				const mb = (info.size / (1024 * 1024)).toFixed(1);
				return { ok: false, text: `Refused: "${target}" is ${mb} MB (limit is 50 MB).` };
			}
			await mkdir(destDir, { recursive: true });
			await copyFile(target, destPath);
			return { ok: true, text: `Fetched ${relDest} (${info.size} bytes).` };
		}

		const sizeRes = await runOnHost(resolved.host, `stat -c%s ${shellQuote(target)}`, ctx, 15_000);
		if (sizeRes.code !== 0 || sizeRes.timedOut) {
			const msg = [sizeRes.stdout, sizeRes.stderr].filter(Boolean).join("\n").trim() || "File not found.";
			return { ok: false, text: `Cannot stat "${target}" on ${hostName}: ${msg}` };
		}
		const size = Number(sizeRes.stdout.trim());
		if (!Number.isFinite(size) || size < 0) {
			return { ok: false, text: `Could not determine size of "${target}".` };
		}
		if (size > MAX_FETCH_BYTES) {
			const mb = (size / (1024 * 1024)).toFixed(1);
			return { ok: false, text: `Refused: "${target}" is ${mb} MB (limit is 50 MB).` };
		}
		await mkdir(destDir, { recursive: true });
		const scpRes = await ctx.exec(
			"scp",
			["-q", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", `${resolved.host.ssh}:${target}`, destPath],
			{ cwd: ctx.workspace, timeoutMs: 60_000, signal: ctx.signal },
		);
		if (scpRes.code !== 0 || scpRes.timedOut) {
			const msg = [scpRes.stdout, scpRes.stderr].filter(Boolean).join("\n").trim() || `Exit code ${scpRes.code ?? "none"}`;
			return { ok: false, text: `Failed to fetch "${target}": ${msg}` };
		}
		return { ok: true, text: `Fetched ${relDest} (${size} bytes).` };
	}
}
