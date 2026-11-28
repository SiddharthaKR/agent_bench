/**
 * The real engine behind the local server: reads config.json, the agents/
 * and workflows/ folders, and creates sessions and workflow runs.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { runAgent } from "./agent.ts";
import { loadConfig } from "./config.ts";
import type { AgentFile } from "./agent.ts";
import type { ServerConfig } from "./model.ts";
import { createSession } from "./session.ts";
import type { AgentInfo, Workflow } from "./shared/api.ts";
import type { Engine } from "./shared/engine.ts";
import { realExec } from "./tools/index.ts";
import type { CommandConfig, Exec } from "./types.ts";
import { createWorkflowRun, prepareWorkflowSkills, type WorkflowRunOptions } from "./workflow.ts";
import type { WorkflowDeps } from "./workflow.ts";
import { createEvalRun, evalProblems } from "./eval-run.ts";

export interface EngineOptions {
	/** Folder holding config.json, agents/ and workflows/. */
	root: string;
	/** Writable folder for runs/ and config.local.json (defaults to root). */
	dataDir?: string;
	/** Agent folders in precedence order (defaults to dataDir/agents then root/agents). */
	agentsDirs?: string[];
	/** Project folder offered when the user has not chosen one. */
	defaultFolder: string;
	exec?: Exec;
	fetchFn?: typeof fetch;
	/** Default time limit per workflow agent step, in seconds. */
	maxSeconds?: number;
}

export function createEngine(options: EngineOptions): Engine {
	const dataDir = options.dataDir ?? options.root;
	const agentsDirs = options.agentsDirs ?? (
		path.resolve(dataDir) === path.resolve(options.root)
			? [path.join(options.root, "agents")]
			: [path.join(dataDir, "agents"), path.join(options.root, "agents")]
	);
	const workflowsDir = path.join(options.root, "workflows");
	const runsDir = path.join(dataDir, "runs");
	const exec = options.exec ?? realExec;

	const configLocalPath = path.join(dataDir, "config.local.json");
	const readConfig = () => loadConfig(options.root, configLocalPath);

	const pickServer = async (id: string, model?: string): Promise<{ server: ServerConfig; servers: Record<string, ServerConfig>; commands: CommandConfig }> => {
		const config = await readConfig();
		const server = config.servers[id];
		if (!server) throw new Error(`No model server named "${id}" in config.json.`);
		return { server: model ? { ...server, model } : server, servers: config.servers, commands: config.commands };
	};

	const checkFolder = async (folder: string): Promise<string> => {
		if (!path.isAbsolute(folder)) throw new Error("The project folder must be a full path.");
		const info = await stat(folder).catch(() => null);
		if (!info?.isDirectory()) throw new Error(`The folder ${folder} does not exist.`);
		return path.resolve(folder);
	};

	const agentDirOf = async (id: string): Promise<string> => {
		if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`"${id}" is not a valid agent name.`);
		for (const agentsDir of agentsDirs) {
			const dir = path.join(agentsDir, id);
			const info = await stat(path.join(dir, "agent.json")).catch(() => null);
			if (info) return dir;
		}
		throw new Error(`There is no agent named "${id}".`);
	};

	return {
		async config() {
			const config = await readConfig();
			const byId = new Map<string, AgentInfo>();
			for (const agentsDir of agentsDirs) {
				for (const entry of await readdir(agentsDir, { withFileTypes: true }).catch(() => [])) {
					if (!entry.isDirectory() || byId.has(entry.name)) continue;
					try {
						const file = JSON.parse(await readFile(path.join(agentsDir, entry.name, "agent.json"), "utf8")) as AgentFile;
						byId.set(entry.name, { id: entry.name, name: file.name, tools: file.tools });
					} catch {
						// A folder without a readable agent.json is not an agent.
					}
				}
			}
			const agents = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
			return {
				agents,
				servers: Object.entries(config.servers).map(([id, server]) => ({ id, baseUrl: server.baseUrl, model: server.model })),
				defaultFolder: options.defaultFolder,
			};
		},

		async createSession(request) {
			const { server, commands } = await pickServer(request.server, request.model);
			return createSession({
				id: (request as { id?: string }).id ?? randomUUID(),
				agentDir: await agentDirOf(request.agent),
				workspace: await checkFolder(request.folder),
				server,
				commands,
				runsDir,
				askFirst: request.askFirst,
				mode: (request as { mode?: "act" | "plan" }).mode,
				branch: request.branch,
				protect: request.protect,
				exec,
				fetchFn: options.fetchFn,
				configLocalPath,
			});
		},

		async listWorkflows() {
			const out: Workflow[] = [];
			for (const name of await readdir(workflowsDir).catch(() => [])) {
				if (!name.endsWith(".json")) continue;
				try {
					out.push(JSON.parse(await readFile(path.join(workflowsDir, name), "utf8")) as Workflow);
				} catch {
					// An unreadable file is skipped; the others still load.
				}
			}
			return out.sort((a, b) => a.name.localeCompare(b.name));
		},

		async saveWorkflow(workflow) {
			await mkdir(workflowsDir, { recursive: true });
			await writeFile(path.join(workflowsDir, `${workflow.id}.json`), `${JSON.stringify(workflow, null, "\t")}\n`);
		},

		async deleteWorkflow(id) {
			await rm(path.join(workflowsDir, `${id}.json`), { force: true });
		},

		async evalProblems() {
			return evalProblems();
		},

		async createEvalRun(request) {
			const { server, servers, commands } = await pickServer(request.server);
			const workflow = (await this.listWorkflows()).find((item) => item.id === request.workflowId);
			if (!workflow) throw new Error(`There is no workflow named "${request.workflowId}".`);
			const prepared = await prepareWorkflowSkills(workflow, undefined, agentDirOf);
			return createEvalRun(randomUUID(), prepared, request.problems, request.repeats ?? 1, {
				runsDir, server, serverId: request.server, commands,
				makeRun: async (workspace, wired, task, runSpecial) => workflowRun(wired, task, workspace, request.server, server, servers, commands, runSpecial),
			});
		},

		async createWorkflowRun(request) {
			const { server, servers, commands } = await pickServer(request.server, request.model);
			const workspace = await checkFolder(request.folder);
			const workflow = await prepareWorkflowSkills(request.workflow, request.skills, agentDirOf);
			return workflowRun(workflow, request.task, workspace, request.server, server, servers, commands, undefined, { fromStep: request.fromStep, toStep: request.toStep });
		},
	};

	function workflowRun(workflow: Workflow, task: string, workspace: string, defaultServerId: string, defaultServer: ServerConfig, servers: Record<string, ServerConfig>, commands: CommandConfig, runSpecial?: WorkflowDeps["runSpecial"], runOptions?: WorkflowRunOptions) {
			return createWorkflowRun(randomUUID(), workflow, task, {
				// A VerilogEval run has nobody to answer questions.
				interactiveQuestions: !runSpecial,
				workspace,
				exec,
				knownServers: Object.keys(servers),
				defaultServer: defaultServerId,
				runSpecial,
				// Each agent step is a fresh run: its own context, its own trace.
				runAgent: async (step, task, signal, onLine, onQuestion, questionBudget) => {
					const serverId = step.server ?? defaultServerId;
					const baseServer = step.server ? servers[step.server] : defaultServer;
					if (!baseServer) throw new Error(`No model server named "${serverId}" in config.json.`);
					const resolvedModel = step.model ?? (step.server ? baseServer.model : defaultServer.model);
					const stepServer: ServerConfig = {
						...baseServer,
						model: resolvedModel,
						temperature: step.temperature ?? baseServer.temperature,
						extra: { ...baseServer.extra, ...step.extra },
					};
					const result = await runAgent({
						questionBudget,
						agentDir: await agentDirOf(step.agent),
						skills: step.skills,
						workspace,
						task,
						server: stepServer,
						serverName: serverId,
						maxSeconds: step.maxSeconds ?? (step.server ? baseServer.seconds : undefined) ?? options.maxSeconds,
						protect: step.protect,
						overrides: { maxTurns: step.maxTurns, tools: step.tools },
						commands,
						runsDir,
						exec,
						fetchFn: options.fetchFn,
						onStep: onLine,
						onQuestion,
						signal,
					});
					return { ok: result.reason === "done", text: result.finalText || result.error || `The agent ended with: ${result.reason}.`, limit: result.reason === "time" ? "time" : result.reason === "limit" ? "turns" : undefined, server: serverId, model: resolvedModel };
				},
			}, runOptions);
	}
}
