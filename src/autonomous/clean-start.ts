import { createHash } from "node:crypto";
import { lstat, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { candidateRevision } from "../factory/supervisor.ts";

/** Why a run or trial ended. Every trial records exactly one. */
export const TERMINATION_REASONS = [
	"completed", "failed_gate", "missing_fact", "tool_unavailable", "timeout", "intervention",
	"budget_exhausted", "invalid_start", "model_error", "stopped",
] as const;
export type TerminationReason = typeof TERMINATION_REASONS[number];

export interface InventoryEntry { path: string; sha256: string; bytes: number }
export interface AllowedInput { to: string; sha256: string }
export type ViolationKind = "rtl" | "testbench" | "constraints" | "workflow" | "project_template" | "stale_output" | "modified_input" | "missing_input" | "unexpected_file" | "not_regular_file";
export interface StartViolation { path: string; kind: ViolationKind; detail: string }

export interface BenchmarkSpec {
	id: string; version: number; kind: "development" | "acceptance";
	allowedInputs: { from: string; to: string }[];
	requiredFacts: string[]; requiredGates: string[];
	budgets: { wallSeconds: number; maxRequests: number; maxAttempts: number };
}
export interface BoardFacts {
	target: { board: string; boardRevision: string; part: string };
	facts: { id: string; value: string; source: { path: string; sha256: string } }[];
	gaps: { id: string; blocking: boolean; detail: string }[];
}
export interface CleanStartManifest {
	schema: 1;
	benchmark: { id: string; version: number; kind: string };
	/** Hash of everything that defines the inputs. Equal across repeated creations. */
	inputHash: string;
	inventory: InventoryEntry[];
	allowedDependencies: { tools: Record<string, string>; discoveredAt: string };
	modelSettings: { model: string | null; server: string | null; temperature: number | null; note: string };
	budgets: BenchmarkSpec["budgets"];
	requiredGates: string[];
	blockingGaps: string[];
	createdAt: string;
}

export function sha256(data: string | Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

/** Walk everything, including build and run folders that candidateRevision ignores. Empty folders are fine. */
export async function takeInventory(root: string): Promise<{ files: InventoryEntry[]; irregular: string[] }> {
	const files: InventoryEntry[] = [];
	const irregular: string[] = [];
	async function visit(folder: string): Promise<void> {
		const entries = await readdir(join(root, folder), { withFileTypes: true });
		entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		for (const entry of entries) {
			const rel = folder ? `${folder}/${entry.name}` : entry.name;
			const info = await lstat(join(root, rel));
			if (info.isDirectory()) await visit(rel);
			else if (info.isFile()) files.push({ path: rel, sha256: sha256(await readFile(join(root, rel))), bytes: info.size });
			else irregular.push(rel);
		}
	}
	await visit("");
	return { files, irregular };
}

const RTL = /\.(v|sv|svh|vh|vhd|vhdl|vp|edf|edn)$/i;
const TESTBENCH = /(^|[\\/._-])(tb|testbench|test)([\\/._-]|$)|_tb\./i;
const STALE = /\.(bit|bin|ltx|dcp|rpt|vcd|fst|vvp|wdb|jou|pb|xpr|mcs)$|(^|\/)(\.build|\.Xil|runs|[^/]+\.(runs|cache|sim))(\/|$)|(^|\/)(vivado|hs_err|xvlog|xelab|xsim)[^/]*\.(log|jou|pb)$/i;

function classify(path: string): ViolationKind {
	if (STALE.test(path) || /\.log$/i.test(path)) return "stale_output";
	if (/\.(xdc|sdc|ucf)$/i.test(path)) return "constraints";
	if (RTL.test(path)) return TESTBENCH.test(path) ? "testbench" : "rtl";
	if (TESTBENCH.test(path)) return "testbench";
	if (/(^|\/)(workflow[^/]*\.json|factory\/goal\.json)$/i.test(path)) return "workflow";
	if (/(^|\/)(project\.json|TASK\.md|[^/]*\.tcl|[^/]*\.xpr)$/i.test(path)) return "project_template";
	return "unexpected_file";
}

/** Accept only the exact allowed inputs. Anything else in the starting workspace contaminates the run. */
export async function validateCleanStart(workspace: string, allowed: AllowedInput[]): Promise<{ valid: boolean; violations: StartViolation[]; inventory: InventoryEntry[] }> {
	const { files, irregular } = await takeInventory(workspace);
	const violations: StartViolation[] = irregular.map(path => ({ path, kind: "not_regular_file", detail: "Links and special files are not allowed." }));
	const byPath = new Map(files.map(f => [f.path, f]));
	const expected = new Map(allowed.map(a => [a.to, a.sha256]));
	for (const file of files) {
		const want = expected.get(file.path);
		if (want === undefined) violations.push({ path: file.path, kind: classify(file.path), detail: "Not an allowed starting input." });
		else if (want !== file.sha256) violations.push({ path: file.path, kind: "modified_input", detail: "Content differs from the benchmark input." });
	}
	for (const [to] of expected) if (!byPath.has(to)) violations.push({ path: to, kind: "missing_input", detail: "Allowed input is absent." });
	return { valid: violations.length === 0, violations, inventory: files };
}

/** Facts that the spec requires but the facts file does not provide, plus blocking gaps. */
export function blockingGaps(benchmark: Pick<BenchmarkSpec, "requiredFacts">, facts: Pick<BoardFacts, "facts" | "gaps">): string[] {
	const have = new Set(facts.facts.filter(f => f.value !== "" && f.source?.path).map(f => f.id));
	return [
		...benchmark.requiredFacts.filter(id => !have.has(id)).map(id => `missing_fact:${id}`),
		...facts.gaps.filter(g => g.blocking).map(g => `blocking_gap:${g.id}`),
	];
}

export function inputHash(parts: { benchmark: Pick<BenchmarkSpec, "id" | "version">; inventory: InventoryEntry[]; budgets: BenchmarkSpec["budgets"]; requiredGates: string[] }): string {
	return sha256(JSON.stringify([parts.benchmark.id, parts.benchmark.version, parts.inventory.map(i => [i.path, i.sha256]), parts.budgets, parts.requiredGates]));
}

export function buildManifest(input: {
	benchmark: BenchmarkSpec; inventory: InventoryEntry[]; tools: Record<string, string>; gaps: string[];
	model?: Partial<CleanStartManifest["modelSettings"]>; now?: Date;
}): CleanStartManifest {
	const { benchmark } = input;
	const now = (input.now ?? new Date()).toISOString();
	return {
		schema: 1,
		benchmark: { id: benchmark.id, version: benchmark.version, kind: benchmark.kind },
		inputHash: inputHash({ benchmark, inventory: input.inventory, budgets: benchmark.budgets, requiredGates: benchmark.requiredGates }),
		inventory: input.inventory,
		allowedDependencies: { tools: input.tools, discoveredAt: now },
		modelSettings: { model: null, server: null, temperature: null, note: "Fill before launch. Recorded, never chosen by the harness.", ...input.model },
		budgets: benchmark.budgets,
		requiredGates: benchmark.requiredGates,
		blockingGaps: input.gaps,
		createdAt: now,
	};
}

/** Revision of the delivered sources, using the factory's own definition. */
export const workspaceRevision = candidateRevision;

export interface BuildRecord {
	gate: string;
	/** candidateRevision of the sources the build read. */
	revision: string;
	exitCode: number;
	startedMs: number;
}
export interface ArtifactFreshness { fresh: boolean; reasons: string[] }

/**
 * A target artifact counts only when this build produced it: build succeeded, sources unchanged since,
 * the file is nonempty, written after the build started, and not byte-identical to anything in the start inventory
 * or an earlier known artifact.
 */
export async function checkArtifactFresh(artifactPath: string, build: BuildRecord, currentRevision: string, knownOldHashes: string[] = []): Promise<ArtifactFreshness> {
	const reasons: string[] = [];
	if (build.exitCode !== 0) reasons.push("build_failed");
	if (build.revision !== currentRevision) reasons.push("revision_mismatch");
	let info;
	try { info = await stat(artifactPath); } catch { return { fresh: false, reasons: [...reasons, "artifact_missing"] }; }
	if (info.size === 0) reasons.push("artifact_empty");
	if (info.mtimeMs < build.startedMs) reasons.push("older_than_build");
	if (knownOldHashes.includes(sha256(await readFile(artifactPath)))) reasons.push("matches_prior_artifact");
	return { fresh: reasons.length === 0, reasons };
}
