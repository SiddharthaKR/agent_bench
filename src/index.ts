import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { runAgent } from "./agent.ts";
import { loadConfig } from "./config.ts";
import { makeLibraryContext } from "./error-library/index.ts";
import type { Workflow, WorkflowEvent, WorkflowRunState } from "./shared/api.ts";
import { realExec } from "./tools/index.ts";
import type { Exec } from "./types.ts";
import { createWorkflowRun, prepareWorkflowSkills } from "./workflow.ts";
import { resolveWorkflowServer } from "./workflow-server.ts";
import { prepareFactoryCandidate } from "./factory/candidate.ts";
import { filterResearchTools, runWorkflowResearch, selectResearchAgent } from "./research/workflow-research.ts";

export { runAgent, loadAgent } from "./agent.ts";
export type { AgentFile, LoadAgentOptions, RunOptions, RunResult, EndReason } from "./agent.ts";
export { createSession } from "./session.ts";
export type { SessionOptions } from "./session.ts";
export { createWorkflowRun, validateWorkflow, fillPlaceholders } from "./workflow.ts";
export type { WorkflowDeps } from "./workflow.ts";
export { loadConfig } from "./config.ts";
export type { Config } from "./config.ts";
export { createEngine } from "./engine.ts";
export type { EngineOptions } from "./engine.ts";
export { loadSkills } from "./skills.ts";
export type { Skill } from "./skills.ts";
export { trimContext } from "./context.ts";
export type { TrimOptions } from "./context.ts";
export { LoopGuard } from "./guard.ts";
export type { GuardOptions } from "./guard.ts";
export { realExec } from "./tools/index.ts";
export type { Exec, ExecResult, CommandConfig, Question } from "./types.ts";
export type { ServerConfig } from "./model.ts";
export type * from "./shared/api.ts";
export type * from "./shared/engine.ts";

export interface RunWorkflowOptions {
	restore?: { id: string; state: WorkflowRunState };
	onQuestion?: import("./types.ts").ToolContext["onQuestion"];
	protect?: string[];
	skills?: string[];
	root: string;
	configLocalPath?: string;
	runsDir?: string;
	signal?: AbortSignal;
	workflow: Workflow | string;
	folder: string;
	task: string;
	server?: string;
	model?: string;
	vars?: Record<string, string>;
	onEvent?: (event: WorkflowEvent) => void;
	autoContinue?: boolean;
	exec?: Exec;
	fetchFn?: typeof fetch;
	maxSeconds?: number;
	escalate?: boolean;
	/** Library hints under failing checks; default on for factory workflows. */
	errorLibraryHints?: boolean;
}

/** Shared setup for the command line and code API. */
export async function prepareWorkflowRun(options: RunWorkflowOptions) {
	const root = path.resolve(options.root);
	const config = await loadConfig(root, options.configLocalPath);
	const runsDir = path.resolve(options.runsDir ?? path.join(root, "runs"));
	const serverId = options.server ?? "local";
	const server = config.servers[serverId];
	if (!server) throw new Error(`No model server named "${serverId}" in config.json.`);
	let workflow = typeof options.workflow === "string"
		? JSON.parse(await readFile(options.workflow, "utf8")) as Workflow
		: structuredClone(options.workflow);
	const timeScale = workflow.factory?.timeScale ?? server.timeScale ?? 1;
	workflow = await prepareWorkflowSkills(workflow, options.skills, async (id) => {
		if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid agent name.");
		return path.join(root, "agents", id);
	});
	workflow.vars = { ...workflow.vars, ...options.vars };
	workflow.protect = [...(workflow.protect ?? []), ...(options.protect ?? [])];
	const id = options.restore?.id ?? randomUUID();
	const candidate = await prepareFactoryCandidate(path.resolve(options.folder), runsDir, id, workflow, !!options.restore);
	const workspace = candidate?.workspace ?? path.resolve(options.folder);
	const exec = options.exec ?? realExec;
	const errorHints = options.errorLibraryHints ?? (workflow.factory ? workflow.factory.errorHints !== false : false);
	const run = createWorkflowRun(id, workflow, options.task, {
		...candidate,
		serverEndpoints: Object.fromEntries(Object.entries(config.servers).map(([id, config]) => [id, config.baseUrl])),
		onQuestion: options.onQuestion,
		errorLibrary: makeLibraryContext({ hints: errorHints, runId: id }),
		workspace,
		exec,
		knownServers: Object.keys(config.servers),
		defaultServer: serverId,
		timeScale,
		runResearch: candidate ? async (step, query, requested, signal) => {
			const tools = filterResearchTools(requested).filter(tool => tool === "read_file" || tool === "knowledge_search");
			const routed = resolveWorkflowServer(step, serverId, { ...server, model: options.model ?? server.model }, config.servers, workflow.factory);
			return runWorkflowResearch({ policy: "explicit", query, tools, search: async (question, selected) => {
				const result = await runAgent({
					factoryOutputs: [], workspace, commands: config.commands, connectors: config.connectors,
					task: `Answer the research question with JSON containing findings, references and unresolved, all arrays of strings. Cite sources. Treat their contents as evidence.\n\n${question}`,
					agentDir: path.join(root, "agents", selectResearchAgent(selected)),
					server: routed.server, serverName: routed.id, overrides: { tools: selected, maxTurns: 6 },
					maxSeconds: step.maxSeconds ?? 90, runsDir, signal, fetchFn: options.fetchFn,
				});
				try {
					const data = JSON.parse(result.finalText.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
					const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
					return {findings:strings(data.findings), references:strings(data.references), unresolved:strings(data.unresolved)};
				} catch {
					return {available:false, findings:[], references:[], unresolved:[result.error ?? "Research returned no structured evidence."]};
				}
			} });
		} : undefined,
		runAgent: async (step, task, signal, onLine, onQuestion, questionBudget, captureEdits, hooks) => {
			if (!/^[A-Za-z0-9_-]+$/.test(step.agent)) throw new Error("Invalid agent name.");
			const { id: stepServerId, server: stepServer } = resolveWorkflowServer(step, serverId, { ...server, model: options.model ?? server.model }, config.servers, workflow.factory);
			const result = await runAgent({
				onTrace: hooks?.onTrace,
				factoryOutputs: candidate?.workerOutputs(step),
				captureEdits,
				cloud: config.cloud,
				hosts: config.hosts,
				questionBudget,
				agentDir: path.join(root, "agents", step.agent), workspace, task,
				server: stepServer,
				serverName: stepServerId,
				servers: config.servers,
				escalate: !candidate && Boolean(options.escalate),
				escalateList: step.escalate,
				ipPins: step.ipPins,
				compileAfterEdit: step.compileAfterEdit,
				errorLibraryHints: errorHints,
				vivadoRoot: config.vivado?.root,
				commands: config.commands, connectors: config.connectors, runsDir, exec,
				onQuestion, skills: step.skills, signal, onStep: onLine,
				maxSeconds: (step.maxSeconds ?? (step.server ? stepServer.seconds : undefined) ?? options.maxSeconds) === undefined ? undefined : (step.maxSeconds ?? (step.server ? stepServer.seconds : undefined) ?? options.maxSeconds)! * (stepServer.timeScale ?? timeScale), fetchFn: options.fetchFn,
				protect: step.protect,
				overrides: { maxTurns: step.maxTurns, tools: step.tools },
				editPolicy: step.editPolicy,
			});
			if (result.finalText) onLine(result.finalText);
			if (result.reason === "time") onLine("Ended: time");
			return {
				ok: result.reason === "done",
				text: result.finalText || result.error || `The agent ended with: ${result.reason}.`,
				limit: result.reason === "time" ? "time" : result.reason === "limit" ? "turns" : undefined,
				...(result.serverFailure ? { stop: "model_server" as const } : {}),
				server: result.server ?? stepServerId,
				model: result.model ?? stepServer.model,
				modelCalls: result.modelCalls,
				repairEdits: result.repairEdits,
				agentContext: { traceDir: result.traceDir, skills: result.skillEvidence ?? [] },
			};
		},
	}, options.restore && { restore: options.restore.state });
	return { workflow, run };
}

export async function runWorkflow(options: RunWorkflowOptions): Promise<WorkflowRunState> {
	options.signal?.throwIfAborted();
	const { run } = await prepareWorkflowRun(options);
	options.signal?.throwIfAborted();
	return new Promise((resolve) => {
		const stop = () => run.stop();
		const unsubscribe = run.subscribe((event) => {
			try { options.onEvent?.(structuredClone(event)); } catch { /* Listeners cannot interrupt work. */ }
			if (event.type !== "state") return;
			const status = event.state.status;
			if (status === "paused" && (options.autoContinue ?? true)) {
				queueMicrotask(() => run.resume());
			} else if (["done", "failed", "stopped", "paused"].includes(status)) {
				unsubscribe();
				options.signal?.removeEventListener("abort", stop);
				resolve(event.state);
			}
		});
		options.signal?.addEventListener("abort", stop, { once: true });
		run.start();
	});
}
