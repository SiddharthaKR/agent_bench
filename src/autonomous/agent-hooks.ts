import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { takeInventory } from "./clean-start.ts";
import { analyzeRun, writeRequirements } from "./analyze.ts";
import { SECTION_KEYS, SECTION_ORDER, assemble, checkSection, mergeAddedModules, stampTraceability, type Section, type SectionName } from "./plan-sections.ts";
import { requirementsContext, validatePlan, validatePlanShape, type DesignPlan, type PlanContextInput, type PlanIssue } from "./plan.ts";
import { resolveInWorkspace } from "../tools/paths.ts";
import type { AgentHooks, HookContext } from "./deliver.ts";
import type { Workflow, WorkflowRunState } from "../shared/api.ts";

/**
 * Model-driven hooks for the A6 delivery command. They use runWorkflow, the same entry
 * point the CLI (`workflow run`) and examples/eval/scripts/project_tasks.ts use, against one configured server.
 *   authorChecker -> workflow-author.json (agent factory-testbench writes checks/<gate>_tb.sv, protected paths enforced by the workflow)
 *   generateRtl   -> workflow.json (factory-rtl workers, checkpointed factory; promoted candidate files are copied back into the run)
 *   authorPlan    -> read approved inputs and write an architecture plan in an isolated workspace.
 */
export interface ModelHookOptions {
	/** Repository root that holds config.json and agents/. */
	root: string;
	/** A server name from config.json (or config.local.json). */
	server: string;
	model?: string;
	configLocalPath?: string;
	signal?: AbortSignal;
	/** "single" (default) writes the whole plan in one call; "staged" writes contracts, connections, then mappings. */
	planAuthoring?: "staged" | "single";
}

async function runStage(options: ModelHookOptions, ctx: HookContext, source: string | Workflow, label: string): Promise<WorkflowRunState> {
	const { runWorkflow } = await import("../index.ts");
	const workflow = typeof source === "string" ? JSON.parse(await readFile(join(ctx.workspace, source), "utf8")) as Workflow : source;
	const state = await runWorkflow({
		root: options.root, configLocalPath: options.configLocalPath, runsDir: join(ctx.runDir, "agent-runs", label),
		workflow, folder: ctx.workspace, task: workflow.task, server: options.server, model: options.model,
		maxSeconds: ctx.remainingSeconds, signal: options.signal,
	});
	await writeFile(join(ctx.runDir, `workflow-state-${label}.json`), JSON.stringify(state, null, "\t") + "\n");
	if (state.status !== "done") throw new Error(`Workflow ${workflow.id} ended ${state.status}.`);
	return state;
}

const READ = "Read spec/SPEC.md, spec/board-facts.json, and requirements.json.";
const USE_ONLY = "Use only the approved board facts and requirements. This phase produces architecture and contracts before any RTL, constraints, or testbench.";
const MODULE_LINE = "Each module has name, file, owner, role (top, core, or sim-model), ports and contract.obligations. An obligation has id, text and requirements (requirement IDs).";
const CONTRACT_LINE = 'For every module, write the nested object "contract": {"obligations": [{"id": "<local ID>", "text": "<behavior>", "requirements": ["<requirement ID>"]}]}. Put it on the module object alongside ports.';
const PORT_LINE = "Port fields: name, direction (input or output), width as an integer, kind (data, clock or reset), domain, reset for reset ports (polarity high/low and style sync/async).";
const PINS_LINE = 'Every top port copies its requirements.json entry for that name: "pins": ["<pin fact ID>", ...] (LSB first) and "ioStandard": "<I/O standard reference from requirements.json>". Copy the reference text, never an electrical standard name, and do not rename these fields.';
const VENDOR_LINE = "Vendor entries have name, kind (primitive or ip), library, ports and optional simModel (file and owner).";
const INSTANCE_LINE = "Instance entries have parent, name, module and optional params.";
const CONNECTION_LINE = "Connections have parent, from and to. An endpoint is a port with an optional instance name, or a documented tie ID in the from endpoint.";
const TOP_LINE = "The top module is not an instance: do not list it in instances. Every instance and connection gives parent as the name of the module that contains it (for the top module's own contents, the top module's name).";
const ENDPOINT_LINE = 'Endpoint forms: {"instance": "<instance name>", "port": "<port>"} for a port of an instance; {"port": "<port>"} (no instance) refers to a port of the parent module itself, such as a top-level port; {"tie": "<tie ID>"} for a documented tie, in the from endpoint only.';
const DIRECTION_LINE = "In a connection, from is the driver (an input port of the parent module, or an output port of an instance) and to is the sink (an input port of an instance, or an output port of the parent module).";
const DOMAIN_LINE = "Domains have name, source (a clocks[].name in requirements.json, or async) and optional reset convention. Crossings have name, from and to domain names, kind and the module implementing the crossing.";
const CROSSING_LINE = "Crossing kinds: reset_synchronizer, two_flop_synchronizer, pulse_synchronizer, handshake, async_fifo, gray_counter.";
const SOURCES_LINE = "Sources has synthesis and simulation arrays of paths. Keep behavioral vendor models out of synthesis.";
const TRACE_LINE = "Each traceability row has requirement, modules and checks matching that requirement's acceptance entries. A check entry is an object with either a gate or check string property.";

export const PLAN_TASK = [
	READ + " Write a single JSON architecture plan to plan.json.",
	USE_ONLY,
	"Plan fields: top (module name), modules, vendor, instances, connections, domains, crossings, sources, traceability. Include each array even when empty. Sources is an object, and connection endpoints are objects. Omit unused optional fields.",
	MODULE_LINE, CONTRACT_LINE, PORT_LINE, PINS_LINE,
	VENDOR_LINE + " " + INSTANCE_LINE,
	CONNECTION_LINE, DOMAIN_LINE, CROSSING_LINE,
	SOURCES_LINE + " " + TRACE_LINE,
	"The harness binds the plan to the approved target, specification and requirement hashes.",
].join("\n");

/** Staged authoring: each step writes one section of the plan; accepted earlier sections are read-only context. */
const STAGED_TASKS: Record<SectionName, string> = {
	contracts: [
		READ + " Write a JSON object to contracts.json with only these fields: top (module name), modules, vendor, domains, crossings. Include each array even when empty.",
		USE_ONLY, MODULE_LINE, CONTRACT_LINE, PORT_LINE, PINS_LINE, VENDOR_LINE, DOMAIN_LINE, CROSSING_LINE,
		"A later step wires the instances and connections, so declare every module, vendor primitive and port the design needs.",
	].join("\n"),
	connections: [
		"Read contracts.json (the accepted modules, vendor entries and domains; do not change it) and requirements.json. Write a JSON object to connections.json with only these fields: instances, connections, sources. Include each array even when empty.",
		USE_ONLY, INSTANCE_LINE, TOP_LINE, CONNECTION_LINE, ENDPOINT_LINE, DIRECTION_LINE, SOURCES_LINE,
		"Sources lists the file of each module in contracts.json: synthesis for the design, simulation for the design plus simulation models.",
		"If the design needs a module that contracts.json does not declare, do not instantiate an undeclared module. Add it in an optional addModules array of full module objects (same fields as the contracts.json modules: name, file, owner, role, ports, contract) and instantiate it. addModules may only add new modules; accepted modules cannot be changed or removed. A module whose ports span two domains needs a declared crossing: add it in an optional addCrossings array (same fields as the contracts.json crossings: name, from, to, kind, module). addCrossings may only add new crossings.",
	].join("\n"),
	mappings: [
		"Read contracts.json and connections.json (both accepted; do not change them) and requirements.json. Write a JSON object to mappings.json with only the field traceability: an array with one row for every mandatory requirement.",
		USE_ONLY, TRACE_LINE,
	].join("\n"),
};

async function planDraft(ctx: HookContext, workspace: string, state: WorkflowRunState, label: string, file = "plan.json", stepId = "plan"): Promise<unknown> {
	const saved = await readFile(join(workspace, file), "utf8").catch(error => {
		if (error.code !== "ENOENT") throw error;
		return undefined;
	});
	if (saved !== undefined) return JSON.parse(saved);

	// The workflow's step summary truncates the reply. Read the completed worker's full answer.
	const traceDir = state.steps.find(step => step.stepId === stepId && step.status === "passed")?.agentContext?.traceDir;
	if (!traceDir) throw new Error(`The plan author did not write ${file} or save a complete reply.`);
	const base = join(ctx.runDir, "agent-runs", label);
	const trace = resolveInWorkspace(base, relative(base, join(traceDir, "trace.jsonl")));
	if (!trace.ok) throw new Error("The plan author's trace is outside its run directory.");
	const raw = await readFile(trace.abs, "utf8");
	const end = JSON.parse(raw.trimEnd().split("\n").at(-1) ?? "") as { type?: string; reason?: string; finalText?: string };
	if (end.type !== "run_end" || end.reason !== "done" || !end.finalText?.trim()) {
		throw new Error(`The plan author did not write ${file} or return a complete reply.`);
	}
	const reply = end.finalText.trim();
	const fence = /^\x60{3}(?:json)?\s*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(reply);
	return JSON.parse(fence?.[1] ?? reply);
}

const isObject = (v: unknown): v is Section => !!v && typeof v === "object" && !Array.isArray(v);

/** Mechanical listing of every module and vendor port with direction, from the accepted contracts section. */
function portTable(contracts: Section | undefined): Map<string, string[]> {
	const table = new Map<string, string[]>();
	for (const key of ["modules", "vendor"]) {
		const list = contracts?.[key];
		if (!Array.isArray(list)) continue;
		for (const entry of list) {
			if (!isObject(entry) || typeof entry.name !== "string" || !Array.isArray(entry.ports)) continue;
			table.set(entry.name, entry.ports.filter(isObject).map(p => {
				const width = typeof p.width === "number" && p.width > 1 ? "[" + (p.width - 1) + ":0]" : "";
				return (p.direction === "input" ? "in " : p.direction === "output" ? "out " : "") + String(p.name) + width;
			}));
		}
	}
	return table;
}


/** Source files the accepted contracts declare: module files (synthesis and simulation) and vendor simulation models (simulation only). */
function sourceFiles(contracts: Section | undefined): { modules: Array<[string, string]>; models: string[] } {
	const modules: Array<[string, string]> = [];
	const models: string[] = [];
	for (const m of Array.isArray(contracts?.modules) ? contracts.modules : []) if (isObject(m) && typeof m.name === "string" && typeof m.file === "string") modules.push([m.name, m.file]);
	for (const v of Array.isArray(contracts?.vendor) ? contracts.vendor : []) if (isObject(v) && isObject(v.simModel) && typeof v.simModel.file === "string") models.push(v.simModel.file);
	return { modules, models };
}

function portLines(contracts: Section | undefined): string {
	const table = portTable(contracts);
	if (!table.size) return "";
	const { modules, models } = sourceFiles(contracts);
	const files = modules.length ? "\nSource paths must be exactly these files (synthesis: the module files; simulation: the module files plus the vendor simulation models):\n" + modules.map(([n, f]) => n + ": " + f).join("\n") + (models.length ? "\nVendor simulation models: " + models.join(", ") : "") : "";
	return "Only these ports exist (from the accepted contracts.json):\n" + [...table].map(([module, ports]) => module + ": " + ports.join(", ")).join("\n") + files;
}

/** Extra repair guidance for connections defects whose validator message does not say how to fix them. */
function repairHint(name: SectionName, draft: unknown, issues: PlanIssue[], contracts?: Section): string {
	if (name !== "connections" || !isObject(draft)) return "";
	const hints: string[] = [];
	const instances = Array.isArray(draft.instances) ? draft.instances as unknown[] : [];
	if (issues.some(issue => {
		const index = /^instances\[(\d+)\]$/.exec(issue.path)?.[1];
		const entry = index === undefined ? undefined : instances[Number(index)];
		return isObject(entry) && typeof entry.parent !== "string";
	})) hints.push("Remove the top module from instances (it is not an instance). For every other instance, parent is the name of the enclosing module, a string, never null.");
	const table = portTable(contracts);
	const seen = new Set<string>();
	for (const issue of issues) {
		const module = /^Module (\S+) has no port /.exec(issue.message)?.[1] ?? /\((\S+)\) has no port /.exec(issue.message)?.[1];
		const ports = module ? table.get(module) : undefined;
		if (module && ports && !seen.has(module)) { seen.add(module); hints.push("Module " + module + " has only these ports: " + ports.join(", ") + "."); }
	}
	if (issues.some(issue => /is not the file of any planned module/.test(issue.message))) {
		const { modules, models } = sourceFiles(contracts);
		hints.push("Allowed synthesis sources: " + modules.map(([, f]) => f).join(", ") + ".\nAllowed simulation sources: " + [...modules.map(([, f]) => f), ...models].join(", ") + ". Use only these paths.");
	}
	if (issues.some(issue => issue.code === "unplanned_crossing" && /^modules\./.test(issue.path))) {
		hints.push("A module you added spans two domains. Declare how they are synchronized in addCrossings (name, from, to, kind, module), alongside addModules.");
	}
	if (issues.some(issue => /cannot drive a net|cannot be driven/.test(issue.message))) {
		hints.push("A port with the wrong direction is on the wrong side: swap from and to, or drive it from an input port of the parent module or an output port of an instance.");
	}
	return hints.length ? "\n" + hints.join("\n") : "";
}

/** Contracts, connections, then mappings. One repair per step, so at most six model calls; accepted sections never re-run. */
async function authorStaged(options: ModelHookOptions, ctx: HookContext, workspace: string, plan: Record<string, unknown>, input: PlanContextInput, hashes: Map<string, string>): Promise<void> {
	const started = Date.now();
	const accepted: Partial<Record<SectionName, Section>> = {};
	const kept: Array<[string, string]> = [];
	for (const name of SECTION_ORDER) {
		const out = name + ".json";
		const previous = "previous-" + name + ".json";
			const base = STAGED_TASKS[name] + (name === "connections" && portLines(accepted.contracts) ? "\n" + portLines(accepted.contracts) : "");
			let task = base;
		for (const label of ["author-" + name, "repair-" + name]) {
			const remainingSeconds = ctx.remainingSeconds - (Date.now() - started) / 1000;
			if (remainingSeconds <= 0) throw new Error("The plan author exhausted its time budget.");
			// The harness owns accepted sections: restore them before every call.
			for (const [file, text] of kept) await writeFile(join(workspace, file), text);
			const workflow: Workflow = {
				id: "autonomous-plan-author-" + name, name: "Author the " + name + " section", task, vars: {},
				steps: [{
					id: name, name: "Write " + out, type: "agent", agent: "fpga", task: "{task}", tools: ["read_file", "write_file"],
					protect: ["requirements.json", "spec/", previous, ...kept.map(([file]) => file)],
					outputs: [{ name, path: out, kind: "file", required: true }],
				}],
			};
			let draft: unknown;
			let issues: PlanIssue[] = [];
			// A step that wrote no usable JSON file (prose reply, truncated, missing) is asked once more with a short reminder; the validator is unchanged.
			for (let ask = 0; ask < 2; ask++) {
				const left = ctx.remainingSeconds - (Date.now() - started) / 1000;
				if (ask && left <= 0) break;
				if (ask) { workflow.task = task + "\nYour last reply did not save a usable " + out + ". Write only " + out + " with write_file: valid JSON, no prose."; await rm(join(workspace, out), { force: true }); }
				const state = await runStage(options, { ...ctx, workspace, remainingSeconds: ask ? left : remainingSeconds }, workflow, ask ? label + "-reask" : label);
				try {
					draft = await planDraft(ctx, workspace, state, ask ? label + "-reask" : label, out, name);
					issues = isObject(draft) ? [] : [{ code: "schema", severity: "error", path: "$", message: "The section must be a JSON object." }];
					break;
				} catch (error) {
					issues = [{ code: "schema", severity: "error", path: out, message: error instanceof Error ? error.message : String(error) }];
				}
			}
			let section: Section = {};
			let contracts = accepted.contracts;
			if (!issues.length) {
				section = isObject(draft) ? draft : {};
				if (name === "mappings") section = stampTraceability(section, hashes);
				if (name === "connections" && accepted.contracts) {
					const merge = mergeAddedModules(plan, accepted.contracts, section, input);
					contracts = merge.contracts;
					issues = merge.issues;
				}
				if (!issues.length) issues = checkSection(name, assemble(plan, { ...accepted, ...(contracts ? { contracts } : {}) }, name, section), input);
			}
			if (!issues.length) {
				if (contracts && contracts !== accepted.contracts) {
					accepted.contracts = contracts;
					kept[kept.findIndex(([file]) => file === "contracts.json")] = ["contracts.json", JSON.stringify(contracts, null, "\t") + "\n"];
				}
				section = Object.fromEntries(SECTION_KEYS[name].map(key => [key, section[key]]));
				accepted[name] = section;
				const text = JSON.stringify(section, null, "\t") + "\n";
				await writeFile(join(workspace, out), text);
				kept.push([out, text]);
				await rm(join(workspace, previous), { force: true });
				break;
			}
			const diagnostics = issues.map(issue => issue.path + ": " + issue.message).join("\n");
			const rejected = JSON.stringify(draft ?? null, null, "\t") + "\n";
			await writeFile(join(ctx.runDir, label + "-rejected.json"), rejected, { flag: "wx" });
			if (label.startsWith("repair-")) throw new Error("Architecture plan rejected after one repair (" + name + "):\n" + diagnostics);
			await rm(join(workspace, out), { force: true });
			await writeFile(join(workspace, previous), rejected);
			task = base + "\nRead " + previous + " and write a complete corrected " + out + " that addresses these validator errors:\n" + diagnostics + repairHint(name, draft, issues, accepted.contracts);
		}
	}
	const full = { ...plan, ...accepted.contracts, ...accepted.connections, ...accepted.mappings };
	const shape = validatePlanShape(full);
	const final = shape.length ? shape : validatePlan(full as unknown as DesignPlan, input).errors;
	if (final.length) throw new Error("Architecture plan rejected:\n" + final.map(issue => issue.path + ": " + issue.message).join("\n"));
	const file = join(ctx.workspace, "design", "plan.json");
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, JSON.stringify(full, null, "\t") + "\n", { flag: "wx" });
}

async function authorPlan(options: ModelHookOptions, ctx: HookContext): Promise<void> {
	const analysis = await analyzeRun(ctx.runDir);
	if (analysis.status !== "ready" || !analysis.parsed || !analysis.target) {
		throw new Error("Plan authoring requires approved board facts and validated requirements.");
	}
	const { parsed, target } = analysis;
	const workspace = join(ctx.runDir, "plan-author");
	await mkdir(workspace);
	await mkdir(join(workspace, "spec"));
	for (const name of ["SPEC.md", "board-facts.json"]) {
		await copyFile(join(ctx.workspace, "spec", name), join(workspace, "spec", name));
	}
	await writeRequirements(workspace, analysis);
	const hashes = new Map(parsed.requirements.map(r => [r.id, r.contentHash]));
	if (options.planAuthoring === "staged") {
		const base = {
			schema: 1, spec: parsed.doc.spec, requirementsHash: parsed.requirementsHash, context: requirementsContext(parsed.doc),
			target: { board: target.board, boardRevision: target.boardRevision, part: target.part },
		};
		return authorStaged(options, ctx, workspace, base, { parsed, status: analysis.status }, hashes);
	}
	const workflow: Workflow = {
		id: "autonomous-plan-author", name: "Author the architecture plan", task: PLAN_TASK, vars: {},
		steps: [{
			id: "plan", name: "Write plan.json", type: "agent", agent: "fpga", task: "{task}",
			tools: ["read_file", "write_file"], protect: ["requirements.json", "spec/", "previous-plan.json"],
			outputs: [{ name: "plan", path: "plan.json", kind: "file", required: true }],
		}],
	};
	const started = Date.now();
	for (const label of ["author-plan", "repair-plan"]) {
		const remainingSeconds = ctx.remainingSeconds - (Date.now() - started) / 1000;
		if (remainingSeconds <= 0) throw new Error("The plan author exhausted its time budget.");
		const state = await runStage(options, { ...ctx, workspace, remainingSeconds }, workflow, label);
		const draft = await planDraft(ctx, workspace, state, label);
		if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw new Error("The architecture plan must be a JSON object.");
		const { traceability, ...fields } = draft as Record<string, unknown>;
		const plan = {
			...fields, schema: 1, spec: parsed.doc.spec, requirementsHash: parsed.requirementsHash,
			context: requirementsContext(parsed.doc),
			target: { board: target.board, boardRevision: target.boardRevision, part: target.part },
			traceability: Array.isArray(traceability) ? traceability.map((row: unknown) => {
				if (!row || typeof row !== "object" || Array.isArray(row)) return row;
				const entry = row as Record<string, unknown>;
				return { ...entry, contentHash: hashes.get(String(entry.requirement)) };
			}) : traceability,
		};
		const shape = validatePlanShape(plan);
		const issues = shape.length ? shape : validatePlan(plan as DesignPlan, { parsed, status: analysis.status }).errors;
		const serialized = JSON.stringify(plan, null, "\t") + "\n";
		if (!issues.length) {
			const file = join(ctx.workspace, "design", "plan.json");
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, serialized, { flag: "wx" });
			return;
		}
		const diagnostics = issues.map(issue => issue.path + ": " + issue.message).join("\n");
		await writeFile(join(ctx.runDir, label + "-rejected.json"), serialized, { flag: "wx" });
		if (label === "repair-plan") throw new Error("Architecture plan rejected after one repair:\n" + diagnostics);
		await rm(join(workspace, "plan.json"), { force: true });
		await writeFile(join(workspace, "previous-plan.json"), serialized, { flag: "wx" });
		workflow.task = PLAN_TASK + "\nRead previous-plan.json and write a complete corrected plan to plan.json that addresses these validator errors:\n" + diagnostics;
	}
}

export function createModelHooks(options: ModelHookOptions): AgentHooks {
	return {
		async authorPlan(ctx) { await authorPlan(options, ctx); },
		async authorChecker(ctx) { await runStage(options, ctx, "workflow-author.json", "author-checks"); },
		async generateRtl(ctx) {
			const state = await runStage(options, ctx, "workflow.json", "generate-rtl");
			const promoted = state.factory?.promotedWorkspace;
			if (!promoted) return;
			for (const f of (await takeInventory(promoted)).files.filter(f => /^(rtl|sim)\//.test(f.path))) {
				await mkdir(dirname(join(ctx.workspace, f.path)), { recursive: true });
				await copyFile(join(promoted, f.path), join(ctx.workspace, f.path));
			}
		},
	};
}
