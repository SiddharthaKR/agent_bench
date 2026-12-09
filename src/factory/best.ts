import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { shapes, type ModuleShape } from "./hdl_shape.ts";
import { collectHdlFiles } from "../tools/edit_compile.ts";
import { looksLikeTestbench } from "../tools/edit_policy.ts";
import { resolveInWorkspace } from "../tools/paths.ts";
import { structureProblems, type HdlSource } from "./structure.ts";

/**
 * The best revision seen so far: the owned files (hash, or null when absent) and the checks that passed on it.
 * Content lives in blobs named by hash. The manifest is replaced by rename, so it is always a complete earlier or later save.
 */
export interface BestCheckpoint {
	revision: string;
	files: Record<string, string | null>;
	passed: string[];
	savedAt: string;
}

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const isHdl = (name: string) => /\.(?:v|sv)$/i.test(name);

async function atomicWrite(file: string, data: Buffer | string) {
	const temp = `${file}.${process.pid}.tmp`;
	await writeFile(temp, data);
	await rename(temp, file);
}

function locate(workspace: string, name: string) {
	const found = resolveInWorkspace(workspace, name);
	if (!found.ok) throw new Error(found.text);
	return found;
}

async function readOrUndefined(file: string) {
	return readFile(file).catch(error => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
}

async function snapshot(dir: string, workspace: string, owned: readonly string[]): Promise<Record<string, string | null>> {
	const files: Record<string, string | null> = {};
	for (const name of owned) {
		const { rel, abs } = locate(workspace, name);
		const data = await readOrUndefined(abs);
		if (!data) { files[rel] = null; continue; }
		const hash = sha(data);
		await atomicWrite(path.join(dir, "blobs", hash), data);
		files[rel] = hash;
	}
	return files;
}

export async function saveBest(dir: string, workspace: string, owned: readonly string[], revision: string, passed: readonly string[]): Promise<BestCheckpoint> {
	await mkdir(path.join(dir, "blobs"), { recursive: true });
	const files = await snapshot(dir, workspace, owned);
	const best: BestCheckpoint = { revision, files, passed: [...passed], savedAt: new Date().toISOString() };
	await atomicWrite(path.join(dir, "best.json"), JSON.stringify(best));
	return best;
}

export async function loadBest(dir: string): Promise<BestCheckpoint | undefined> {
	const text = await readOrUndefined(path.join(dir, "best.json"));
	if (!text) return undefined;
	try { return JSON.parse(text.toString("utf8")) as BestCheckpoint; } catch { return undefined; }
}

async function blob(dir: string, hash: string) {
	const data = await readFile(path.join(dir, "blobs", hash));
	if (sha(data) !== hash) throw new Error(`Checkpoint blob hash mismatch for ${hash.slice(0, 12)}.`);
	return data;
}

/** Put the named owned files back to the checkpoint, verified by hash. Files outside the checkpoint's list are never touched. */
export async function restoreOwned(dir: string, workspace: string, best: BestCheckpoint, names: readonly string[]): Promise<string[]> {
	const restored: string[] = [];
	for (const name of names) {
		const { rel, abs } = locate(workspace, name);
		if (!Object.hasOwn(best.files, rel)) continue;
		const want = best.files[rel];
		if (want === null) {
			await rm(abs, { force: true });
		} else {
			const data = await blob(dir, want!);
			await mkdir(path.dirname(abs), { recursive: true });
			await writeFile(abs, data);
			if (sha(await readFile(abs)) !== want) throw new Error(`Restored ${rel} does not match its recorded hash.`);
		}
		restored.push(rel);
	}
	return restored;
}

const direction = (value: string) => value.split(" ")[0]!;
const widthOf = (value: string) => value.split(" ").slice(1).join(" ");

/** Changes to the declared interface between the best sources and the current ones. Empty means the interface is intact. */
/** Widths are compared only when both are plain numbers; [W-1:0] vs [3:0] is not judged lexically. */
function literalWidths(a: string, b: string): boolean {
	return [a, b].every((decl) => /^[\s\d:[\]]*$/.test(widthOf(decl)));
}

export function interfaceProblems(before: readonly string[], after: readonly string[]): string[] {
	const old = new Map<string, ModuleShape>(before.flatMap(s => [...shapes(s)]));
	const now = new Map<string, ModuleShape>(after.flatMap(s => [...shapes(s)]));
	const problems: string[] = [];
	for (const [name, shape] of old) {
		const next = now.get(name);
		if (!next) { problems.push(`module ${name} removed`); continue; }
		for (const [port, was] of shape.ports) {
			const is = next.ports.get(port);
			if (is === undefined) problems.push(`module ${name}: port ${port} removed (was ${was || "declared"})`);
			else if (was && is && direction(was) !== direction(is)) problems.push(`module ${name}: port ${port} direction changed from ${direction(was)} to ${direction(is)}`);
			else if (was && is && literalWidths(was, is) && widthOf(was) !== widthOf(is)) problems.push(`module ${name}: port ${port} width changed from ${widthOf(was) || "1 bit"} to ${widthOf(is) || "1 bit"}`);
		}
		for (const param of shape.params) if (!next.params.has(param)) problems.push(`module ${name}: parameter ${param} removed`);
		// A clock buffer or sub-module that disappears is not visible at the ports; public simulation models often ignore it.
		for (const type of shape.instances) if (!next.instances.has(type)) problems.push(`module ${name}: instance of ${type} removed`);
	}
	return problems;
}

export type RepairVerdict = { ok: true } | { ok: false; problems: string[]; restored: string[] };

/** Every HDL file of the project except the named ones, tagged as design or testbench (a public simulation model). */
async function projectSources(workspace: string, except: readonly string[]): Promise<HdlSource[]> {
	const skip = new Set(except.map(name => name.replace(/\\/g, "/").toLowerCase()));
	const sources: HdlSource[] = [];
	for (const rel of await collectHdlFiles(workspace, () => true)) {
		if (skip.has(rel.toLowerCase())) continue;
		const text = await readOrUndefined(locate(workspace, rel).abs);
		if (text) sources.push({ text: text.toString("utf8"), design: !looksLikeTestbench(rel) });
	}
	return sources;
}

/**
 * After a repair: if its files no longer present the interface of the best revision, or no longer keep its clock buffers, clock and
 * reset connections and synchronizers, put them back. With no best yet, the step's starting files are the reference for the
 * structure checks only; a first edit may legitimately change an interface.
 */
export async function guardRepair(dir: string, workspace: string, owned: readonly string[]): Promise<RepairVerdict> {
	const best = await loadBest(dir);
	const reference = best ?? await loadBaseline(dir);
	if (!reference) return { ok: true };
	const names = owned.map(n => locate(workspace, n).rel).filter(n => Object.hasOwn(reference.files, n) && isHdl(n));
	const before: string[] = [];
	const after: string[] = [];
	for (const name of names) {
		if (reference.files[name]) before.push((await blob(dir, reference.files[name]!)).toString("utf8"));
		after.push((await readOrUndefined(locate(workspace, name).abs))?.toString("utf8") ?? "");
	}
	const problems = [...new Set([...(best ? interfaceProblems(before, after) : []), ...structureProblems(before, after, await projectSources(workspace, names))])];
	if (!problems.length) return { ok: true };
	return { ok: false, problems, restored: await restoreOwned(dir, workspace, reference, owned) };
}

export interface CheckOutcome {
	stepId: string; passed: boolean; revision: string;
	/** The latest result per check on this revision that passed, including this one. */
	passedHere: readonly string[];
	/** Retained for callers; a rollback now restores every owned file that differs from the checkpoint, whoever edited it. */
	repaired?: readonly string[];
	/** The candidate revision right after the check ran. A pass on a revision that has since changed is stale and never promoted. */
	current?: string;
}
export type CheckVerdict =
	| { rolledBack: false; promoted?: boolean; /** Why a pass was not promoted, or why evidence was invalidated. */ note?: string }
	| { rolledBack: true; lost: string; restored: string[]; /** The restore did not complete; promotion stays blocked until it does. */ blocked?: string };

// An interrupted or failed restore is journaled so a restart finishes it and nothing is promoted meanwhile.
const journalFile = (dir: string) => path.join(dir, "restore.json");

/** True while a rollback has started and not finished. Nothing may be promoted or certified in that state. */
export async function restoreBlocked(dir: string): Promise<boolean> {
	return (await readOrUndefined(journalFile(dir))) !== undefined;
}

async function runRestore(dir: string, workspace: string, best: BestCheckpoint, names: readonly string[]): Promise<string[]> {
	await mkdir(dir, { recursive: true });
	await atomicWrite(journalFile(dir), JSON.stringify({ revision: best.revision, names }));
	const restored = await restoreOwned(dir, workspace, best, names);
	await rm(journalFile(dir), { force: true });
	return restored;
}

/** Finish a restore that was cut off. Returns the reason when it still cannot complete. */
export async function recoverPending(dir: string, workspace: string): Promise<string | undefined> {
	const raw = await readOrUndefined(journalFile(dir));
	if (!raw) return undefined;
	try {
		const journal = JSON.parse(raw.toString("utf8")) as { revision: string; names: string[] };
		const best = await loadBest(dir);
		if (!best || best.revision !== journal.revision) throw new Error("the checkpoint named by the interrupted restore is gone");
		await runRestore(dir, workspace, best, journal.names);
		return undefined;
	} catch (error) {
		return `interrupted restore not finished: ${error instanceof Error ? error.message : String(error)}`;
	}
}

/** The best checkpoint, or undefined when any of its blobs is missing or does not match its hash (its evidence no longer describes recoverable files). */
async function verifiedBest(dir: string): Promise<BestCheckpoint | undefined> {
	const best = await loadBest(dir);
	if (!best) return undefined;
	try { for (const hash of Object.values(best.files)) if (hash) await blob(dir, hash); } catch {
		await rm(path.join(dir, "best.json"), { force: true });
		return undefined;
	}
	return best;
}

/**
 * The starting owned files, kept apart from verified progress. It carries no passing evidence, so it can never be promoted;
 * it only lets a first edit that damages the project be undone. Written once.
 */
export async function saveBaseline(dir: string, workspace: string, owned: readonly string[], revision: string): Promise<void> {
	if (await readOrUndefined(path.join(dir, "baseline.json"))) return;
	await mkdir(path.join(dir, "blobs"), { recursive: true });
	const files = await snapshot(dir, workspace, owned);
	await atomicWrite(path.join(dir, "baseline.json"), JSON.stringify({ revision, files, passed: [], savedAt: new Date().toISOString() } satisfies BestCheckpoint));
}

export async function loadBaseline(dir: string): Promise<BestCheckpoint | undefined> {
	const text = await readOrUndefined(path.join(dir, "baseline.json"));
	if (!text) return undefined;
	try { return JSON.parse(text.toString("utf8")) as BestCheckpoint; } catch { return undefined; }
}

/** Put the owned files back to how they were before any edit. Only for recovery when no verified best exists. */
export async function restoreBaseline(dir: string, workspace: string, names: readonly string[]): Promise<string[]> {
	const base = await loadBaseline(dir);
	return base ? restoreOwned(dir, workspace, base, names) : [];
}

async function differing(dir: string, workspace: string, best: BestCheckpoint, extra: readonly string[]): Promise<string[]> {
	const names = new Set<string>(Object.keys(best.files));
	for (const name of extra) names.add(locate(workspace, name).rel);
	const out: string[] = [];
	for (const rel of names) {
		if (!Object.hasOwn(best.files, rel)) continue;
		const now = await readOrUndefined(locate(workspace, rel).abs);
		if ((now ? sha(now) : null) !== best.files[rel]) out.push(rel);
	}
	return out;
}

/**
 * After a check. A revision becomes the best only when every check the best passed is still passed on it, by identity
 * (never by count), and the result is not stale. Losing a check the best passed rolls back every owned file that differs from
 * the checkpoint, whichever owner edited it. A check that fails on the best revision itself withdraws that evidence.
 */
export async function guardCheck(dir: string, workspace: string, allOwned: readonly string[], check: CheckOutcome): Promise<CheckVerdict> {
	const stuck = await recoverPending(dir, workspace);
	if (stuck) return check.passed ? { rolledBack: false, promoted: false, note: stuck } : { rolledBack: true, lost: check.stepId, restored: [], blocked: stuck };
	if (check.passed) {
		if (check.current !== undefined && check.current !== check.revision) return { rolledBack: false, promoted: false, note: "stale result: the project changed while the check ran" };
		const best = await verifiedBest(dir);
		const keeps = !best || best.passed.every(id => check.passedHere.includes(id));
		if (!keeps) return { rolledBack: false, promoted: false, note: `would drop ${best!.passed.filter(id => !check.passedHere.includes(id)).join(", ")}` };
		await saveBest(dir, workspace, allOwned, check.revision, check.passedHere);
		return { rolledBack: false, promoted: true };
	}
	const best = await loadBest(dir);
	if (!best || !best.passed.includes(check.stepId)) return { rolledBack: false };
	if (best.revision === check.revision) {
		// Pass then fail on the same revision: the earlier pass is not evidence any more.
		await atomicWrite(path.join(dir, "best.json"), JSON.stringify({ ...best, passed: best.passed.filter(id => id !== check.stepId) }));
		return { rolledBack: false, note: `withdrew ${check.stepId} from the best revision` };
	}
	try {
		const restored = await runRestore(dir, workspace, best, await differing(dir, workspace, best, allOwned));
		return { rolledBack: true, lost: check.stepId, restored };
	} catch (error) {
		return { rolledBack: true, lost: check.stepId, restored: [], blocked: `restore failed: ${error instanceof Error ? error.message : String(error)}` };
	}
}
