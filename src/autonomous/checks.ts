import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { CheckerSpec } from "./bootstrap.ts";
import { CONTRACT_PATH, PLACEHOLDER_PATH } from "./bootstrap.ts";
import { loadControlSet, renderValidation, validateChecker, type CheckerContract, type ValidationReport } from "./checker-validation.ts";
import { sha256, validateScaffolded, type ChecksRecord, type CleanStartManifest, type Provenance, type ScaffoldFile, type StartViolation } from "./clean-start.ts";
import { readPlanState, recordEvidence, writePlanState } from "./plan-state.ts";
import { analyzeRun } from "./analyze.ts";
import type { DesignPlan } from "./plan.ts";
import { deriveFactChecks, loadFactControlSet, renderFactReport, validateFactCheck, type FactReport } from "./fact-checks.ts";

/**
 * A3 freeze. After a generated checker passes validation against the evaluator's control and wrong variants, the harness
 * replaces the matching placeholder commands with real ones, records who wrote the checks and freezes them: every file
 * under checks/ is hashed, the workflow protects the folder, and any later change breaks the freeze and the gate.
 * project.json is protected from the model, so only this harness function rewrites it.
 */

/** The fact-check driver is the shared source file with its import renamed to the workspace copy of the output contract. */
const FACT_CHECK_SOURCE = (): string => readFileSync(new URL("./fact-check.mjs", import.meta.url), "utf8").replace("./checker-contract.mjs", "./checker_contract.mjs");

/** Generic driver for a validated simulation gate. Runs the frozen bench against the design and applies the output contract. */
export const SIM_CHECK_SCRIPT = `// Generic simulation-check driver written by the autonomous harness. It holds no task logic.
// Usage: node checks/sim_check.mjs <gate>. Reads checks/<gate>.check.json, refuses a bench changed since the freeze,
// runs it with Icarus and applies the checker output contract (per-requirement CHECK lines, TB_DONE end marker, minimum counts).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { evaluateOutput, runBench, staticGuards } from "./checker_contract.mjs";

const gate = process.argv[2] ?? "";
if (!/^[a-z0-9_]+$/.test(gate) || !existsSync(\`checks/\${gate}.check.json\`)) { console.error(\`ERROR: no frozen checker contract for gate "\${gate}".\`); process.exit(1); }
const contract = JSON.parse(readFileSync(\`checks/\${gate}.check.json\`, "utf8"));
const source = readFileSync(contract.bench, "utf8");
if (createHash("sha256").update(source).digest("hex") !== contract.benchSha256) { console.error(\`ERROR: FROZEN CHECK MODIFIED: \${contract.bench} differs from the validated bench. Checks change only through a reviewed amendment.\`); process.exit(1); }
const missing = contract.sources.filter(f => !existsSync(f));
if (missing.length) { console.error(\`ERROR: design files missing: \${missing.join(", ")}\`); process.exit(1); }
const guard = staticGuards(source, contract);
if (guard.length) { for (const p of guard) console.error("ERROR: " + p); process.exit(1); }
const run = runBench({ bench: contract.bench, top: contract.top, sources: contract.sources, cwd: process.cwd(), timeoutSec: contract.timeoutSec });
if (!run.compiled) { console.error(run.output.split(/\\r?\\n/).filter(Boolean).slice(0, 12).join("\\n")); process.exit(1); }
const verdict = evaluateOutput(run.output, contract, run);
for (const line of verdict.failLines) console.log(line);
for (const p of verdict.problems) console.log("ERROR: " + p);
if (!verdict.ok) process.exit(1);
console.log(\`SIM_CHECK ok gate=\${gate} checks=\${verdict.checks} cycles=\${verdict.cycles}\`);
`;

export interface InstallInput {
	runDir: string;
	/** Folder with the evaluator's control and variants (variants.json). Never copied into the workspace. */
	evaluatorDir: string;
	/** Scripted control: gate -> bench file supplied from outside. Labelled scripted; the run can then never be autonomous. */
	checkerFiles?: Record<string, string>;
	tools?: { iverilog: string; vvp: string };
	/** Fixed time for tests. */
	now?: Date;
}
export interface InstallResult {
	status: "frozen" | "rejected" | "blocked";
	message?: string;
	reports: ValidationReport[];
	/** Validation of the fact checks (divider_rate, reset_synchronizer) that could be derived and had an evaluator control. */
	factReports: FactReport[];
	violations: StartViolation[];
	files: ScaffoldFile[];
	replaced: { gate: string; from: string; to: string }[];
	command: string;
}

interface Goal { checkers?: CheckerSpec[] }

export function checksHash(files: { path: string; sha256: string }[]): string {
	return sha256([...files].sort((a, b) => a.path < b.path ? -1 : 1).map(f => `${f.path}:${f.sha256}`).join("\n"));
}
function contractOf(c: CheckerSpec): CheckerContract {
	return { schema: 1, gate: c.gate, bench: c.bench, top: c.top, sources: c.sources, requirements: c.requirements, minChecks: c.minChecks, minCycles: c.minCycles, minPerRequirement: c.minPerRequirement, timeoutSec: c.timeoutSec };
}
/** Every file under checks/, subfolders included, so nothing can sit beside the frozen set unhashed. */
async function listChecks(workspace: string, folder = "checks"): Promise<string[]> {
	const dir = join(workspace, folder);
	if (!existsSync(dir)) return [];
	const found: string[] = [];
	for (const e of await readdir(dir, { withFileTypes: true })) {
		if (e.isDirectory()) found.push(...await listChecks(workspace, `${folder}/${e.name}`));
		else if (e.isFile()) found.push(`${folder}/${e.name}`);
	}
	return found.sort();
}

/**
 * Validate every generated checker and, only when all pass, freeze. Nothing in the workspace changes when any checker is rejected.
 * The checker comes from the workspace (the author step wrote it: provenance model) or from `checkerFiles` (scripted).
 */
export async function installChecks(input: InstallInput): Promise<InstallResult> {
	const runDir = resolve(input.runDir);
	const workspace = join(runDir, "workspace");
	const manifestPath = join(runDir, "manifest.json");
	const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as CleanStartManifest;
	const command = `npx tsx examples/autonomous/scripts/checks.ts --run ${input.runDir} --install --evaluator ${input.evaluatorDir}`;
	const out = (status: InstallResult["status"], message?: string, extra: Partial<InstallResult> = {}): InstallResult => ({ status, message, reports: [], factReports: [], violations: [], files: [], replaced: [], command, ...extra });
	if (!manifest.scaffold) return out("blocked", "The run is not bootstrapped; there is no plan to derive checks from.");
	if (manifest.scaffold.checks) return out("blocked", "The checks are already frozen. A change needs a separately reviewed amendment, not a second install.");
	const goal = JSON.parse(await readFile(join(workspace, "factory/goal.json"), "utf8")) as Goal;
	const checkers = goal.checkers ?? [];
	if (!checkers.length) return out("blocked", "The plan names no simulation gate, so there is nothing to generate or freeze.");

	// Where each bench comes from. A bench both written in the workspace and supplied from outside is ambiguous: refuse.
	const origin = new Map<string, { file: string; provenance: Provenance }>();
	for (const c of checkers) {
		const inside = join(workspace, c.bench);
		const outside = input.checkerFiles?.[c.gate];
		if (existsSync(inside) && outside) return out("blocked", `${c.bench} already exists in the workspace; omit the supplied checker file.`);
		if (existsSync(inside)) origin.set(c.gate, { file: inside, provenance: "model" });
		else if (outside) origin.set(c.gate, { file: resolve(outside), provenance: "scripted" });
		else return out("blocked", `${c.bench} was not written. The checker author step has not run or failed.`);
	}
	// Anything else in checks/ besides the harness drivers and declared benches is unreviewed output.
	const drivers = new Set([PLACEHOLDER_PATH, CONTRACT_PATH, "checks/compile.mjs", "checks/compile.json"]);
	const strays = (await listChecks(workspace)).filter(f => !drivers.has(f) && !checkers.some(c => c.bench === f));
	if (strays.length) return out("blocked", `Unexpected files in checks/: ${strays.join(", ")}.`);

	const set = await loadControlSet(input.evaluatorDir);
	const reports: ValidationReport[] = [];
	for (const c of checkers) reports.push(await validateChecker({ benchFile: origin.get(c.gate)!.file, contract: contractOf(c), set, tools: input.tools }));
	await writeFile(join(runDir, "checks-validation.json"), JSON.stringify({ schema: 1, reports }, null, "\t") + "\n");
	if (reports.some(r => !r.ok)) return out("rejected", reports.filter(r => !r.ok).map(renderValidation).join("\n"), { reports });

	// Fact checks: derived by the harness from approved facts and the plan, validated against the evaluator's top-level control.
	const plan = JSON.parse(await readFile(join(workspace, "design/plan.json"), "utf8")) as DesignPlan;
	const factSet = await loadFactControlSet(input.evaluatorDir);
	const facts = factSet ? deriveFactChecks(plan, await analyzeRun(runDir)) : { contracts: [], skipped: [] };
	const factReports: FactReport[] = [];
	for (const c of facts.contracts) factReports.push(await validateFactCheck(c, factSet!, input.tools));
	await writeFile(join(runDir, "checks-validation.json"), JSON.stringify({ schema: 1, reports, factReports, skipped: facts.skipped }, null, "\t") + "\n");
	if (factReports.some(r => !r.ok)) return out("rejected", factReports.filter(r => !r.ok).map(renderFactReport).join("\n"), { reports, factReports });

	// All validated. Write the frozen set.
	const files: ScaffoldFile[] = [];
	const frozen: ChecksRecord["files"] = [];
	const put = async (path: string, content: string | Buffer, provenance: Provenance, role: ScaffoldFile["role"]) => {
		const abs = join(workspace, path);
		await mkdir(dirname(abs), { recursive: true });
		await writeFile(abs, content);
		files.push({ path, sha256: sha256(content), provenance, role });
		frozen.push({ path, sha256: sha256(content), provenance });
	};
	for (const c of checkers) {
		const o = origin.get(c.gate)!;
		if (o.provenance === "scripted") { await mkdir(dirname(join(workspace, c.bench)), { recursive: true }); await copyFile(o.file, join(workspace, c.bench)); }
		const content = await readFile(join(workspace, c.bench));
		files.push({ path: c.bench, sha256: sha256(content), provenance: o.provenance, role: "check" });
		frozen.push({ path: c.bench, sha256: sha256(content), provenance: o.provenance });
		await put(`checks/${c.gate}.check.json`, JSON.stringify({ ...contractOf(c), benchSha256: sha256(content) }, null, "\t") + "\n", "harness", "script");
	}
	await put("checks/sim_check.mjs", SIM_CHECK_SCRIPT, "harness", "script");
	if (facts.contracts.length) {
		await put("checks/fact_check.mjs", FACT_CHECK_SOURCE(), "harness", "script");
		for (const c of facts.contracts) await put(`checks/${c.check}.check.json`, JSON.stringify(c, null, "\t") + "\n", "harness", "script");
	}
	// Pre-existing harness drivers are part of the frozen set too.
	for (const f of manifest.scaffold.files.filter(f => f.path.startsWith("checks/"))) frozen.push({ path: f.path, sha256: f.sha256, provenance: f.provenance });

	// Replace the placeholder commands. project.json is harness scaffolding, so only the harness edits it.
	const projectPath = join(workspace, "project.json");
	const project = JSON.parse(await readFile(projectPath, "utf8")) as { commands: Record<string, { run: string; label: string; seconds: number }> };
	const replaced: InstallResult["replaced"] = [];
	for (const c of checkers) {
		const entry = project.commands[c.gate];
		if (!entry) return out("blocked", `project.json has no command ${c.gate} to replace.`, { reports });
		const to = `node checks/sim_check.mjs ${c.gate}`;
		replaced.push({ gate: c.gate, from: entry.run, to });
		project.commands[c.gate] = { run: to, label: `${c.gate} (generated public checker, frozen)`, seconds: Math.max(entry.seconds, c.timeoutSec * 2) };
	}
	for (const c of facts.contracts) {
		const entry = project.commands[c.check];
		if (!entry) return out("blocked", `project.json has no command ${c.check} to replace.`, { reports });
		const to = `node checks/fact_check.mjs ${c.check}`;
		replaced.push({ gate: c.check, from: entry.run, to });
		project.commands[c.check] = { run: to, label: `${c.check} (deterministic fact check, frozen)`, seconds: Math.max(entry.seconds, 120) };
	}
	const projectText = JSON.stringify(project, null, "\t") + "\n";
	await writeFile(projectPath, projectText);
	// The workflow now protects the folder; a bare name would protect only a file called "checks".
	const workflowPath = join(workspace, "workflow.json");
	const workflow = JSON.parse(await readFile(workflowPath, "utf8")) as { protect?: string[] };
	workflow.protect = [...new Set([...(workflow.protect ?? []), "checks/"])];
	const workflowText = JSON.stringify(workflow, null, "\t") + "\n";
	await writeFile(workflowPath, workflowText);

	const scaffold = manifest.scaffold;
	const replace = (path: string, text: string) => { const f = scaffold.files.find(x => x.path === path); if (f) f.sha256 = sha256(text); };
	replace("project.json", projectText);
	replace("workflow.json", workflowText);
	const known = new Set(scaffold.files.map(f => f.path));
	scaffold.files.push(...files.filter(f => !known.has(f.path)));
	const gates = new Set([...checkers.map(c => c.gate), ...facts.contracts.map(c => c.check)]);
	scaffold.placeholders = scaffold.placeholders.filter(p => !gates.has(p.name));
	const provenance: Provenance = [...origin.values()].some(o => o.provenance === "scripted") ? "scripted" : "model";
	scaffold.checks = {
		schema: 1, version: 1, hash: checksHash(frozen), files: frozen.sort((a, b) => a.path < b.path ? -1 : 1),
		authoredBy: { provenance, model: provenance === "model" ? manifest.modelSettings.model : null },
		replaced, protect: ["checks/"],
		validation: [
			...reports.map(r => ({ gate: r.gate, benchSha256: r.benchSha256, variants: r.variants.length, detected: r.variants.filter(v => v.detected).length, report: "checks-validation.json" })),
			...factReports.map(r => ({ gate: r.check, benchSha256: sha256(JSON.stringify(facts.contracts.find(c => c.check === r.check))), variants: r.variants.filter(v => v.violates.includes(r.check)).length, detected: r.variants.filter(v => v.violates.includes(r.check) && v.detected).length, report: "checks-validation.json" })),
		],
	};
	await writeFile(manifestPath, JSON.stringify(manifest, null, "\t") + "\n");

	// Bind the validation to the contracts it ran against, so a changed port makes the checker stale.
	const state = await readPlanState(runDir);
	if (state) {
		for (const c of checkers) recordEvidence(state, { id: `checker:${c.gate}`, check: "checker_validation", modules: [c.dut], requirements: c.requirements, passed: true });
		const reqsOf = (check: string) => state.plan.traceability.filter(t => t.checks.some(a => "check" in a && a.check === check));
		for (const c of facts.contracts) recordEvidence(state, { id: `checker:${c.check}`, check: "checker_validation", modules: [...new Set(reqsOf(c.check).flatMap(t => t.modules))], requirements: reqsOf(c.check).map(t => t.requirement), passed: true });
		await writePlanState(runDir, state);
	}
	const checked = await validateScaffolded(workspace, manifest);
	return out(checked.valid ? "frozen" : "blocked", checked.valid ? undefined : "The workspace failed the clean-start rules after the freeze.", { reports, factReports, violations: checked.violations, files, replaced });
}

export interface FreezeStatus { frozen: boolean; problems: string[] }

/**
 * Is the freeze intact? Re-hashes every frozen file, rejects extra files in checks/, and confirms the gate commands and
 * the workflow protection still match what the harness recorded. Call before any repair step and before accepting a result.
 */
export async function verifyFreeze(workspace: string, manifest: Pick<CleanStartManifest, "scaffold">): Promise<FreezeStatus> {
	const rec = manifest.scaffold?.checks;
	if (!rec) return { frozen: false, problems: ["The checks have not been frozen."] };
	const problems: string[] = [];
	for (const f of rec.files) {
		const abs = join(workspace, f.path);
		if (!existsSync(abs)) { problems.push(`${f.path} is missing.`); continue; }
		if (sha256(await readFile(abs)) !== f.sha256) problems.push(`${f.path} changed since the freeze.`);
	}
	if (checksHash(rec.files) !== rec.hash) problems.push("The recorded checks hash does not match the frozen file list.");
	const frozen = new Set(rec.files.map(f => f.path));
	for (const f of await listChecks(workspace)) if (!frozen.has(f)) problems.push(`${f} is not part of the frozen set.`);
	try {
		const project = JSON.parse(await readFile(join(workspace, "project.json"), "utf8")) as { commands: Record<string, { run: string }> };
		for (const r of rec.replaced) if (project.commands[r.gate]?.run !== r.to) problems.push(`Command ${r.gate} no longer runs the frozen checker (${project.commands[r.gate]?.run ?? "missing"}).`);
	} catch { problems.push("project.json cannot be read."); }
	try {
		const workflow = JSON.parse(await readFile(join(workspace, "workflow.json"), "utf8")) as { protect?: string[] };
		for (const p of rec.protect) if (!workflow.protect?.includes(p)) problems.push(`workflow.json no longer protects ${p}.`);
	} catch { problems.push("workflow.json cannot be read."); }
	return { frozen: problems.length === 0, problems };
}
