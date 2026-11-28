import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { lineDiff } from "./diff.ts";
import type { DiffLine } from "./shared/api.ts";

export const MAX_CHECKPOINT_BYTES = 5 * 1024 * 1024;

export interface CheckpointFileEntry {
	path: string;
	existed: boolean;
	backup?: string;
	notRestorable?: boolean;
	/** SHA-256 hex digest of the file after the turn finished, or null if absent. */
	afterHash?: string | null;
}

export type RestoreFileAction = "restore" | "delete" | "conflict" | "not_restorable";

export interface RestorePreviewItem {
	path: string;
	action: RestoreFileAction;
	reason?: "modified" | "unknown";
	diff?: DiffLine[];
}

export interface RestorePreview {
	turn: number;
	files: RestorePreviewItem[];
}

export interface CheckpointManifest {
	turn: number;
	time: string;
	message: string;
	userEventId: string;
	eventIndex: number;
	messageIndex: number;
	files: CheckpointFileEntry[];
}

export interface CheckpointSummary {
	turn: number;
	time: string;
	message: string;
	files: { path: string; existed: boolean; notRestorable?: boolean }[];
}

export function checkpointsDir(runsDir: string, sessionId: string): string {
	return path.join(runsDir, "sessions", sessionId, "checkpoints");
}

function manifestPath(dir: string, turn: number): string {
	return path.join(dir, String(turn), "manifest.json");
}

async function readManifest(dir: string, turn: number): Promise<CheckpointManifest | null> {
	try {
		const raw = await readFile(manifestPath(dir, turn), "utf8");
		return JSON.parse(raw) as CheckpointManifest;
	} catch {
		return null;
	}
}

async function writeManifest(dir: string, manifest: CheckpointManifest): Promise<void> {
	const turnDir = path.join(dir, String(manifest.turn));
	await mkdir(turnDir, { recursive: true });
	await writeFile(manifestPath(dir, manifest.turn), JSON.stringify(manifest, null, "\t"));
}

/** Creates the manifest for a new user turn. */
export async function initTurnCheckpoint(dir: string, info: Omit<CheckpointManifest, "files">): Promise<void> {
	await writeManifest(dir, { ...info, files: [] });
}

/** Saves the pre-write contents of a file once per turn. */
export async function recordFileBeforeWrite(
	dir: string,
	turn: number,
	workspace: string,
	relPath: string,
): Promise<{ notRestorable: boolean }> {
	const manifest = await readManifest(dir, turn);
	if (!manifest) return { notRestorable: false };
	if (manifest.files.some((entry) => entry.path === relPath)) {
		const existing = manifest.files.find((entry) => entry.path === relPath)!;
		return { notRestorable: Boolean(existing.notRestorable) };
	}

	const abs = path.resolve(workspace, relPath);
	const rel = path.relative(path.resolve(workspace), abs);
	if (rel.startsWith("..") || path.isAbsolute(rel)) return { notRestorable: false };

	const info = await stat(abs).catch(() => null);
	if (!info || !info.isFile()) {
		manifest.files.push({ path: relPath, existed: false });
		await writeManifest(dir, manifest);
		return { notRestorable: false };
	}

	if (info.size > MAX_CHECKPOINT_BYTES) {
		manifest.files.push({ path: relPath, existed: true, notRestorable: true });
		await writeManifest(dir, manifest);
		return { notRestorable: true };
	}

	const backupRel = `files/${manifest.files.length}`;
	const backupAbs = path.join(dir, String(turn), backupRel);
	await mkdir(path.dirname(backupAbs), { recursive: true });
	await writeFile(backupAbs, await readFile(abs));
	manifest.files.push({ path: relPath, existed: true, backup: backupRel });
	await writeManifest(dir, manifest);
	return { notRestorable: false };
}

async function readAllManifests(dir: string): Promise<CheckpointManifest[]> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	const manifests: CheckpointManifest[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
		const manifest = await readManifest(dir, Number(entry.name));
		if (manifest) manifests.push(manifest);
	}
	return manifests.sort((a, b) => a.turn - b.turn);
}

/** Lists all saved turn checkpoints in ascending turn order. */
export async function listCheckpoints(dir: string): Promise<CheckpointSummary[]> {
	const manifests = await readAllManifests(dir);
	return manifests.map((m) => ({
		turn: m.turn,
		time: m.time,
		message: [...m.message].slice(0, 60).join(""),
		files: m.files.map(({ path: p, existed, notRestorable }) => ({
			path: p,
			existed,
			...(notRestorable ? { notRestorable: true } : {}),
		})),
	}));
}

function resolveWorkspaceFile(workspace: string, relPath: string): string | null {
	const resolvedWorkspace = path.resolve(workspace);
	const abs = path.resolve(resolvedWorkspace, relPath);
	const rel = path.relative(resolvedWorkspace, abs);
	if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
	return abs;
}

async function readIfFile(absPath: string): Promise<Buffer | null> {
	const info = await stat(absPath).catch(() => null);
	if (!info || !info.isFile()) return null;
	return readFile(absPath).catch(() => null);
}

async function hashFile(absPath: string): Promise<string | null> {
	const buf = await readIfFile(absPath);
	if (!buf) return null;
	return createHash("sha256").update(buf).digest("hex");
}

/** Records the post-turn content hash for every file touched in this turn. */
export async function finalizeTurnCheckpoint(dir: string, turn: number, workspace: string): Promise<void> {
	const manifest = await readManifest(dir, turn);
	if (!manifest || manifest.files.length === 0) return;
	let changed = false;
	for (const entry of manifest.files) {
		if (entry.notRestorable) continue;
		const abs = resolveWorkspaceFile(workspace, entry.path);
		if (!abs) continue;
		entry.afterHash = await hashFile(abs);
		changed = true;
	}
	if (changed) await writeManifest(dir, manifest);
}

export async function readCheckpoint(dir: string, turn: number): Promise<CheckpointManifest | null> {
	return readManifest(dir, turn);
}

interface PlannedFile {
	path: string;
	abs: string;
	latest: CheckpointFileEntry;
	targetTurn: number;
	target: CheckpointFileEntry;
}

async function collectPlannedFiles(dir: string, workspace: string, targetTurn: number): Promise<PlannedFile[]> {
	const manifests = (await readAllManifests(dir))
		.filter((m) => m.turn >= targetTurn)
		.sort((a, b) => b.turn - a.turn);
	const byPath = new Map<string, PlannedFile>();
	for (const manifest of manifests) {
		for (const entry of manifest.files) {
			const abs = resolveWorkspaceFile(workspace, entry.path);
			if (!abs) continue;
			const existing = byPath.get(entry.path);
			if (!existing) {
				byPath.set(entry.path, { path: entry.path, abs, latest: entry, targetTurn: manifest.turn, target: entry });
			} else {
				// Manifests are newest-first, so later entries overwrite target with the oldest turn >= targetTurn.
				existing.targetTurn = manifest.turn;
				existing.target = entry;
			}
		}
	}
	return [...byPath.values()];
}

async function classifyPlannedFile(
	dir: string,
	plan: PlannedFile,
	includeDiff: boolean,
): Promise<RestorePreviewItem> {
	if (plan.target.notRestorable || plan.latest.notRestorable) {
		return { path: plan.path, action: "not_restorable" };
	}
	const currentBuf = await readIfFile(plan.abs);
	const currentHash = currentBuf ? createHash("sha256").update(currentBuf).digest("hex") : null;
	const expectedAfter = plan.latest.afterHash;

	if (expectedAfter === undefined || currentHash !== expectedAfter) {
		const reason = expectedAfter === undefined ? "unknown" : "modified";
		if (!includeDiff) return { path: plan.path, action: "conflict", reason };
		const targetBuf = plan.target.existed && plan.target.backup
			? await readFile(path.join(dir, String(plan.targetTurn), plan.target.backup)).catch(() => null)
			: null;
		const currentText = currentBuf ? currentBuf.toString("utf8") : "";
		const targetText = targetBuf ? targetBuf.toString("utf8") : "";
		const diff = (currentText.includes("\0") || targetText.includes("\0"))
			? undefined
			: lineDiff(currentText, targetText);
		return { path: plan.path, action: "conflict", reason, ...(diff ? { diff } : {}) };
	}

	return { path: plan.path, action: plan.target.existed ? "restore" : "delete" };
}

/** Previews which files will be restored, deleted, or conflict with later edits. */
export async function previewRestoreToTurn(
	dir: string,
	workspace: string,
	targetTurn: number,
): Promise<RestorePreview> {
	const plans = await collectPlannedFiles(dir, workspace, targetTurn);
	const files: RestorePreviewItem[] = [];
	for (const plan of plans) {
		files.push(await classifyPlannedFile(dir, plan, true));
	}
	return { turn: targetTurn, files };
}

/** Restores every file changed from targetTurn onward, keeping conflicted files by default. */
export async function restoreFilesToTurn(
	dir: string,
	workspace: string,
	targetTurn: number,
	options?: { overwriteConflicts?: readonly string[] },
): Promise<{ restored: string[]; skipped: string[]; notRestorable: string[] }> {
	const plans = await collectPlannedFiles(dir, workspace, targetTurn);
	const overwrite = new Set(options?.overwriteConflicts ?? []);
	const restored: string[] = [];
	const skipped: string[] = [];
	const notRestorable: string[] = [];

	for (const plan of plans) {
		const item = await classifyPlannedFile(dir, plan, false);
		if (item.action === "not_restorable") {
			notRestorable.push(plan.path);
			continue;
		}
		if (item.action === "conflict" && !overwrite.has(plan.path)) {
			skipped.push(plan.path);
			continue;
		}
		if (!plan.target.existed) {
			await rm(plan.abs, { force: true });
		} else if (plan.target.backup) {
			const buf = await readFile(path.join(dir, String(plan.targetTurn), plan.target.backup));
			await mkdir(path.dirname(plan.abs), { recursive: true });
			await writeFile(plan.abs, buf);
		}
		restored.push(plan.path);
	}
	return { restored, skipped, notRestorable };
}

/** Removes checkpoint directories for turns >= fromTurn (used after chat restore). */
export async function removeCheckpointsFrom(dir: string, fromTurn: number): Promise<void> {
	const manifests = await readAllManifests(dir);
	for (const manifest of manifests) {
		if (manifest.turn >= fromTurn) {
			await rm(path.join(dir, String(manifest.turn)), { recursive: true, force: true });
		}
	}
}
