import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { sha256, workspaceRevision } from "./clean-start.ts";
import type { BuildSpec } from "./impl-gates.mjs";

/**
 * Gate runner shared by the end-to-end command and the clean rebuild. It runs each project command in order through the frozen
 * drivers and binds every result to the exact input files it read (hashes taken before the run) and the evidence files it
 * produced (hashes taken after). The package step recomputes both and rejects any difference, so a result can never be
 * attached to inputs other than the ones it was produced from.
 */
export interface FileHash { path: string; sha256: string }
export interface GateRecord {
	gate: string;
	command: string;
	passed: boolean;
	exitCode: number | null;
	startedAt: string;
	seconds: number;
	/** Full stdout and stderr of the frozen driver, capped. */
	output: string;
	/** Workspace revision (candidateRevision) when the gate started and when it finished. */
	revision: string;
	revisionAfter: string;
	inputs: FileHash[];
	evidence: FileHash[];
	buildId?: string;
	/** Source-side digest: sha256 over the sorted path:sha256 lines of `inputs`. */
	inputsDigest: string;
}
export const BUILD_GATES = ["synth", "impl", "timing", "bitstream"] as const;
export const isBuildGate = (g: string): boolean => (BUILD_GATES as readonly string[]).includes(g);
/** Reports each build gate judges. Mirrors REQUIRED in impl-gates.mjs. */
export const GATE_REPORTS: Record<string, string[]> = {
	synth: ["vivado.log", "post_synth_utilization.rpt"],
	impl: ["vivado.log", "route_status.rpt", "drc.rpt", "utilization.rpt"],
	timing: ["vivado.log", "timing_summary.rpt", "check_timing.rpt"],
	bitstream: ["vivado.log"],
};
export const digestOf = (files: FileHash[]): string => sha256([...files].sort((a, b) => a.path < b.path ? -1 : 1).map(f => `${f.path}:${f.sha256}`).join("\n"));
const MISSING = "missing";

export async function hashFiles(workspace: string, paths: string[]): Promise<FileHash[]> {
	const out: FileHash[] = [];
	for (const path of [...new Set(paths)].sort()) out.push({ path, sha256: existsSync(join(workspace, path)) ? sha256(await readFile(join(workspace, path))) : MISSING });
	return out;
}
async function listFiles(workspace: string, folder: string): Promise<string[]> {
	if (!existsSync(join(workspace, folder))) return [];
	const out: string[] = [];
	for (const e of await readdir(join(workspace, folder), { withFileTypes: true })) {
		const rel = `${folder}/${e.name}`;
		if (e.isDirectory()) out.push(...await listFiles(workspace, rel)); else if (e.isFile()) out.push(rel);
	}
	return out;
}
async function readJson<T>(path: string): Promise<T | undefined> { try { return JSON.parse(await readFile(path, "utf8")) as T; } catch { return undefined; } }

/** The files a gate reads. Simulation and fact checks: every frozen check file plus the planned sources. Build gates: the frozen build inputs. */
export async function gateInputs(workspace: string, gate: string): Promise<FileHash[]> {
	if (isBuildGate(gate)) {
		const spec = await readJson<BuildSpec>(join(workspace, "checks/build.json"));
		return hashFiles(workspace, spec ? [...spec.sources, spec.xdc, spec.tcl, "checks/build.json"] : ["checks/build.json"]);
	}
	const compile = await readJson<{ sources: string[] }>(join(workspace, "checks/compile.json"));
	const checks = (await listFiles(workspace, "checks")).filter(f => !f.startsWith("checks/.build"));
	return hashFiles(workspace, [...(compile?.sources ?? []), ...checks, "design/plan.json"]);
}

/** Id of the latest build, or undefined. */
export async function latestBuildId(workspace: string, buildDir = ".build"): Promise<string | undefined> {
	const latest = await readJson<{ id: string }>(join(workspace, buildDir, "latest.json"));
	return latest && /^b\d+$/.test(latest.id) ? latest.id : undefined;
}

/** The report files and artifact the build gate judged, hashed now. Missing files are recorded as such. */
export async function gateEvidence(workspace: string, gate: string): Promise<{ files: FileHash[]; buildId?: string }> {
	if (!isBuildGate(gate)) return { files: [] };
	const spec = await readJson<BuildSpec>(join(workspace, "checks/build.json"));
	const id = await latestBuildId(workspace, spec?.buildDir);
	if (!spec || !id) return { files: [] };
	const base = `${spec.buildDir}/${id}`;
	const names = [...GATE_REPORTS[gate]!, "summary.json", ...(gate === "bitstream" ? [`${spec.top}.bit`] : [])];
	return { files: await hashFiles(workspace, names.map(n => `${base}/${n}`)), buildId: id };
}

export interface RunGatesOptions {
	/** Gates to run, in order. Defaults to every command in project.json in file order. */
	gates?: string[];
	/** Append VIVADO_START / VIVADO_END lines around the gate that runs the build (synth). */
	vivadoLog?: string;
	/** Test seam: runs before a gate. Production runs never use it. */
	before?: (gate: string, workspace: string) => Promise<void>;
	onGate?: (record: GateRecord) => void;
}

/** Run gates until one fails. The remaining gates are not run, so they have no record. */
export async function runGates(workspace: string, options: RunGatesOptions = {}): Promise<GateRecord[]> {
	const project = JSON.parse(await readFile(join(workspace, "project.json"), "utf8")) as { commands: Record<string, { run: string; seconds?: number }> };
	const order = options.gates ?? Object.keys(project.commands);
	const records: GateRecord[] = [];
	for (const gate of order) {
		const entry = project.commands[gate];
		if (!entry) throw new Error(`project.json has no command ${gate}.`);
		await options.before?.(gate, workspace);
		const inputs = await gateInputs(workspace, gate);
		const revision = await workspaceRevision(workspace);
		const startedAt = new Date();
		const logVivado = gate === "synth" && options.vivadoLog;
		if (logVivado) await appendFile(options.vivadoLog!, `VIVADO_START ${startedAt.toISOString()}\n`);
		const [node, ...args] = entry.run.split(/\s+/);
		const t = Date.now();
		const r = spawnSync(node === "node" ? process.execPath : node!, args, { cwd: workspace, encoding: "utf8", maxBuffer: 64 << 20, timeout: (entry.seconds ?? 120) * 1000, windowsHide: true });
		const seconds = Math.round((Date.now() - t) / 100) / 10;
		if (logVivado) await appendFile(options.vivadoLog!, `VIVADO_END ${new Date().toISOString()}\n`);
		const evidence = await gateEvidence(workspace, gate);
		const record: GateRecord = {
			gate, command: entry.run, passed: r.status === 0, exitCode: r.status, startedAt: startedAt.toISOString(), seconds,
			output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`.slice(0, 200_000), revision, revisionAfter: await workspaceRevision(workspace),
			inputs, evidence: evidence.files, buildId: evidence.buildId, inputsDigest: digestOf(inputs),
		};
		records.push(record);
		options.onGate?.(record);
		if (!record.passed) break;
	}
	return records;
}

export async function fileSize(path: string): Promise<number | undefined> { try { return (await stat(path)).size; } catch { return undefined; } }
