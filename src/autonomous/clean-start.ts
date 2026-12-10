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
export type ViolationKind = "scaffold_content" | "rtl" | "testbench" | "constraints" | "workflow" | "project_template" | "stale_output" | "modified_input" | "missing_input" | "unexpected_file" | "not_regular_file" | "evaluator_leak";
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
	/** Added after the start by the A2 bootstrap. The start itself is still defined by `inventory` and `inputHash`. */
	scaffold?: ScaffoldRecord;
}

/** Who wrote a file. Harness scaffolding is generic and never counts as authorship; a plan is model or scripted. */
export type Provenance = "harness" | "model" | "scripted";
export type ScaffoldRole = "project" | "workflow" | "goal" | "plan" | "script" | "check" | "constraints";
export interface ScaffoldFile { path: string; sha256: string; provenance: Provenance; role: ScaffoldRole }
export interface ScaffoldRecord {
	schema: 1;
	generator: "autonomous-bootstrap";
	planHash: string;
	requirementsHash: string;
	files: ScaffoldFile[];
	/** Commands and steps that stand in for a later phase and always fail until that phase supplies the real check. */
	placeholders: { name: string; phase: string }[];
	/** Added by A3 once the public checks were validated and frozen. Absent until then. */
	checks?: ChecksRecord;
}
/** A frozen set of generated public checks. Any later change to a listed file, or an extra file in checks/, breaks the freeze. */
export interface ChecksRecord {
	schema: 1;
	/** Bumped only by a separately reviewed amendment; a first freeze is version 1. */
	version: number;
	/** sha256 over the sorted "path:sha256" lines of every frozen file. */
	hash: string;
	files: { path: string; sha256: string; provenance: Provenance }[];
	/** Who wrote the checks. Scripted checks never count as model output. */
	authoredBy: { provenance: Provenance; model: string | null };
	/** Placeholder commands replaced by real ones, with the command that now stands in their place. */
	replaced: { gate: string; from: string; to: string }[];
	/** The validation each checker passed: control passed, every wrong variant rejected. */
	validation: { gate: string; benchSha256: string; variants: number; detected: number; report: string }[];
	/** Workflow protection entries added by the freeze. */
	protect: string[];
	/** Added by A5: the target constraints and build gates frozen with the checks. The XDC is harness-generated from facts or model-authored; the same checker judges both. */
	build?: { specSha256: string; xdc: { path: string; provenance: Provenance; sha256: string }; gates: string[]; part: string };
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

/**
 * Files the bootstrap may add after the start, and the role each plays. Scaffolding is project, workflow and ownership
 * metadata plus one generic placeholder script. RTL, testbenches and constraints are never scaffolding.
 */
const SCAFFOLD_PATHS: { role: ScaffoldRole; test: RegExp }[] = [
	{ role: "project", test: /^project\.json$/ }, { role: "workflow", test: /^workflow(-author)?\.json$/ },
	{ role: "goal", test: /^factory\/goal\.json$/ }, { role: "plan", test: /^design\/plan\.json$/ },
	{ role: "script", test: /^(?:scaffold|checks)\/[a-z0-9_-]+(\.check)?\.(mjs|json|tcl)$/ },
	{ role: "constraints", test: /^constraints\/[a-z0-9_-]+\.xdc$/ },
	{ role: "check", test: /^checks\/[A-Za-z0-9_.-]+\.(sv|v|svh)$/ },
];
export function scaffoldRoleOf(path: string): ScaffoldRole | undefined { return SCAFFOLD_PATHS.find(p => p.test.test(path))?.role; }

/** Validate a bootstrapped workspace: start inputs plus declared scaffolding, nothing else, every hash unchanged. */
export async function validateScaffolded(workspace: string, manifest: Pick<CleanStartManifest, "inventory" | "scaffold">): Promise<{ valid: boolean; violations: StartViolation[]; authorship: { model: number; script: number; harness: number } }> {
	const scaffold = manifest.scaffold?.files ?? [];
	const early: StartViolation[] = [];
	for (const f of scaffold) {
		if (scaffoldRoleOf(f.path) !== f.role) early.push({ path: f.path, kind: f.role === "script" || f.role === "plan" ? "unexpected_file" : classify(f.path), detail: `${f.path} cannot be declared as ${f.role} scaffolding. RTL, testbenches and constraints are model output, never harness scaffolding.` });
		else if (f.role === "plan" && f.provenance === "harness") early.push({ path: f.path, kind: "unexpected_file", detail: "A design plan is written by the model or supplied as a scripted control, never by the harness." });
		else if (f.role === "check" && f.provenance === "harness") early.push({ path: f.path, kind: "testbench", detail: "A public check is written by the model or supplied as a scripted control, never by the harness." });
		else if (f.role !== "plan" && f.role !== "check" && f.role !== "constraints" && f.provenance !== "harness") early.push({ path: f.path, kind: "unexpected_file", detail: `${f.path} is generic scaffolding and must have harness provenance.` });
	}
	const allowed: AllowedInput[] = [...manifest.inventory.map(i => ({ to: i.path, sha256: i.sha256 })), ...scaffold.filter(f => !early.some(e => e.path === f.path)).map(f => ({ to: f.path, sha256: f.sha256 }))];
	const checked = await validateCleanStart(workspace, allowed);
	const violations = [...early, ...checked.violations.filter(v => !early.some(e => e.path === v.path))];
	const count = (p: Provenance) => scaffold.filter(f => f.provenance === p).length;
	return { valid: violations.length === 0, violations, authorship: { model: count("model"), script: count("scripted"), harness: count("harness") } };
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

/**
 * Evaluator material must never reach a workspace. Content hashes catch a renamed copy of any file under the evaluator
 * folder; the path rules in validateCleanStart catch the rest. The control RTL, wrong variants and reference checker
 * live under examples/autonomous/<benchmark>/evaluator/ and are never listed as allowed inputs.
 */
export async function findEvaluatorLeaks(workspace: string, evaluatorDir: string): Promise<StartViolation[]> {
	const secret = new Map((await takeInventory(evaluatorDir)).files.filter(f => f.bytes > 0).map(f => [f.sha256, f.path] as const));
	const { files } = await takeInventory(workspace);
	return files.filter(f => secret.has(f.sha256)).map(f => ({ path: f.path, kind: "evaluator_leak" as const, detail: `Identical to evaluator file ${secret.get(f.sha256)}. Evaluator material is never given to a solver.` }));
}
