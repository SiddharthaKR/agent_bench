import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { analyzeRun } from "./analyze.ts";
import type { Analysis } from "./board-facts.ts";
import { sha256, validateScaffolded, type CleanStartManifest, type Provenance, type ScaffoldFile, type ScaffoldRole, type StartViolation } from "./clean-start.ts";
import { dependencyOrder, planHash, validatePlan, validatePlanShape, type DesignPlan, type PlanIssue } from "./plan.ts";
import { createPlanState, writePlanState } from "./plan-state.ts";
import type { Acceptance } from "./requirements.ts";
import type { AgentStep, CommandStep, Workflow, WorkflowStep } from "../shared/api.ts";

/**
 * Generic project bootstrap. It turns a validated plan and an approved target into project and workflow scaffolding
 * on the existing infrastructure: project.json commands, a factory goal with one owner per file, and a workflow of
 * agent steps (new-module generation) and command steps (compile and gates). It writes no RTL, no testbench and no
 * constraints. Gates the later phases own are placeholders that fail until those phases replace them.
 */

export const PLACEHOLDER_SCRIPT = `// Generic placeholder written by the autonomous bootstrap. It holds no task logic.
// A gate that points here has no real check yet; the phase that creates the check replaces the project command.
const name = process.argv[2] ?? "check";
console.error("PENDING: " + name + " has not been generated yet. The phase that creates it has not run, so this gate cannot pass.");
process.exit(1);
`;
const PLACEHOLDER_PATH = "scaffold/pending.mjs";
const DEFAULT_BUDGET = { wallSeconds: 3600, maxAttempts: 8 };

export class BootstrapBlocked extends Error {
	constructor(message: string, readonly issues: PlanIssue[] = []) { super(message); }
}

export interface ScaffoldInput {
	plan: DesignPlan;
	analysis: Analysis;
	/** Required gates, in execution order (the benchmark's requiredGates). */
	gates: string[];
	budgets?: { wallSeconds: number; maxAttempts: number };
}
export interface ScaffoldOutput {
	files: { path: string; content: string; role: ScaffoldRole }[];
	placeholders: { name: string; phase: string }[];
	workflow: Workflow;
}

const phaseOf = (name: string) => /^(synth|impl|timing|bitstream)/.test(name) ? "A5" : "A3";
const accName = (a: Acceptance) => "gate" in a ? a.gate : a.check;
const json = (v: unknown) => JSON.stringify(v, null, "\t") + "\n";

function genTask(plan: DesignPlan, name: string): string {
	const m = plan.modules.find(x => x.name === name)!;
	const ports = m.ports.map(p => `${p.direction} [${p.width}] ${p.name}${p.kind && p.kind !== "data" ? ` (${p.kind}${p.reset ? `, active ${p.reset.polarity} ${p.reset.style}` : ""})` : ""}${p.domain ? ` in ${p.domain}` : ""}`).join("; ");
	const obligations = m.contract.obligations.map(o => `${o.id} (${o.requirements.join(", ")}): ${o.text}`).join(" ");
	const kids = plan.instances.filter(i => i.parent === name).map(i => `${i.name}: ${i.module}`).join(", ");
	return [
		`Write module ${m.name} in ${m.file} and finish. Read design/plan.json for the interface and spec/SPEC.md for the behaviour.`,
		`Ports: ${ports || "none"}.`,
		obligations ? `Obligations: ${obligations}` : "",
		kids ? `It instantiates and connects: ${kids}. Use the connections in design/plan.json.` : "",
		"Write the complete file with write_file. Edit no other file. {task}",
	].filter(Boolean).join(" ");
}

/** Pure: build every scaffold file from a validated plan. Throws BootstrapBlocked when the inputs are not ready. */
export function buildScaffold(input: ScaffoldInput): ScaffoldOutput {
	const { plan, analysis } = input;
	if (analysis.status !== "ready" || !analysis.parsed) throw new BootstrapBlocked(`Requirements are ${analysis.status}; a project is not generated until they are ready.`);
	const shape = validatePlanShape(plan);
	if (shape.length) throw new BootstrapBlocked(`The plan has ${shape.length} structural problems.`, shape);
	const checked = validatePlan(plan, { parsed: analysis.parsed, status: analysis.status });
	if (!checked.ok) throw new BootstrapBlocked(`The plan was rejected with ${checked.errors.length} errors; no project is generated from an invalid plan.`, checked.errors);
	const budgets = input.budgets ?? DEFAULT_BUDGET;
	const top = plan.top;

	// One step per generated file, leaves first. Simulation stand-ins for vendor primitives come first of all.
	const gen: AgentStep[] = [];
	const outputs = (file: string, module: string, ports: string[]) => [{ name: module, kind: "hdl_source" as const, path: file, required: true, expectedModule: module, expectedPorts: ports }];
	for (const v of plan.vendor) if (v.simModel) gen.push({
		id: `gen_sim_${v.name.toLowerCase()}`, name: `Write simulation model for ${v.name}`, type: "agent", agent: "factory-rtl",
		task: `Write a behavioural simulation model of ${v.library} ${v.kind} ${v.name} in ${v.simModel.file}: module ${v.name} with the ports listed under vendor ${v.name} in design/plan.json. It is simulation only and never reaches synthesis. Write the complete file with write_file and edit no other file. {task}`,
		tools: ["read_file", "write_file"], takeover: "default", maxSeconds: 120, outputs: outputs(v.simModel.file, v.name, v.ports.map(p => p.name)),
	});
	for (const name of dependencyOrder(plan)) {
		const m = plan.modules.find(x => x.name === name)!;
		gen.push({
			id: `gen_${m.name}`, name: `Write ${m.name} (${m.owner})`, type: "agent", agent: "factory-rtl", task: genTask(plan, m.name),
			tools: ["read_file", "write_file"], takeover: "default", maxSeconds: 180, outputs: outputs(m.file, m.name, m.ports.map(p => p.name)),
		});
	}
	const first = gen[0]!.id;

	// Gate steps: compile (real), then each acceptance named by a mandatory requirement. Gates keep the benchmark's order.
	const wanted = new Set<string>();
	for (const r of analysis.parsed.requirements) if (r.mandatory) wanted.add(accName(r.acceptance));
	const gateOrder = [...input.gates.filter(g => wanted.has(g)), ...[...wanted].filter(n => !input.gates.includes(n))];
	const named = gateOrder.filter(n => !input.gates.includes(n));
	const ordered = [...input.gates.filter(g => wanted.has(g) && !/^(synth|impl|timing|bitstream)/.test(g)), ...named, ...input.gates.filter(g => wanted.has(g) && /^(synth|impl|timing|bitstream)/.test(g))];
	const placeholders = ordered.map(name => ({ name, phase: phaseOf(name) }));

	const commands: Record<string, { run: string; label: string; seconds: number }> = {
		compile: { run: `iverilog -g2012 -t null -s ${top} ${plan.sources.simulation.join(" ")}`, label: "Compile all planned sources", seconds: 120 },
	};
	for (const p of placeholders) commands[p.name] = { run: `node ${PLACEHOLDER_PATH} ${p.name}`, label: `${p.name} (placeholder until ${p.phase})`, seconds: 60 };
	const partFact = { id: "part", source: "spec/board-facts.json", pattern: '"id":\\s*"part",\\s*"value":\\s*"([^"]+)"' };
	const project = { commands, agentTools: ["compile"], factory: { wallSeconds: budgets.wallSeconds, maxAttempts: budgets.maxAttempts }, facts: [partFact] };

	const back = { goTo: first, maxRounds: 4, routeByOutput: true };
	const command = (id: string, name: string): CommandStep => ({ id, type: "command", name, projectCommand: id, timeoutSec: 120, onFail: { ...back } });
	const steps: WorkflowStep[] = [...gen, command("compile", "Compile all planned sources"), ...ordered.map(n => command(n, `Check ${n}`))];
	const workflow: Workflow = {
		id: `autonomous-${plan.spec}`, name: `Autonomous design: ${plan.spec}`,
		task: "Implement the design in design/plan.json from the specification in spec/SPEC.md.", vars: {},
		factory: { version: 1, goal: "factory/goal.json", mode: "checkpointed" },
		protect: ["spec", "design", "factory", "project.json", "workflow.json", "scaffold", "checks"],
		steps,
	};

	const ownership = Object.fromEntries([
		...plan.modules.filter(m => gen.some(s => s.id === `gen_${m.name}`)).map(m => [m.file, { owner: m.owner, module: m.name }] as const),
		...plan.vendor.flatMap(v => v.simModel ? [[v.simModel.file, { owner: v.simModel.owner, module: v.name, simulationOnly: true }] as const] : []),
	]);
	const goal = {
		goalChecks: ordered,
		requirements: analysis.parsed.requirements.filter(r => r.mandatory).map(r => ({ id: r.id, text: r.statement, checks: [accName(r.acceptance)] })),
		ownership,
		plan: { hash: planHash(plan), requirementsHash: plan.requirementsHash },
	};

	return {
		files: [
			{ path: "project.json", content: json(project), role: "project" },
			{ path: "workflow.json", content: json(workflow), role: "workflow" },
			{ path: "factory/goal.json", content: json(goal), role: "goal" },
			{ path: PLACEHOLDER_PATH, content: PLACEHOLDER_SCRIPT, role: "script" },
		],
		placeholders, workflow,
	};
}

export interface BootstrapResult {
	status: "bootstrapped" | "blocked";
	message?: string;
	issues: PlanIssue[];
	files: ScaffoldFile[];
	placeholders: { name: string; phase: string }[];
	violations: StartViolation[];
	command: string;
}

/**
 * Bootstrap a created run. The plan is read from workspace/design/plan.json (provenance model: the worker wrote it).
 * A plan passed with \`planFile\` from elsewhere is copied in and labelled scripted, so the run cannot count as autonomous.
 */
export async function bootstrapRun(options: { runDir: string; planFile?: string }): Promise<BootstrapResult> {
	const runDir = resolve(options.runDir);
	const workspace = join(runDir, "workspace");
	const manifestPath = join(runDir, "manifest.json");
	const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as CleanStartManifest;
	const command = `npx tsx examples/autonomous/scripts/plan.ts --run ${options.runDir} --bootstrap${options.planFile ? ` --plan ${options.planFile}` : ""}`;
	const blocked = (message: string, issues: PlanIssue[] = []): BootstrapResult => ({ status: "blocked", message, issues, files: [], placeholders: [], violations: [], command });
	if (manifest.scaffold) return blocked("This run is already bootstrapped.");
	const planPath = join(workspace, "design", "plan.json");
	let provenance: Provenance = "model";
	if (options.planFile && resolve(options.planFile) !== resolve(planPath)) {
		if (existsSync(planPath)) return blocked("design/plan.json already exists in the workspace. Remove it or omit --plan.");
		provenance = "scripted";
	} else if (!existsSync(planPath)) return blocked("There is no design/plan.json in the workspace and no --plan file.");
	const source = provenance === "scripted" ? resolve(options.planFile!) : planPath;
	let plan: DesignPlan;
	try { plan = JSON.parse(await readFile(source, "utf8")) as DesignPlan; } catch (e) { return blocked(`The plan is not valid JSON: ${(e as Error).message}`); }
	const analysis = await analyzeRun(runDir);
	let built: ScaffoldOutput;
	try { built = buildScaffold({ plan, analysis, gates: manifest.requiredGates, budgets: { wallSeconds: manifest.budgets.wallSeconds, maxAttempts: manifest.budgets.maxAttempts } }); }
	catch (e) { if (e instanceof BootstrapBlocked) return blocked(e.message, e.issues); throw e; }
	for (const f of built.files) if (existsSync(join(workspace, f.path))) return blocked(`${f.path} already exists in the workspace.`);
	if (provenance === "scripted") { await mkdir(dirname(planPath), { recursive: true }); await copyFile(source, planPath); }
	const files: ScaffoldFile[] = [{ path: relative(workspace, planPath).split("\\").join("/"), sha256: sha256(await readFile(planPath)), provenance, role: "plan" }];
	for (const f of built.files) {
		await mkdir(dirname(join(workspace, f.path)), { recursive: true });
		await writeFile(join(workspace, f.path), f.content);
		files.push({ path: f.path, sha256: sha256(f.content), provenance: "harness", role: f.role });
	}
	manifest.scaffold = { schema: 1, generator: "autonomous-bootstrap", planHash: planHash(plan), requirementsHash: plan.requirementsHash, files, placeholders: built.placeholders };
	await writeFile(manifestPath, JSON.stringify(manifest, null, "\t") + "\n");
	await writePlanState(runDir, createPlanState(plan));
	const checked = await validateScaffolded(workspace, manifest);
	return { status: checked.valid ? "bootstrapped" : "blocked", message: checked.valid ? undefined : "The scaffolded workspace failed the clean-start rules.", issues: [], files, placeholders: built.placeholders, violations: checked.violations, command };
}
