/**
 * Watches a project folder for changes made outside the app (a copy and paste in the file manager,
 * a git checkout, a tool writing output) so the Files panel can reload.
 * Windows and macOS: one recursive watch on the project folder. A watch on each subfolder would lock
 * it on Windows, so renaming or deleting that folder would fail with EPERM.
 * Linux: each folder gets its own watcher (inotify locks nothing), skipping the folders the tree hides,
 * so a big node_modules or .git never uses up the system's watch limit.
 */
import { watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { ServerResponse } from "node:http";

const SKIPPED = new Set([".git", "node_modules", ".build", "runs", "__pycache__", "dist"]);
const MAX_DEPTH = 8;
const MAX_FOLDERS = 2000;

export interface TreeWatcher {
	close(): void;
}

/** Calls onChange (at most every delayMs) after anything in the folder tree is added, removed or renamed. */
export function watchTree(root: string, onChange: () => void, delayMs = 300, mode: "recursive" | "per-folder" = process.platform === "linux" ? "per-folder" : "recursive"): TreeWatcher {
	const watchers = new Map<string, FSWatcher>();
	let closed = false;
	let timer: NodeJS.Timeout | undefined;
	let syncing: Promise<void> | undefined;

	const changed = (name: string | Buffer | null) => {
		const file = name ? String(name) : "";
		if (file && file.split(/[\\/]/).some((part) => SKIPPED.has(part))) return;
		if (closed) return;
		clearTimeout(timer);
		timer = setTimeout(() => {
			// Pick up folders that appeared and drop ones that went away, then tell the client.
			void sync().then(() => { if (!closed) onChange(); });
		}, delayMs);
		timer.unref?.();
	};

	async function folders(): Promise<string[]> {
		const found: string[] = [];
		async function walk(dir: string, depth: number): Promise<void> {
			if (found.length >= MAX_FOLDERS) return;
			found.push(dir);
			if (depth >= MAX_DEPTH) return;
			let entries;
			try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
			for (const entry of entries) {
				if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIPPED.has(entry.name)) await walk(path.join(dir, entry.name), depth + 1);
			}
		}
		await walk(root, 0);
		return found;
	}

	function sync(): Promise<void> {
		if (mode === "recursive") return Promise.resolve();
		syncing = (syncing ?? Promise.resolve()).then(async () => {
			if (closed) return;
			const wanted = new Set(await folders());
			if (closed) return;
			for (const [dir, watcher] of watchers) {
				if (!wanted.has(dir)) { watcher.close(); watchers.delete(dir); }
			}
			for (const dir of wanted) {
				if (watchers.has(dir)) continue;
				try {
					const watcher = watch(dir, { persistent: false }, (_event, name) => changed(name));
					// A folder deleted while watched reports an error on some systems: drop it quietly.
					watcher.on("error", () => { watcher.close(); watchers.delete(dir); changed(null); });
					watchers.set(dir, watcher);
				} catch {
					// Out of watches or the folder vanished: the panel still reloads on focus.
				}
			}
		});
		return syncing;
	}

	if (mode === "recursive") {
		try {
			// The name is the path relative to root, so changes under skipped folders are filtered out.
			const watcher = watch(root, { recursive: true, persistent: false }, (_event, name) => changed(name));
			watcher.on("error", () => { watcher.close(); watchers.delete(root); });
			watchers.set(root, watcher);
		} catch {
			// Watching is unavailable: the panel still reloads on focus.
		}
	} else void sync();
	return {
		close() {
			closed = true;
			clearTimeout(timer);
			for (const watcher of watchers.values()) watcher.close();
			watchers.clear();
		},
	};
}

/** Server-sent events: one {"type":"changed"} message each time the folder tree changes. */
export function streamTreeChanges(response: ServerResponse, folder: string): void {
	response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
	const watcher = watchTree(folder, () => { response.write(`data: {"type":"changed"}\n\n`); });
	const ping = setInterval(() => { response.write(": ping\n\n"); }, 25_000);
	ping.unref();
	response.once("close", () => { clearInterval(ping); watcher.close(); });
	response.flushHeaders();
}
