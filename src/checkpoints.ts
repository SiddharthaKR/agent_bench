import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export const MAX_CHECKPOINT_BYTES = 5 * 1024 * 1024;

export interface CheckpointFileEntry {
	path: string;
	existed: boolean;
	backup?: string;
	notRestorable?: boolean;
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

export async function readCheckpoint(dir: string, turn: number): Promise<CheckpointManifest | null> {
	return readManifest(dir, turn);
}

/** Restores every file changed from targetTurn onward, newest turn first. */
export async function restoreFilesToTurn(
	dir: string,
	workspace: string,
	targetTurn: number,
): Promise<{ restored: string[]; notRestorable: string[] }> {
	const manifests = (await readAllManifests(dir))
		.filter((m) => m.turn >= targetTurn)
		.sort((a, b) => b.turn - a.turn);
	const restored: string[] = [];
	const notRestorable: string[] = [];
	const resolvedWorkspace = path.resolve(workspace);

	for (const manifest of manifests) {
		for (const entry of manifest.files) {
			if (entry.notRestorable) {
				if (!notRestorable.includes(entry.path)) notRestorable.push(entry.path);
				continue;
			}
			const abs = path.resolve(resolvedWorkspace, entry.path);
			const rel = path.relative(resolvedWorkspace, abs);
			if (rel.startsWith("..") || path.isAbsolute(rel)) continue;

			if (!entry.existed) {
				await rm(abs, { force: true });
			} else if (entry.backup) {
				const buf = await readFile(path.join(dir, String(manifest.turn), entry.backup));
				await mkdir(path.dirname(abs), { recursive: true });
				await writeFile(abs, buf);
			}
			if (!restored.includes(entry.path)) restored.push(entry.path);
		}
	}
	return { restored, notRestorable };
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
