import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { loadProjectConfig } from "../project.ts";
import { lineDiff } from "../diff.ts";
import type { AgentStep, Workflow, WorkflowRunState } from "../shared/api.ts";
import { copyProjectSources } from "../try-both.ts";
import { resolveInWorkspace } from "../tools/paths.ts";
import { candidateRevision } from "./supervisor.ts";

interface CandidateRecord {
	source: string;
	files: Record<string, string>;
	/** Inputs the harness generated into the candidate. They never come from or go back to the source. */
	generated?: string[];
	/** Inputs the run needs whatever their size. Kept for promotion and resume. */
	required?: string[];
}

export class FactoryPromotionError extends Error {
	override name = "FactoryPromotionError";
}

async function publishedRevision(target: string) {
	const exists = await stat(target).then(() => true).catch(error => {
		if (error.code !== "ENOENT") throw error;
		return false;
	});
	return exists ? candidateRevision(target) : undefined;
}

async function publish(staging: string, target: string, revision: string) {
	for (let attempt = 0; ; attempt++) {
		const existing = await publishedRevision(target);
		if (existing !== undefined) {
			if (existing !== revision) throw new Error("Previously published snapshot has changed.");
			return;
		}
		try {
			await rename(staging, target);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EEXIST" || code === "ENOTEMPTY") {
				if (await publishedRevision(target) !== revision) throw new Error("Previously published snapshot has changed.");
				return;
			}
			if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") throw error;
			// A filesystem reader can briefly block a directory rename on Windows.
			if (attempt >= 6) throw new FactoryPromotionError(`Factory promotion rename failed (${code}).`, { cause: error });
			await wait(10 * 2 ** attempt);
		}
	}
}

// tb_checks fills only the marked CHECKS section and is held to the step's declared outputs like write_file (REL3-A6 s2-2).
const safeTools = new Set(["read_file", "repo_map", "write_file", "replace_lines", "edit_text", "tb_checks", "search_code", "calc_fixed", "calc_cordic", "calc_crc", "calc_numbers", "calc_float", "calc_sizing", "ask_user", "use_skill", "trace_drivers", "ip_search", "ip_params", "ip_pins", "knowledge_search", "wave_signals", "wave_window", "wave_find", "wave_diff"]);

function inside(root: string, relative: string) {
	const result = resolveInWorkspace(root, relative);
	if (!result.ok) throw new Error(result.text);
	return result;
}

function hash(data: Buffer) {
	return createHash("sha256").update(data).digest("hex");
}

/** A factory command is a project-supplied, trusted check driver. The model never supplies a shell string. */
function driverCommand(command: string) {
	const [node, driver, ...args] = command.trim().split(/\s+/);
	if (node !== "node" || !driver || !/^checks\/(?:[\w-]+\/)*[\w-]+\.mjs$/.test(driver) || args.some(arg => !/^[\w-]+$/.test(arg))) {
		throw new Error("Factory checks require a trusted node checks/<driver>.mjs command with literal arguments.");
	}
	return { program: process.execPath, args: [driver, ...args] };
}

/** Each run owns its candidate and stores trusted metadata outside of model-writable paths. */
export async function prepareFactoryCandidate(sourceDir: string, runsDir: string, id: string, workflow: Workflow, restore = false, generated: Readonly<Record<string, string>> = {}, required: readonly string[] = []) {
	if (!workflow.factory) return undefined;
	if (!/^[\w-]+$/.test(id)) throw new Error("Invalid factory run ID.");
	const source = await realpath(sourceDir);
	const root = path.resolve(runsDir, "factory", id);
	const projectRelative = path.relative(source, root);
	if (!path.isAbsolute(projectRelative) && !projectRelative.startsWith(".." + path.sep) && !projectRelative.split(path.sep).includes("runs")) {
		throw new Error("Place factory run data outside the project or under its excluded runs directory.");
	}
	const workspace = path.join(root, "candidate");
	const recordFile = path.join(root, "candidate.json");
	let record: CandidateRecord;
	if (restore) {
		record = JSON.parse(await readFile(recordFile, "utf8"));
		if (record.source !== source) throw new Error("Factory resume requires the original project.");
		await realpath(workspace);
	} else {
		await mkdir(path.dirname(root), { recursive: true });
		await mkdir(root);
		const { snapshot } = await copyProjectSources(source, workspace, undefined, new Set(required));
		// Never let a worker or check run without an input it needs: name the dependency instead.
		const unstaged = required.filter(name => !snapshot.has(name));
		if (unstaged.length) {
			await rm(root, { recursive: true, force: true });
			throw new Error(`Required input was not staged: ${unstaged.join(", ")}. Build products, links and excluded folders are not copied into the candidate.`);
		}
		// Generated check inputs are sealed with the copy. A project file at the same path is configuration we never overwrite.
		for (const [name, content] of Object.entries(generated)) {
			const file = inside(workspace, name);
			if (snapshot.has(file.rel) || await stat(path.join(source, file.rel)).then(() => true, () => false)) {
				await rm(root, { recursive: true, force: true });
				throw new Error(`The project already has ${file.rel}. Automatic preparation never overwrites project files.`);
			}
			await mkdir(path.dirname(file.abs), { recursive: true });
			await writeFile(file.abs, content, { flag: "wx" });
			snapshot.set(file.rel, hash(Buffer.from(content)));
		}
		record = { source, files: Object.fromEntries(snapshot), ...(Object.keys(generated).length ? { generated: Object.keys(generated).map(name => inside(workspace, name).rel) } : {}), ...(required.length ? { required: [...required] } : {}) };
		await writeFile(recordFile, JSON.stringify(record), { flag: "wx" });
	}
	const goal = inside(workspace, workflow.factory.goal).rel;
	const reserved = (name: string) => /(^|\/)(?:checks|node_modules|\.git)(?:\/|$)/i.test(name)
		|| /(?:^|\/)(?:project|package)\.json$/i.test(name) || name.toLowerCase() === goal.toLowerCase();
	for (const step of workflow.steps) {
		if (step.inputs?.some(input => input.stageAs)) throw new Error("Factory workflows read input ports in place.");
		if (!["agent", "command", "research"].includes(step.type)) throw new Error(`Unsupported factory step type: ${step.type}`);
	}
	async function pinned(name: string) {
		const file = inside(workspace, name);
		if (!Object.hasOwn(record.files, file.rel) || hash(await readFile(file.abs)) !== record.files[file.rel]) {
			throw new Error(`Factory check input changed since the candidate was created: ${file.rel}`);
		}
	}
	// Protected inputs (the project's own benches, check drivers and the goal) must still match the sealed copy before any check runs.
	const protectedNames = (workflow.protect ?? []).map(entry => entry.replace(/\{([^{}]+)\}/g, (_, key: string) => workflow.vars[key] ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()).filter(Boolean);
	// REL3-A6 S2: a generated file that a step declares as its own output (the harness's reproducer bench) is that step's
	// starting point, not a sealed check input. Other steps still protect it through their own protect lists.
	const seeds = new Set(workflow.steps.flatMap(step => (step.outputs ?? []).flatMap(port => port.path ? [port.path.replace(/\\/g, "/").toLowerCase()] : [])));
	const sealed = Object.keys(record.files).filter(name => ((record.generated ?? []).includes(name) && !seeds.has(name.toLowerCase()))
		|| protectedNames.some(entry => name.toLowerCase() === entry || name.toLowerCase().startsWith(entry + "/")));
	async function commands() {
		await pinned("project.json");
		for (const name of sealed) await pinned(name);
		const loaded = await loadProjectConfig(workspace);
		if (loaded.error) throw new Error(loaded.error);
		return loaded.config.commands;
	}
	async function resolveFactoryCommand(name: string) {
		const entry = (await commands()).find(item => item.name === name);
		if (!entry) throw new Error(`Unknown factory project command: ${name}`);
		const invocation = driverCommand(entry.run);
		await pinned(invocation.args[0]!);
		return invocation;
	}
	return {
		workspace, factoryCandidate: true, factoryJobsDir: path.join(root, "jobs"), factoryCheckpointDir: path.join(root, "best"),
		async promoteFactoryCandidate(revision: string) {
			if (!/^[a-f0-9]{64}$/.test(revision) || await candidateRevision(workspace) !== revision) throw new Error("Candidate changed after its checks passed.");
			const target = path.join(root, "promoted", revision);
			await mkdir(path.dirname(target), { recursive: true });
			const staging = await mkdtemp(path.join(path.dirname(target), ".stage-"));
			try {
				const { snapshot } = await copyProjectSources(workspace, staging, undefined, new Set([...(record.required ?? []), ...(record.generated ?? [])]));
				if (await candidateRevision(staging) !== revision) throw new Error("Published sources differ from the verified revision.");
				for (const name of new Set([...Object.keys(record.files), ...snapshot.keys()])) {
					// Generated files are never published, so the open project has nothing of theirs to compare.
					if (record.files[name] === snapshot.get(name) || (record.generated ?? []).includes(name)) continue;
					const original = inside(source, name);
					const current = await readFile(original.abs).then(hash).catch(error => {
						if (error.code !== "ENOENT") throw error;
						return undefined;
					});
					if (current !== record.files[name]) throw new Error(`Source changed while the factory ran: ${name}`);
				}
				await publish(staging, target, revision);
				return target;
			} finally {
				await rm(staging, { recursive: true, force: true, maxRetries: 6, retryDelay: 20 });
			}
		},
		resolveFactoryCommand,
		async authorizeFactoryCommand(program: string, args: string[], cwd: string) {
			if (path.resolve(cwd) !== workspace || program !== process.execPath) throw new Error("Factory refused an unapproved executable or directory.");
			for (const entry of await commands()) {
				let invocation;
				try { invocation = driverCommand(entry.run); } catch { continue; }
				if (JSON.stringify(args) === JSON.stringify(invocation.args)) {
					await pinned(args[0]!);
					return;
				}
			}
			throw new Error("Factory refused an unapproved command.");
		},
		workerOutputs(step: AgentStep) {
			return (step.outputs ?? []).map(port => {
				if (!port.path) throw new Error("Factory writes require a literal output path.");
				const name = port.path.replace(/\{([^{}]+)\}/g, (_, key: string) => workflow.vars[key] ?? "");
				const { rel } = inside(workspace, name);
				if (reserved(rel) || !/\.(?:svh?|vh?|vhdl?|md|json)$/i.test(rel)) throw new Error(`Protected factory output: ${rel}`);
				return rel;
			});
		},
	};
}

export function factoryToolSelection(profile: string[], selected?: string[]) {
	return (selected ?? profile).filter(tool => safeTools.has(tool));
}

export interface FactoryCandidateChange { path: string; status: "added" | "modified" | "deleted"; added: number; removed: number }

const changeSkip = new Set([".git", ".build", ".Xil", "node_modules", "runs", "dist"]);

/** REL3-A4: what a factory candidate changed relative to its sealed copy of the source. Generated check inputs are not changes. */
export async function factoryCandidateChanges(workspace: string): Promise<FactoryCandidateChange[]> {
	const record: CandidateRecord = JSON.parse(await readFile(path.join(path.dirname(workspace), "candidate.json"), "utf8"));
	const generated = new Set(record.generated ?? []);
	const current = new Map<string, string>();
	for (const entry of await readdir(workspace, { withFileTypes: true, recursive: true })) {
		if (!entry.isFile()) continue;
		const rel = path.relative(workspace, path.join(entry.parentPath, entry.name)).replace(/\\/g, "/");
		if (rel.split("/").slice(0, -1).some(part => changeSkip.has(part) || /\.(?:runs|cache|sim)$/.test(part))) continue;
		current.set(rel, hash(await readFile(path.join(workspace, rel))));
	}
	const changes: FactoryCandidateChange[] = [];
	for (const name of [...new Set([...Object.keys(record.files), ...current.keys()])].sort()) {
		if (generated.has(name) || record.files[name] === current.get(name)) continue;
		const status = !Object.hasOwn(record.files, name) ? "added" : current.has(name) ? "modified" : "deleted";
		const after = status === "deleted" ? "" : await readFile(path.join(workspace, name), "utf8");
		const before = status === "added" ? "" : await readFile(path.join(record.source, name), "utf8").catch(() => "");
		const diff = lineDiff(before, after, 0);
		changes.push({ path: name, status, added: diff.filter(l => l.kind === "add").length, removed: diff.filter(l => l.kind === "del").length });
	}
	return changes;
}

/** A reviewable result for the conversation: verification, where the candidate is, what changed, and that nothing was applied. */
export function describeFactoryResult(state: WorkflowRunState, changes: FactoryCandidateChange[], diffs: Record<string, string> = {}, applied?: { files: string[]; backup: string }): string {
	const factory = state.factory;
	if (!factory) return "";
	const lines = [state.verifiedCandidate
		? `Verified candidate: ${state.verifiedCandidate.checkStepIds.join(", ")} passed on the final revision.`
		: "Not verified: the required checks did not all pass on the final revision."];
	lines.push(`Candidate: ${factory.workspace}`);
	if (factory.promotedWorkspace) lines.push(`Published snapshot: ${factory.promotedWorkspace}`);
	lines.push(changes.length ? "Changed files:" : "Changed files: none");
	for (const change of changes) {
		lines.push(`- ${change.status} ${change.path} (+${change.added} -${change.removed})`);
		if (diffs[change.path]) lines.push(diffs[change.path]!);
	}
	lines.push(applied
		? `Applied to the open project: ${applied.files.join(", ")}. The originals are kept in ${applied.backup}.`
		: "Not applied to the open project. Applying the change needs the user's approval.");
	return lines.join("\n");
}

/** Up to `maxLines` changed lines per modified file, for a concise review. */
export async function factoryCandidateDiffs(workspace: string, changes: FactoryCandidateChange[], maxLines = 20): Promise<Record<string, string>> {
	const record: CandidateRecord = JSON.parse(await readFile(path.join(path.dirname(workspace), "candidate.json"), "utf8"));
	const out: Record<string, string> = {};
	for (const change of changes.filter(c => c.status === "modified")) {
		const diff = lineDiff(await readFile(path.join(record.source, change.path), "utf8").catch(() => ""), await readFile(path.join(workspace, change.path), "utf8"), 0);
		const shown = diff.slice(0, maxLines).map(l => (l.kind === "add" ? "+" : "-") + l.text);
		if (diff.length > maxLines) shown.push(`… ${diff.length - maxLines} more changed lines`);
		out[change.path] = shown.join("\n");
	}
	return out;
}

/** Files a factory run may apply to the source: reviewed changes only, never run metadata or generated check inputs. */
export function applicableChanges(changes: FactoryCandidateChange[]): FactoryCandidateChange[] {
	return changes.filter(change => !/^(?:factory|checks)\//i.test(change.path));
}

/**
 * REL3-A4.5: apply a verified candidate's reviewed source changes to the open project.
 * Refuses unless the candidate is still at the verified revision and every affected source file, and every input the
 * checks read, is unchanged since the candidate was created. Originals are kept under the run's applied/ folder first, and a failed write restores them.
 */
/** The first project input the candidate's checks read that has changed in the open project since the candidate was created. */
export async function changedCandidateInput(workspace: string, skip: ReadonlySet<string> = new Set()): Promise<string | undefined> {
	const record: CandidateRecord = JSON.parse(await readFile(path.join(path.dirname(workspace), "candidate.json"), "utf8"));
	for (const name of (record.required ?? []).filter(name => !skip.has(name))) {
		const current = await readFile(inside(record.source, name).abs).then(hash, error => {
			if (error.code === "ENOENT") return undefined;
			throw error;
		});
		if (current !== record.files[name]) return name;
	}
	return undefined;
}

export async function applyFactoryCandidate(workspace: string, verifiedRevision: string): Promise<{ files: string[]; backup: string }> {
	const runRoot = path.dirname(workspace);
	const record: CandidateRecord = JSON.parse(await readFile(path.join(runRoot, "candidate.json"), "utf8"));
	if (!/^[a-f0-9]{64}$/.test(verifiedRevision) || await candidateRevision(workspace) !== verifiedRevision) {
		throw new Error("The candidate is not the verified revision. Nothing was applied.");
	}
	const changes = applicableChanges(await factoryCandidateChanges(workspace));
	const sourceHash = (name: string) => readFile(inside(record.source, name).abs).then(hash, error => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
	for (const change of changes) {
		if (await sourceHash(change.path) !== record.files[change.path]) throw new Error(`${change.path} changed since the candidate was created. Nothing was applied.`);
	}
	// The verified result also depends on the inputs its checks read without changing them: the project file, other
	// design sources and the project's benches. Applying over a newer version would combine unverified pieces.
	const drifted = await changedCandidateInput(workspace, new Set(changes.map(change => change.path)));
	if (drifted) throw new Error(`${drifted} changed since the candidate was created. The checks used the earlier version. Nothing was applied.`);
	const backup = path.join(runRoot, "applied", verifiedRevision);
	await rm(backup, { recursive: true, force: true });
	await mkdir(backup, { recursive: true });
	for (const change of changes.filter(c => c.status !== "added")) {
		const target = path.join(backup, change.path);
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, await readFile(inside(record.source, change.path).abs));
	}
	await writeFile(path.join(backup, "applied.json"), JSON.stringify({ source: record.source, revision: verifiedRevision, changes }, null, "\t"));
	const done: FactoryCandidateChange[] = [];
	try {
		for (const change of changes) {
			const target = inside(record.source, change.path).abs;
			if (change.status === "deleted") await rm(target);
			else {
				await mkdir(path.dirname(target), { recursive: true });
				const temp = `${target}.bench-apply-${process.pid}`;
				await writeFile(temp, await readFile(path.join(workspace, change.path)));
				await rename(temp, target);
			}
			done.push(change);
		}
	} catch (error) {
		for (const change of done.reverse()) {
			const target = inside(record.source, change.path).abs;
			if (change.status === "added") await rm(target, { force: true });
			else await writeFile(target, await readFile(path.join(backup, change.path)));
		}
		throw new Error(`Applying failed and the original files were restored: ${(error as Error).message}`);
	}
	return { files: changes.map(c => c.path), backup };
}
