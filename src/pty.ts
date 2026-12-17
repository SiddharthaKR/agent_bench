import { randomUUID } from "node:crypto";
import path from "node:path";
import { killTree } from "./tools/exec.ts";

export interface PtyProcess {
	pid: number;
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(): void;
	onData(listener: (data: string) => void): { dispose(): void };
	onExit(listener: (event: { exitCode: number }) => void): { dispose(): void };
}

export type PtyFactory = (
	file: string,
	args: string[],
	options: {
		name?: string;
		cols: number;
		rows: number;
		cwd: string;
		env?: Record<string, string | undefined>;
	},
) => PtyProcess;

export type PtyEvent =
	| { type: "data"; data: string }
	| { type: "open-folder"; folder: string }
	| { type: "exit"; code: number | null };

export interface PtyInfo {
	id: string;
	folder: string;
	title: string;
	alive: boolean;
}

export class PtyError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}

const MAX_SHELLS = 12;
const MAX_BUFFER_CHARS = 256 * 1024;
const MAX_INPUT_BYTES = 64 * 1024;

export function clampPtySize(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.max(2, Math.min(500, Math.round(value)));
}

function defaultShell(): { file: string; args: string[] } {
	if (process.platform === "win32") return { file: "powershell.exe", args: [] };
	return { file: process.env.SHELL || "bash", args: ["-l"] };
}

async function loadDefaultFactory(): Promise<PtyFactory> {
	const mod = await import("node-pty");
	const spawn = mod.spawn ?? mod.default?.spawn;
	if (typeof spawn !== "function") throw new Error("node-pty did not export spawn.");
	return (file, args, options) => spawn(file, args, options);
}

interface PtyEntry {
	id: string;
	folder: string;
	title: string;
	alive: boolean;
	exitCode: number | null;
	pty: PtyProcess;
	requestFolder(folder: string): void;
	source: {
		readonly events: readonly PtyEvent[];
		subscribe(listener: (event: PtyEvent) => void): () => void;
	};
}

export interface PtyManager {
	create(folder: string, cols?: unknown, rows?: unknown): Promise<{ id: string }>;
	list(): PtyInfo[];
	streamSource(id: string): PtyEntry["source"];
	input(id: string, data: string): void;
	openFolder(id: string, folder: string): void;
	resize(id: string, cols: unknown, rows: unknown): void;
	kill(id: string): void;
	killAll(): void;
}

/**
 * What the app's terminal adds to its environment so `bench` works there: the app's address,
 * and the folder with the `bench` shim put first on this terminal's PATH only (nothing machine-wide).
 */
export function benchEnv(base: Record<string, string | undefined>, shimDir: string | undefined, appUrl: string | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (appUrl) out.AGENT_BENCH_URL = appUrl;
	if (shimDir) {
		const key = Object.keys(base).find((name) => name.toLowerCase() === "path") ?? "PATH";
		out[key] = [shimDir, base[key]].filter(Boolean).join(path.delimiter);
		// The installed app may run on a machine with no Node: the shim falls back to this runtime.
		out.AGENT_BENCH_NODE = process.execPath;
	}
	return out;
}

export function createPtyManager(options: { ptyFactory?: PtyFactory; extraEnv?: () => Record<string, string> } = {}): PtyManager {
	const shells = new Map<string, PtyEntry>();
	let pendingCreates = 0;
	let cachedFactory: PtyFactory | null = options.ptyFactory ?? null;

	async function resolveFactory(): Promise<PtyFactory> {
		if (cachedFactory) return cachedFactory;
		try {
			cachedFactory = await loadDefaultFactory();
			return cachedFactory;
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new PtyError(501, `Real terminal unavailable: ${reason}`);
		}
	}

	function getEntry(id: string): PtyEntry {
		const entry = shells.get(id);
		if (!entry) throw new PtyError(404, "No such terminal.");
		return entry;
	}

	function stopProcess(pty: PtyProcess): void {
		killTree({
			pid: pty.pid,
			kill: () => {
				try { pty.kill(); return true; } catch { return false; }
			},
		});
		try { pty.kill(); } catch { /* already exited */ }
	}

	return {
		async create(folder: string, cols?: unknown, rows?: unknown): Promise<{ id: string }> {
			const liveCount = [...shells.values()].filter((s) => s.alive).length;
			if (liveCount + pendingCreates >= MAX_SHELLS) {
				throw new PtyError(429, `Too many open terminals (limit is ${MAX_SHELLS}).`);
			}
			pendingCreates++;
			try {
				const factory = await resolveFactory();
				const shell = defaultShell();
				const c = clampPtySize(cols, 80);
				const r = clampPtySize(rows, 24);
				const id = randomUUID();
				let pty: PtyProcess;
				try {
					pty = factory(shell.file, shell.args, {
						name: "xterm-256color",
						cols: c,
						rows: r,
						cwd: folder,
						env: { ...process.env, TERM: "xterm-256color", ...options.extraEnv?.(), AGENT_BENCH_TERMINAL_ID: id },
					});
				} catch (error) {
					const reason = error instanceof Error ? error.message : String(error);
					throw new PtyError(501, `Real terminal unavailable: ${reason}`);
				}

				let buffer = "";
				const listeners = new Set<(event: PtyEvent) => void>();
				const entry: PtyEntry = {
					id,
					folder,
					title: path.basename(shell.file),
					alive: true,
					exitCode: null,
					pty,
					requestFolder(folder) {
						if (!entry.alive || !listeners.size) throw new PtyError(409, "Open the terminal pane in Agent Bench and try again.");
						for (const listener of listeners) listener({ type: "open-folder", folder });
					},
					source: {
						get events() {
							const out: PtyEvent[] = [];
							if (buffer.length > 0) out.push({ type: "data", data: buffer });
							if (!entry.alive) out.push({ type: "exit", code: entry.exitCode });
							return out;
						},
						subscribe(listener) {
							listeners.add(listener);
							return () => { listeners.delete(listener); };
						},
					},
				};

				pty.onData((data) => {
					buffer = (buffer + data).slice(-MAX_BUFFER_CHARS);
					for (const listener of listeners) listener({ type: "data", data });
				});
				pty.onExit((event) => {
					if (!entry.alive) return;
					entry.alive = false;
					entry.exitCode = event.exitCode ?? null;
					for (const listener of listeners) listener({ type: "exit", code: entry.exitCode });
				});

				shells.set(id, entry);
				return { id };
			} finally {
				pendingCreates--;
			}
		},

		list(): PtyInfo[] {
			return [...shells.values()].map((s) => ({
				id: s.id,
				folder: s.folder,
				title: s.title,
				alive: s.alive,
			}));
		},

		streamSource(id: string) {
			return getEntry(id).source;
		},

		openFolder(id: string, folder: string): void {
			getEntry(id).requestFolder(folder);
		},

		input(id: string, data: string): void {
			const entry = getEntry(id);
			if (Buffer.byteLength(data, "utf8") > MAX_INPUT_BYTES) {
				throw new PtyError(413, "Terminal input is too large (max 64 KB).");
			}
			if (!entry.alive) return;
			entry.pty.write(data);
		},

		resize(id: string, cols: unknown, rows: unknown): void {
			const entry = getEntry(id);
			if (!entry.alive) return;
			entry.pty.resize(clampPtySize(cols, 80), clampPtySize(rows, 24));
		},

		kill(id: string): void {
			const entry = getEntry(id);
			shells.delete(id);
			if (entry.alive) {
				entry.alive = false;
				stopProcess(entry.pty);
			}
		},

		killAll(): void {
			for (const entry of shells.values()) {
				if (entry.alive) {
					entry.alive = false;
					stopProcess(entry.pty);
				}
			}
			shells.clear();
		},
	};
}
