import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { takeInventory } from "./clean-start.ts";
import { analyzeRun, writeRequirements } from "./analyze.ts";
import { requirementsContext, validatePlan, validatePlanShape, type DesignPlan } from "./plan.ts";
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

const PLAN_TASK = [
	"Read spec/SPEC.md, spec/board-facts.json, and requirements.json. Write a single JSON architecture plan to plan.json.",
	"Use only the approved board facts and requirements. This phase produces architecture and contracts before any RTL, constraints, or testbench.",
	"Plan fields: top (module name), modules, vendor, instances, connections, domains, crossings, sources, traceability. Include each array even when empty. Sources is an object, and connection endpoints are objects. Omit unused optional fields.",
	"Each module has name, file, owner, role (top, core, or sim-model), ports and contract.obligations. An obligation has id, text and requirements (requirement IDs).",
	'For every module, write the nested object "contract": {"obligations": [{"id": "<local ID>", "text": "<behavior>", "requirements": ["<requirement ID>"]}]}. Put it on the module object alongside ports.',
	"Port fields: name, direction (input or output), width as an integer, kind (data, clock or reset), domain, reset for reset ports (polarity high/low and style sync/async).",
	'Every top port copies its requirements.json entry for that name: "pins": ["<pin fact ID>", ...] (LSB first) and "ioStandard": "<I/O standard reference from requirements.json>". Copy the reference text, never an electrical standard name, and do not rename these fields.',
	"Vendor entries have name, kind (primitive or ip), library, ports and optional simModel (file and owner). Instance entries have parent, name, module and optional params.",
	"Connections have parent, from and to. An endpoint is a port with an optional instance name, or a documented tie ID in the from endpoint.",
	"Domains have name, source (a clocks[].name in requirements.json, or async) and optional reset convention. Crossings have name, from and to domain names, kind and the module implementing the crossing.",
	"Crossing kinds: reset_synchronizer, two_flop_synchronizer, pulse_synchronizer, handshake, async_fifo, gray_counter.",
	"Sources has synthesis and simulation arrays of paths. Keep behavioral vendor models out of synthesis. Each traceability row has requirement, modules and checks matching that requirement's acceptance entries. A check entry is an object with either a gate or check string property.",
	"The harness binds the plan to the approved target, specification and requirement hashes.",
].join("\n");

async function planDraft(ctx: HookContext, workspace: string, state: WorkflowRunState, label: string): Promise<unknown> {
	const saved = await readFile(join(workspace, "plan.json"), "utf8").catch(error => {
		if (error.code !== "ENOENT") throw error;
		return undefined;
	});
	if (saved !== undefined) return JSON.parse(saved);

	// The workflow's step summary truncates the reply. Read the completed worker's full answer.
	const traceDir = state.steps.find(step => step.stepId === "plan" && step.status === "passed")?.agentContext?.traceDir;
	if (!traceDir) throw new Error("The plan author did not write plan.json or save a complete reply.");
	const base = join(ctx.runDir, "agent-runs", label);
	const trace = resolveInWorkspace(base, relative(base, join(traceDir, "trace.jsonl")));
	if (!trace.ok) throw new Error("The plan author's trace is outside its run directory.");
	const raw = await readFile(trace.abs, "utf8");
	const end = JSON.parse(raw.trimEnd().split("\n").at(-1) ?? "") as { type?: string; reason?: string; finalText?: string };
	if (end.type !== "run_end" || end.reason !== "done" || !end.finalText?.trim()) {
		throw new Error("The plan author did not write plan.json or return a complete reply.");
	}
	const reply = end.finalText.trim();
	const fence = /^\x60{3}(?:json)?\s*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(reply);
	return JSON.parse(fence?.[1] ?? reply);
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
	const workflow: Workflow = {
		id: "autonomous-plan-author", name: "Author the architecture plan", task: PLAN_TASK, vars: {},
		steps: [{
			id: "plan", name: "Write plan.json", type: "agent", agent: "fpga", task: "{task}",
			tools: ["read_file", "write_file"], protect: ["requirements.json", "spec/", "previous-plan.json"],
			outputs: [{ name: "plan", path: "plan.json", kind: "file", required: true }],
		}],
	};
	const started = Date.now();
	const hashes = new Map(parsed.requirements.map(r => [r.id, r.contentHash]));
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
