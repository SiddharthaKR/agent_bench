import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { analyzeRun, writeRequirements } from "./analyze.ts";
import { checkAuthorship, recordAuthored } from "./authored.ts";
import { bootstrapRun } from "./bootstrap.ts";
import { installBuild } from "./build.ts";
import { installChecks, verifyFreeze } from "./checks.ts";
import { validateScaffolded, workspaceRevision, type CleanStartManifest, type TerminationReason } from "./clean-start.ts";
import { createRun } from "./create-run.ts";
import { runGates, type GateRecord, type RunGatesOptions } from "./gates.ts";
import { classifyRun, type Classification, type RunSummary } from "./labels.ts";
import { buildPackage, GATE_RESULTS_FILE, renderPackageListing, type GateResultsFile, type PackageProblem } from "./package.ts";
import { rebuildPackage, type RebuildResult } from "./rebuild.ts";
import { validatePlan, validatePlanShape, type DesignPlan } from "./plan.ts";
import { resolveInWorkspace } from "../tools/paths.ts";

/**
 * A6 end-to-end delivery from a written specification to a verified, packaged and independently rebuilt bitstream.
 *
 *   create_run -> requirements -> plan -> bootstrap -> author_checks -> install_checks -> install_build -> generate_rtl
 *   -> gates -> package -> rebuild -> classify
 *
 * Every stage that needs a model goes through an `AgentHooks` entry. With no hook the stage accepts a scripted input instead
 * (a plan file, a checker bench, a directory of RTL) and the run is labelled scripted_control, never autonomous. The model hooks
 * (src/autonomous/agent-hooks.ts) run the workflows the bootstrap wrote (workflow-author.json, workflow.json) through the same
 * runWorkflow the CLI and the eval runner use. The equivalent app action calls `deliver` with those hooks and the user's
 * selected server; it must not add stages or relax a gate. On any failure the first failing stage and the last safe checkpoint
 * (the last stage that completed, with the workspace revision then) are recorded in delivery-result.json.
 */
export const STAGES = ["create_run", "requirements", "plan", "bootstrap", "author_checks", "install_checks", "install_build", "generate_rtl", "gates", "package", "rebuild", "classify"] as const;
export type StageId = typeof STAGES[number];

export interface HookContext { runDir: string; workspace: string; manifest: CleanStartManifest; remainingSeconds: number; signal?: AbortSignal }
/** The model-driven stages. Each writes only into the workspace; the harness records what changed and who wrote it. */
export interface AgentHooks {
	/** Writes design/plan.json. */
	authorPlan?(ctx: HookContext): Promise<void>;
	/** Runs workflow-author.json: writes checks/<gate>_tb.sv for every checker in factory/goal.json. */
	authorChecker?(ctx: HookContext): Promise<void>;
	/** Runs workflow.json (the factory RTL workflow) and leaves the delivered sources in rtl/ and sim/. */
	generateRtl?(ctx: HookContext): Promise<void>;
}

export interface ScriptedInputs {
	/** Design plan file. Copied in and labelled scripted. */
	plan?: string;
	/** gate -> bench file. */
	checkers?: Record<string, string>;
	/** A directory (paths relative to the workspace) or a JSON file { files: [{ from, to }] } with `from` relative to the file. */
	rtlFrom?: string;
	xdc?: string;
}

export interface DeliveryOptions {
	benchmarkDir: string;
	/** Validation controls for the checkers. Read by the harness, never copied into the run. */
	evaluatorDir: string;
	runDir: string;
	scripted?: ScriptedInputs;
	hooks?: AgentHooks;
	/** Appends VIVADO_START / VIVADO_END around every Vivado run. */
	vivadoLog?: string;
	tools?: Record<string, string>;
	model?: CleanStartManifest["modelSettings"];
	log?: (line: string) => void;
	/** Test seams, passed to runGates for the original build and the rebuild. */
	gateBefore?: RunGatesOptions["before"];
	rebuildBefore?: RunGatesOptions["before"];
}

export interface StageRecord { id: StageId; status: "ok" | "failed" | "skipped"; startedAt: string; seconds: number; detail: string; scripted: boolean; revision?: string }
export interface DeliveryResult {
	schema: 1;
	kind: "delivery";
	runDir: string;
	command: string;
	stages: StageRecord[];
	firstFailingStage: StageId | null;
	lastSafeCheckpoint: { stage: StageId; revision: string | null; at: string } | null;
	termination: TerminationReason;
	label: Classification | null;
	inputs: { scripted: string[] };
	gates: { gate: string; passed: boolean; seconds: number }[];
	package?: { dir: string; packageHash: string; files: number; problems: PackageProblem[] };
	rebuild?: Pick<RebuildResult, "rebuildVerified" | "timing" | "utilization" | "bitstream" | "comparisons" | "elapsedSec">;
	elapsedSec: number;
	withinBudget: boolean | null;
}

const failure = (detail: string, termination: TerminationReason = "failed_gate") => ({ ok: false as const, detail, termination });
const success = (detail: string) => ({ ok: true as const, detail });
type StageOutcome = ReturnType<typeof failure> | ReturnType<typeof success>;

/** Copy scripted RTL into the workspace. Only rtl/ and sim/ may be written. */
export async function installScriptedRtl(workspace: string, from: string): Promise<string[]> {
	const pairs: { from: string; to: string }[] = [];
	if (from.endsWith(".json")) {
		const map = JSON.parse(await readFile(from, "utf8")) as { files: { from: string; to: string }[] };
		for (const f of map.files) pairs.push({ from: resolve(dirname(from), f.from), to: f.to });
	} else {
		const { takeInventory } = await import("./clean-start.ts");
		for (const f of (await takeInventory(from)).files) pairs.push({ from: join(from, f.path), to: f.path });
	}
	const written: string[] = [];
	for (const p of pairs) {
		if (!/^(rtl|sim)\//.test(p.to)) throw new Error(`Scripted RTL may only write rtl/ or sim/, not ${p.to}.`);
		const dest = resolveInWorkspace(workspace, p.to);
		if (!dest.ok) throw new Error(dest.text);
		await mkdir(dirname(dest.abs), { recursive: true });
		await copyFile(p.from, dest.abs);
		written.push(p.to);
	}
	return written;
}

export async function deliver(options: DeliveryOptions): Promise<DeliveryResult> {
	const runDir = resolve(options.runDir);
	const ws = join(runDir, "workspace");
	const started = Date.now();
	const log = options.log ?? (() => {});
	const scripted = options.scripted ?? {};
	const scriptedInputs = [scripted.plan && "plan", Object.keys(scripted.checkers ?? {}).length && "checker", scripted.rtlFrom && "rtl", scripted.xdc && "xdc"].filter(Boolean) as string[];
	const stages: StageRecord[] = [];
	let termination: TerminationReason = "completed";
	let first: StageId | null = null;
	let checkpoint: DeliveryResult["lastSafeCheckpoint"] = null;
	let records: GateRecord[] = [];
	let pkg: DeliveryResult["package"];
	let rebuild: RebuildResult | undefined;
	let manifest: CleanStartManifest | undefined;
	let packagedOk = false;
	let startValid = false;
	let label: Classification | null = null;
	const command = `npx tsx examples/autonomous/scripts/run.ts --benchmark ${options.benchmarkDir} --out ${options.runDir}${scriptedInputs.length ? " (scripted: " + scriptedInputs.join(", ") + ")" : ""}`;

	const writeProgress = async (extra: Partial<DeliveryResult> = {}) => {
		if (!existsSync(runDir)) return;
		const result: DeliveryResult = {
			schema: 1, kind: "delivery", runDir, command, stages, firstFailingStage: first, lastSafeCheckpoint: checkpoint, termination, label, inputs: { scripted: scriptedInputs },
			gates: records.map(r => ({ gate: r.gate, passed: r.passed, seconds: r.seconds })), package: pkg,
			rebuild: rebuild && { rebuildVerified: rebuild.rebuildVerified, timing: rebuild.timing, utilization: rebuild.utilization, bitstream: rebuild.bitstream, comparisons: rebuild.comparisons, elapsedSec: rebuild.elapsedSec },
			elapsedSec: Math.round((Date.now() - started) / 1000), withinBudget: manifest ? (Date.now() - started) / 1000 <= manifest.budgets.wallSeconds : null, ...extra,
		};
		await writeFile(join(runDir, "delivery-result.json"), JSON.stringify(result, null, "\t") + "\n");
		return result;
	};
	const ctx = (): HookContext => ({ runDir, workspace: ws, manifest: manifest!, remainingSeconds: Math.max(1, (manifest?.budgets.wallSeconds ?? 3600) - (Date.now() - started) / 1000) });
	const readManifest = async () => { manifest = JSON.parse(await readFile(join(runDir, "manifest.json"), "utf8")) as CleanStartManifest; return manifest; };

	/** Run one stage. Returns false when the run must stop. */
	const stage = async (id: StageId, isScripted: boolean, body: () => Promise<StageOutcome>): Promise<boolean> => {
		const at = new Date();
		const t = Date.now();
		let outcome: StageOutcome;
		try { outcome = await body(); } catch (e) { outcome = failure(`${(e as Error).message}`, "model_error"); }
		const revision = existsSync(ws) ? await workspaceRevision(ws).catch(() => undefined) : undefined;
		stages.push({ id, status: outcome.ok ? "ok" : "failed", startedAt: at.toISOString(), seconds: Math.round((Date.now() - t) / 100) / 10, detail: outcome.detail, scripted: isScripted, revision });
		log(`${outcome.ok ? "ok    " : "FAILED"} ${id}${isScripted ? " (scripted)" : ""}: ${outcome.detail.split("\n")[0]}`);
		if (outcome.ok) checkpoint = { stage: id, revision: revision ?? null, at: at.toISOString() };
		else { first = id; termination = outcome.termination; }
		await writeProgress();
		return outcome.ok;
	};

	const flow = async (): Promise<void> => {
		let created: Awaited<ReturnType<typeof createRun>> | undefined;
		if (!await stage("create_run", false, async () => {
			try { created = await createRun({ benchmarkDir: options.benchmarkDir, outDir: runDir, tools: options.tools, model: options.model }); } catch (e) { return failure((e as Error).message, "invalid_start"); }
			startValid = created.valid;
			return created.valid ? success(`clean start accepted, input hash ${created.manifest.inputHash.slice(0, 12)}`) : failure(`invalid start: ${created.violations.map(v => `${v.kind} ${v.path}`).join("; ") || created.manifest.blockingGaps.join(", ")}`, created.manifest.blockingGaps.length ? "missing_fact" : "invalid_start");
		})) return;
		await readManifest();

		if (!await stage("requirements", false, async () => {
			const a = await analyzeRun(runDir);
			await writeRequirements(runDir, a);
			if (a.status !== "ready") return failure(`requirements ${a.status}: ${a.message ?? a.findings.filter(f => f.severity === "blocking").map(f => f.message).join("; ")}`, "missing_fact");
			return success(`${a.parsed!.requirements.length} requirements, hash ${a.parsed!.requirementsHash.slice(0, 12)}`);
		})) return;

		const planPath = join(ws, "design/plan.json");
		if (!await stage("plan", !!scripted.plan, async () => {
			if (!scripted.plan && !existsSync(planPath)) {
				if (!options.hooks?.authorPlan) return failure("There is no design/plan.json. Supply --plan (scripted) or run with a model hook that writes it.", "model_error");
				await options.hooks.authorPlan(ctx());
			}
			const file = scripted.plan ? resolve(scripted.plan) : planPath;
			const plan = JSON.parse(await readFile(file, "utf8")) as DesignPlan;
			const analysis = await analyzeRun(runDir);
			const shape = validatePlanShape(plan);
			const verdict = shape.length || !analysis.parsed ? { ok: false, errors: shape, warnings: [] } : validatePlan(plan, { parsed: analysis.parsed, status: analysis.status });
			return verdict.ok ? success(`plan valid: ${plan.modules.length} modules, top ${plan.top}`) : failure(`plan rejected: ${verdict.errors.map(e => `${e.code} [${e.path}]`).join("; ")}`);
		})) return;

		if (!await stage("bootstrap", !!scripted.plan, async () => {
			const r = await bootstrapRun({ runDir, planFile: scripted.plan });
			return r.status === "bootstrapped" ? success(`${r.files.length} scaffold files, placeholders ${r.placeholders.map(p => p.name).join(", ")}`) : failure(`bootstrap blocked: ${r.message}${r.issues.map(i => ` ${i.code}`).join("")}`);
		})) return;
		await readManifest();

		const scriptedChecks = Object.keys(scripted.checkers ?? {}).length > 0;
		if (!await stage("author_checks", scriptedChecks, async () => {
			if (scriptedChecks) return success(`scripted benches supplied for ${Object.keys(scripted.checkers!).join(", ")}`);
			if (!options.hooks?.authorChecker) return failure("No checker author: supply --checker gate=file (scripted) or run with a model hook for workflow-author.json.", "model_error");
			await options.hooks.authorChecker(ctx());
			return success("checker author workflow finished");
		})) return;

		if (!await stage("install_checks", scriptedChecks, async () => {
			const r = await installChecks({ runDir, evaluatorDir: options.evaluatorDir, checkerFiles: scripted.checkers });
			return r.status === "frozen" ? success(`checks frozen: ${r.replaced.map(x => x.gate).join(", ")}`) : failure(`checks ${r.status}: ${r.message ?? r.reports.filter(x => !x.ok).map(x => x.problems.join("; ")).join(" | ")}`);
		})) return;
		await readManifest();

		if (!await stage("install_build", !!scripted.xdc, async () => {
			const r = await installBuild({ runDir, xdcFile: scripted.xdc });
			return r.status === "installed" ? success(`build gates installed: ${r.replaced.map(x => x.gate).join(", ")}`) : failure(`build ${r.status}: ${r.message ?? ""} ${r.problems.join("; ")}`);
		})) return;
		await readManifest();

		if (!await stage("generate_rtl", !!scripted.rtlFrom, async () => {
			if (scripted.rtlFrom) {
				const written = await installScriptedRtl(ws, resolve(scripted.rtlFrom));
				await recordAuthored(runDir, "scripted", "generate_rtl");
				return success(`scripted RTL installed: ${written.join(", ")}`);
			}
			if (!options.hooks?.generateRtl) return failure("No RTL author: supply --rtl-from (scripted) or run with a model hook for workflow.json.", "model_error");
			await options.hooks.generateRtl(ctx());
			const added = await recordAuthored(runDir, "model", "generate_rtl");
			return added.length ? success(`model wrote ${added.map(a => a.path).join(", ")}`) : failure("The RTL workflow finished without writing any source file.", "model_error");
		})) return;

		if (!await stage("gates", false, async () => {
			const tools = manifest!.allowedDependencies.tools;
			if (tools.iverilog === "unavailable" || tools.vivado === "unavailable") return failure(`required tool unavailable: ${Object.entries(tools).filter(([, v]) => v === "unavailable").map(([k]) => k).join(", ")}`, "tool_unavailable");
			records = await runGates(ws, { vivadoLog: options.vivadoLog, before: options.gateBefore, onGate: r => log(`      gate ${r.gate}: ${r.passed ? "pass" : "FAIL"} (${r.seconds} s)`) });
			await writeFile(join(runDir, GATE_RESULTS_FILE), JSON.stringify({ schema: 1, revision: await workspaceRevision(ws), gates: records } satisfies GateResultsFile, null, "\t") + "\n");
			const bad = records.find(r => !r.passed);
			if (bad) return failure(`gate ${bad.gate} failed: ${bad.output.split(/\r?\n/).filter(l => /ERROR|FAIL|problem/i.test(l)).slice(0, 3).join(" | ") || bad.output.slice(0, 300)}`);
			const project = JSON.parse(await readFile(join(ws, "project.json"), "utf8")) as { commands: Record<string, unknown> };
			if (records.length !== Object.keys(project.commands).length) return failure("not every project gate ran");
			const freeze = await verifyFreeze(ws, manifest!);
			return freeze.frozen ? success(`${records.length} gates passed, freeze intact`) : failure(`the freeze broke during the run: ${freeze.problems.join("; ")}`);
		})) return;

		const packageDir = join(runDir, "package");
		if (!await stage("package", false, async () => {
			const r = await buildPackage({ runDir, outDir: packageDir, evaluatorDir: options.evaluatorDir });
			if (r.status === "rejected") { pkg = { dir: packageDir, packageHash: "", files: 0, problems: r.problems }; return failure(`package rejected: ${r.problems.map(p => `${p.code}${p.gate ? ":" + p.gate : ""}${p.path ? " " + p.path : ""}`).join("; ")}`); }
			pkg = { dir: packageDir, packageHash: r.manifest.packageHash, files: r.manifest.files.length, problems: [] };
			packagedOk = true;
			log(renderPackageListing(r.manifest));
			return success(`${r.manifest.files.length} files, package hash ${r.manifest.packageHash.slice(0, 12)}`);
		})) return;

		if (!await stage("rebuild", false, async () => {
			rebuild = await rebuildPackage({ packageDir, outDir: join(runDir, "rebuild"), vivadoLog: options.vivadoLog, before: options.rebuildBefore });
			const bad = rebuild.comparisons.filter(c => !c.ok).map(c => c.detail);
			return rebuild.rebuildVerified ? success(`clean rebuild passed ${rebuild.gates.length} gates, bitstream ${rebuild.bitstream.identical ? "identical" : "differs (recorded)"}`) : failure(`clean rebuild not verified: ${[...rebuild.packageProblems.map(p => p.detail), ...bad].join(" | ")}`);
		})) return;
	};

	try { await flow(); }
	catch (e) { first ??= stages.at(-1)?.id ?? "create_run"; termination = "stopped"; stages.push({ id: first, status: "failed", startedAt: new Date().toISOString(), seconds: 0, detail: `unexpected: ${(e as Error).message}`, scripted: false }); }

	// Classification uses what is on disk, never what a stage claimed.
	const classifyAt = new Date();
	const classify = async (): Promise<string> => {
		if (!existsSync(join(runDir, "manifest.json"))) { label = classifyRun({ mode: "clean_start", startValid: false, termination: "invalid_start", interventions: 0, authorship: { model: 0, script: 0, human: 0 }, requiredGates: [], gates: [], rebuildVerified: false, artifactsFresh: false }); return `label ${label.label}`; }
		const m = await readManifest();
		const scaffold = await validateScaffolded(ws, m);
		const authored = await checkAuthorship(runDir);
		const revision = await workspaceRevision(ws);
		const bit = records.find(r => r.gate === "bitstream");
		const summary: RunSummary = {
			mode: "clean_start", startValid, termination: first ? termination : "completed", interventions: 0,
			authorship: { model: scaffold.authorship.model + authored.model, script: scaffold.authorship.script + authored.script, human: authored.human },
			requiredGates: m.requiredGates, gates: records.map(r => ({ id: r.gate, passed: r.passed, revision: r.revision })), finalRevision: revision,
			rebuildVerified: !!rebuild?.rebuildVerified && packagedOk, artifactsFresh: !!bit?.passed && bit.evidence.some(e => e.path.endsWith(".bit") && e.sha256 !== "missing"),
		};
		label = classifyRun(summary);
		return `label ${label.label} (${label.reasons.join(", ")}); in autonomous denominator: ${label.inAutonomousDenominator}`;
	};
	const detail = await classify().catch(e => `classification failed: ${(e as Error).message}`);
	stages.push({ id: "classify", status: label ? "ok" : "failed", startedAt: classifyAt.toISOString(), seconds: 0, detail, scripted: false });
	log(detail);
	const result = (await writeProgress())!;
	return result ?? { schema: 1, kind: "delivery", runDir, command, stages, firstFailingStage: first, lastSafeCheckpoint: checkpoint, termination, label, inputs: { scripted: scriptedInputs }, gates: [], elapsedSec: 0, withinBudget: null };
}
