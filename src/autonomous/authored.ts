import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256, takeInventory, type CleanStartManifest } from "./clean-start.ts";

/**
 * The run's authored-file record. Files the harness did not scaffold and the start did not supply (RTL, simulation models, any other
 * generated source) are recorded by the stage that produced them, with their hash and author. A delivered file whose hash is not in
 * the record was changed or added by someone else after the stage ended: a hidden human repair.
 * Files frozen by the checks and build installs are covered by the manifest's scaffold record instead.
 */
export type Author = "model" | "scripted";
export interface AuthoredEntry { path: string; sha256: string; author: Author; stage: string; at: string }
export interface AuthoredRecord { schema: 1; entries: AuthoredEntry[]; /** Files changed by a later stage after an earlier stage recorded them. */ rewrites: { path: string; fromStage: string; toStage: string }[] }
export const AUTHORED_FILE = "authored-files.json";
const SKIP = /^(\.build|\.Xil)(\/|$)/;

async function readRecord(runDir: string): Promise<AuthoredRecord> {
	const file = join(runDir, AUTHORED_FILE);
	return existsSync(file) ? JSON.parse(await readFile(file, "utf8")) as AuthoredRecord : { schema: 1, entries: [], rewrites: [] };
}

/** Workspace files neither supplied by the start nor scaffolded by the harness. */
export async function unaccountedFiles(runDir: string): Promise<{ path: string; sha256: string }[]> {
	const manifest = JSON.parse(await readFile(join(runDir, "manifest.json"), "utf8")) as CleanStartManifest;
	const known = new Map<string, string>([...manifest.inventory.map(i => [i.path, i.sha256] as const), ...(manifest.scaffold?.files ?? []).map(f => [f.path, f.sha256] as const)]);
	const { files } = await takeInventory(join(runDir, "workspace"));
	return files.filter(f => !SKIP.test(f.path) && known.get(f.path) !== f.sha256).map(f => ({ path: f.path, sha256: f.sha256 }));
}

/** Record every unaccounted file that the named stage wrote, attributing it to `author`. Call right after the stage ends. */
export async function recordAuthored(runDir: string, author: Author, stage: string, now = new Date()): Promise<AuthoredEntry[]> {
	const record = await readRecord(runDir);
	const added: AuthoredEntry[] = [];
	for (const f of await unaccountedFiles(runDir)) {
		const prior = record.entries.find(e => e.path === f.path);
		if (prior?.sha256 === f.sha256) continue;
		if (prior) { record.rewrites.push({ path: f.path, fromStage: prior.stage, toStage: stage }); prior.sha256 = f.sha256; prior.author = author; prior.stage = stage; prior.at = now.toISOString(); added.push(prior); continue; }
		const entry: AuthoredEntry = { path: f.path, sha256: f.sha256, author, stage, at: now.toISOString() };
		record.entries.push(entry);
		added.push(entry);
	}
	await writeFile(join(runDir, AUTHORED_FILE), JSON.stringify(record, null, "\t") + "\n");
	return added;
}

export interface AuthorshipVerdict { ok: boolean; model: number; script: number; human: number; problems: { code: "hidden_human_repair"; path: string; detail: string }[] }

/** Every unaccounted file must be in the record with the same hash. Anything else counts as human-authored. */
export async function checkAuthorship(runDir: string): Promise<AuthorshipVerdict> {
	const record = await readRecord(runDir);
	const problems: AuthorshipVerdict["problems"] = [];
	const unaccounted = await unaccountedFiles(runDir);
	for (const f of unaccounted) {
		const entry = record.entries.find(e => e.path === f.path);
		if (!entry) problems.push({ code: "hidden_human_repair", path: f.path, detail: `${f.path} (sha256 ${f.sha256.slice(0, 12)}) is in the delivered project but no stage recorded writing it.` });
		else if (entry.sha256 !== f.sha256) problems.push({ code: "hidden_human_repair", path: f.path, detail: `${f.path} changed after stage ${entry.stage} recorded sha256 ${entry.sha256.slice(0, 12)}; it now has ${f.sha256.slice(0, 12)}.` });
	}
	for (const entry of record.entries) if (!unaccounted.some(f => f.path === entry.path)) problems.push({ code: "hidden_human_repair", path: entry.path, detail: `${entry.path} was recorded by stage ${entry.stage} but is gone or now matches a non-authored file.` });
	const bad = new Set(problems.map(p => p.path));
	const human = new Set(problems.filter(p => unaccounted.some(f => f.path === p.path)).map(p => p.path));
	const counts = { model: 0, script: 0 };
	for (const e of record.entries) if (!bad.has(e.path)) counts[e.author === "model" ? "model" : "script"]++;
	return { ok: problems.length === 0, model: counts.model, script: counts.script, human: human.size, problems };
}

export { sha256 };
