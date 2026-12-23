import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkpointsDir, finalizeTurnCheckpoint, initTurnCheckpoint, recordFileBeforeWrite } from "./checkpoints.ts";
import { lineDiff } from "./diff.ts";
import { addWorktree, changedFiles, fileDiff, isRepo, removeWorktree, type ChangeKind } from "./git.ts";
import type { ResumableSession } from "./session.ts";
import type { CreateSessionRequest, SessionEvent } from "./shared/api.ts";
import type { Session } from "./shared/engine.ts";
import { resolveInWorkspace } from "./tools/paths.ts";

export const MAX_TRY_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_TRY_TOTAL_BYTES = 200 * 1024 * 1024;

const SKIP_DIRS = new Set([".git", "node_modules", "runs", "dist", ".Xil"]);
const SKIP_SUFFIXES = [".runs", ".cache", ".sim"];

function shouldSkipDir(name: string): boolean {
	if (SKIP_DIRS.has(name)) return true;
	return SKIP_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

function sha256(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex");
}

/** Copies project source files into destDir, skipping build/tool artifacts and enforcing size caps. */
export async function copyProjectSources(
	srcDir: string,
	destDir: string,
	maxTotalBytes = MAX_TRY_TOTAL_BYTES,
	/** Workspace-relative inputs a run needs. They are copied whatever their size, within the total limit. */
	required: ReadonlySet<string> = new Set(),
): Promise<{ files: number; totalBytes: number; snapshot: Map<string, string> }> {
	const srcRoot = path.resolve(srcDir);
	const destRoot = path.resolve(destDir);
	await mkdir(destRoot, { recursive: true });
	let files = 0;
	let totalBytes = 0;
	const snapshot = new Map<string, string>();

	async function walk(rel: string): Promise<void> {
		const currentSrc = rel ? path.join(srcRoot, rel) : srcRoot;
		const entries = await readdir(currentSrc, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (shouldSkipDir(entry.name)) continue;
				await mkdir(path.join(destRoot, nextRel), { recursive: true });
				await walk(nextRel);
			} else if (entry.isFile()) {
				const absSrc = path.join(srcRoot, nextRel);
				const info = await stat(absSrc);
				if (info.size > MAX_TRY_FILE_BYTES && !required.has(nextRel.replace(/\\/g, "/"))) continue;
				if (totalBytes + info.size > maxTotalBytes) {
					await rm(destRoot, { recursive: true, force: true });
					throw new Error("Project source files exceed the 200 MB copy limit.");
				}
				const absDest = path.join(destRoot, nextRel);
				await mkdir(path.dirname(absDest), { recursive: true });
				await copyFile(absSrc, absDest);
				const buf = await readFile(absSrc);
				snapshot.set(nextRel.replace(/\\/g, "/"), sha256(buf));
				totalBytes += info.size;
				files++;
			}
		}
	}

	await walk("");
	return { files, totalBytes, snapshot };
}

export interface TryBothChange {
	path: string;
	kind: ChangeKind;
	diff: string;
}

export interface TryBothRun {
	id: string;
	folder: string;
	runsDir: string;
	isGit: boolean;
	serverA: string;
	serverB: string;
	copyA: string;
	copyB: string;
	sessionA: Session;
	sessionB: Session;
	baseline?: Map<string, string>;
	done: Promise<void>;
	cleaned: boolean;
}

/** Which run and side a session belongs to, so the server can save it like a normal chat. */
export interface TryBothTag {
	run: string;
	side: "a" | "b";
}

export interface CreateTryBothOptions {
	agent: string;
	folder: string;
	serverA: string;
	serverB: string;
	text: string;
	runsDir: string;
	createSession: (req: CreateSessionRequest, tag: TryBothTag) => Promise<Session>;
}

function waitSessionIdle(session: Session): Promise<void> {
	const hasEnded = () => {
		let sawWorking = false;
		for (const e of session.events) {
			if (e.type === "status" && e.state !== "idle") sawWorking = true;
			else if (sawWorking && e.type === "status" && e.state === "idle") return true;
		}
		return false;
	};
	if (hasEnded()) return Promise.resolve();
	return new Promise((resolve) => {
		let sawWorking = session.events.some((e) => e.type === "status" && e.state !== "idle");
		const off = session.subscribe((event: SessionEvent) => {
			if (event.type === "status" && event.state !== "idle") sawWorking = true;
			else if (sawWorking && event.type === "status" && event.state === "idle") {
				off();
				resolve();
			}
		});
	});
}

export async function createTryBothRun(options: CreateTryBothOptions): Promise<TryBothRun> {
	if (options.serverA === options.serverB) {
		throw new Error("Pick two different servers; one server runs one agent at a time");
	}
	const folder = path.resolve(options.folder);
	const id = randomUUID().slice(0, 8);
	const tryRoot = path.join(path.resolve(options.runsDir), "try", id);
	const copyA = path.join(tryRoot, "a");
	const copyB = path.join(tryRoot, "b");
	// A worktree starts from the last commit. With uncommitted edits the agents would work on old code and Keep
	// would overwrite those edits, so a dirty repo uses a plain copy of the current files instead.
	const gitRepo = (await isRepo(folder)) && (await changedFiles(folder)).length === 0;

	let baseline: Map<string, string> | undefined;
	if (gitRepo) {
		await mkdir(tryRoot, { recursive: true });
		await addWorktree(folder, `agent/try-${id}-a`, copyA);
		try {
			await addWorktree(folder, `agent/try-${id}-b`, copyB);
		} catch (error) {
			await removeWorktree(folder, copyA).catch(() => {});
			throw error;
		}
	} else {
		const resA = await copyProjectSources(folder, copyA);
		try {
			await copyProjectSources(folder, copyB);
		} catch (error) {
			await rm(tryRoot, { recursive: true, force: true }).catch(() => {});
			throw error;
		}
		baseline = resA.snapshot;
	}

	let sessionA: Session;
	let sessionB: Session;
	try {
		[sessionA, sessionB] = await Promise.all([
			options.createSession({ agent: options.agent, folder: copyA, server: options.serverA, askFirst: false }, { run: id, side: "a" }),
			options.createSession({ agent: options.agent, folder: copyB, server: options.serverB, askFirst: false }, { run: id, side: "b" }),
		]);
	} catch (error) {
		if (gitRepo) {
			await removeWorktree(folder, copyA).catch(() => {});
			await removeWorktree(folder, copyB).catch(() => {});
		}
		await rm(tryRoot, { recursive: true, force: true }).catch(() => {});
		throw error;
	}

	const doneA = waitSessionIdle(sessionA);
	const doneB = waitSessionIdle(sessionB);
	sessionA.send(options.text);
	sessionB.send(options.text);

	return {
		id,
		folder,
		runsDir: path.resolve(options.runsDir),
		isGit: gitRepo,
		serverA: options.serverA,
		serverB: options.serverB,
		copyA,
		copyB,
		sessionA,
		sessionB,
		baseline,
		done: Promise.all([doneA, doneB]).then(() => undefined),
		cleaned: false,
	};
}

async function listCopyFiles(dir: string): Promise<Map<string, Buffer>> {
	const root = path.resolve(dir);
	const out = new Map<string, Buffer>();
	async function walk(rel: string): Promise<void> {
		const entries = await readdir(rel ? path.join(root, rel) : root, { withFileTypes: true }).catch(() => []);
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (shouldSkipDir(entry.name)) continue;
				await walk(nextRel);
			} else if (entry.isFile()) {
				const buf = await readFile(path.join(root, nextRel));
				out.set(nextRel.replace(/\\/g, "/"), buf);
			}
		}
	}
	await walk("");
	return out;
}

function formatSimpleDiff(relPath: string, before: string, after: string): string {
	const lines = lineDiff(before, after);
	return [
		`--- a/${relPath}`,
		`+++ b/${relPath}`,
		...lines.map((l) => `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.text}`),
	].join("\n") + "\n";
}

export async function collectTryBothChanges(run: TryBothRun, choice: "a" | "b"): Promise<TryBothChange[]> {
	const copyDir = choice === "a" ? run.copyA : run.copyB;
	if (run.isGit) {
		const files = await changedFiles(copyDir);
		const out: TryBothChange[] = [];
		for (const f of files) {
			const diff = await fileDiff(copyDir, f.path).catch(() => "");
			out.push({ path: f.path, kind: f.kind, diff });
		}
		return out;
	}
	const baseline = run.baseline ?? new Map<string, string>();
	const current = await listCopyFiles(copyDir);
	const out: TryBothChange[] = [];
	for (const [rel, buf] of current) {
		const oldHash = baseline.get(rel);
		if (!oldHash) {
			const text = buf.includes(0) ? "(binary file)" : buf.toString("utf8").replace(/\r\n/g, "\n");
			out.push({ path: rel, kind: "A", diff: formatSimpleDiff(rel, "", text) });
		} else if (sha256(buf) !== oldHash) {
			const origBuf = await readFile(path.join(run.folder, rel)).catch(() => Buffer.alloc(0));
			const before = origBuf.includes(0) ? "" : origBuf.toString("utf8").replace(/\r\n/g, "\n");
			const after = buf.includes(0) ? "" : buf.toString("utf8").replace(/\r\n/g, "\n");
			out.push({ path: rel, kind: "M", diff: formatSimpleDiff(rel, before, after) });
		}
	}
	for (const rel of baseline.keys()) {
		if (!current.has(rel)) {
			const origBuf = await readFile(path.join(run.folder, rel)).catch(() => Buffer.alloc(0));
			const before = origBuf.includes(0) ? "" : origBuf.toString("utf8").replace(/\r\n/g, "\n");
			out.push({ path: rel, kind: "D", diff: formatSimpleDiff(rel, before, "") });
		}
	}
	return out;
}

async function cleanupTryBoth(run: TryBothRun): Promise<void> {
	if (run.cleaned) return;
	run.cleaned = true;
	// Both sessions have stopped writing before their copies are removed.
	await Promise.allSettled([(run.sessionA as Partial<ResumableSession>).close?.(), (run.sessionB as Partial<ResumableSession>).close?.()]);
	if (run.isGit) {
		await removeWorktree(run.folder, run.copyA).catch(() => {});
		await removeWorktree(run.folder, run.copyB).catch(() => {});
	}
	await rm(path.dirname(run.copyA), { recursive: true, force: true }).catch(() => {});
}

/** Copies the chosen attempt's changed files back into the project after making a checkpoint, then removes both copies. */
export async function keepTryBoth(run: TryBothRun, choice: "a" | "b"): Promise<{ copied: string[]; checkpointDir: string }> {
	const changes = await collectTryBothChanges(run, choice);
	const copyDir = choice === "a" ? run.copyA : run.copyB;
	const cpDir = checkpointsDir(run.runsDir, `try-both-${run.id}`);
	await initTurnCheckpoint(cpDir, {
		turn: 1,
		time: new Date().toISOString(),
		message: `Try on both: kept ${choice.toUpperCase()}`,
		userEventId: `try-${run.id}`,
		eventIndex: 0,
		messageIndex: 0,
	});
	const copied: string[] = [];
	for (const change of changes) {
		const dest = resolveInWorkspace(run.folder, change.path);
		const src = resolveInWorkspace(copyDir, change.path);
		if (!dest.ok || !src.ok) continue;
		await recordFileBeforeWrite(cpDir, 1, run.folder, dest.rel);
		if (change.kind === "D") {
			await rm(dest.abs, { force: true });
		} else {
			const data = await readFile(src.abs);
			await mkdir(path.dirname(dest.abs), { recursive: true });
			await writeFile(dest.abs, data);
		}
		copied.push(dest.rel.replace(/\\/g, "/"));
	}
	await finalizeTurnCheckpoint(cpDir, 1, run.folder);
	await cleanupTryBoth(run);
	return { copied, checkpointDir: cpDir };
}

/** Discards both attempts and removes their copies. */
export async function discardTryBoth(run: TryBothRun): Promise<void> {
	await cleanupTryBoth(run);
}
