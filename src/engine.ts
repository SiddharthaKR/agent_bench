/**
 * The real engine behind the local server: reads config.json, the agents/
 * and workflows/ folders, and creates sessions and workflow runs.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { runAgent } from "./agent.ts";
import { globalSkillDirsForAgents } from "./skills.ts";
import { guidesEnabled, loadConfig, setServerDraftModel as saveServerDraftModel, type HostConfig } from "./config.ts";
import { fetchLoadedLmStudioModels, fetchOpenAiModelCatalog, isLmStudioServer, suggestDraftForServer, withLoadedContext } from "./speculative.ts";
import { HostManager } from "./tools/hosts/index.ts";
import type { AgentFile } from "./agent.ts";
import type { ServerConfig } from "./model.ts";
import { createSession } from "./session.ts";
import type { AgentInfo, DraftWorkflowRequest, RunWorkflowRequest, Workflow } from "./shared/api.ts";
import type { Engine, WorkflowRun } from "./shared/engine.ts";
import { realExec } from "./tools/index.ts";
import type { CommandConfig, Exec } from "./types.ts";
import { createWorkflowRun, prepareWorkflowSkills, type WorkflowRunOptions } from "./workflow.ts";
import { resolveWorkflowServer } from "./workflow-server.ts";
import { AUTO_WORKFLOW_ID, autoWorkflowShape, describeAutoFactoryPlan, fingerprintAutoFactory, prepareAutoFactory, stagedSourcesMatch, type AutoFactoryPlan } from "./factory/auto.ts";
import { applicableChanges, applyFactoryCandidate, describeFactoryResult, factoryCandidateChanges, factoryCandidateDiffs, prepareFactoryCandidate } from "./factory/candidate.ts";
import { filterResearchTools, runWorkflowResearch, selectResearchAgent } from "./research/workflow-research.ts";
import type { WorkflowDeps } from "./workflow.ts";
import { attachWorkflowRunSaver } from "./run-store.ts";
import { draftNotes } from "./notes.ts";
import { summarizeSessionTranscript } from "./context.ts";
import { draftWorkflow, planWorkflow, type DraftAgentSummary } from "./workflow-draft.ts";
import { makeLibraryContext } from "./error-library/index.ts";
import { addWorkflowStarter, listWorkflowStarters } from "./workflow-starters.ts";

export interface EngineOptions {
	/** Folder holding config.json, agents/ and workflows/. */
	root: string;
	/** Writable folder for runs/ and config.local.json (defaults to root). */
	dataDir?: string;
	/** Agent folders in precedence order (defaults to dataDir/agents then root/agents). */
	agentsDirs?: string[];
	/** Additional workflow folders registered by example plug-ins. */
	extraWorkflowDirs?: string[];
	/** Project folder offered when the user has not chosen one. */
	defaultFolder: string;
	exec?: Exec;
	fetchFn?: typeof fetch;
	/** Default time limit per workflow agent step, in seconds. */
	maxSeconds?: number;
}

export interface CoreEngine extends Engine {
	createSpecialWorkflowRun(request: RunWorkflowRequest, runSpecial: WorkflowDeps["runSpecial"]): Promise<WorkflowRun>;
}

export function createEngine(options: EngineOptions): CoreEngine {
	const dataDir = options.dataDir ?? options.root;
	const agentsDirs = options.agentsDirs ?? (
		path.resolve(dataDir) === path.resolve(options.root)
			? [path.join(options.root, "agents")]
			: [path.join(dataDir, "agents"), path.join(options.root, "agents")]
	);
	const globalSkillDirs = globalSkillDirsForAgents(agentsDirs);
	const resolvedRoot = path.resolve(options.root);
	const resolvedDataDir = path.resolve(dataDir);
	const userWorkflowsDir = path.join(dataDir, "workflows");
	const shippedWorkflowsDir = path.join(options.root, "workflows");
	const hasUserWorkflowsDir = resolvedDataDir !== resolvedRoot;
	const evalWorkflowsDir = path.resolve(options.root, "examples", "eval", "workflows");
	const generatedEvalWorkflowsDir = path.resolve(dataDir, "runs", "eval-workflows");
	const examplesDir = path.resolve(options.root, "examples");
	const workflowDirs = hasUserWorkflowsDir
		? [userWorkflowsDir, shippedWorkflowsDir, ...(options.extraWorkflowDirs ?? [])]
		: [shippedWorkflowsDir, ...(options.extraWorkflowDirs ?? [])];

	const groupOfWorkflowDir = (dir: string): NonNullable<Workflow["group"]> => {
		const resolved = path.resolve(dir);
		if (hasUserWorkflowsDir && resolved === path.resolve(userWorkflowsDir)) return "yours";
		if (resolved === path.resolve(shippedWorkflowsDir)) return "starters";
		if (
			resolved === evalWorkflowsDir || resolved.startsWith(evalWorkflowsDir + path.sep)
			|| resolved === generatedEvalWorkflowsDir || resolved.startsWith(generatedEvalWorkflowsDir + path.sep)
		) return "evaluation";
		if (resolved === examplesDir || resolved.startsWith(examplesDir + path.sep)) return "examples";
		return "examples";
	};
	const runsDir = path.join(dataDir, "runs");
	const exec = options.exec ?? realExec;

	const configLocalPath = path.join(dataDir, "config.local.json");
	const readConfig = () => loadConfig(options.root, configLocalPath);

	const pickServer = async (id: string, model?: string): Promise<{ server: ServerConfig; servers: Record<string, ServerConfig>; commands: CommandConfig; vivadoRoot?: string; mcpServers?: import("./config.ts").McpLibraryServer[]; cloud?: import("./shared/cloud.ts").CloudConfig; hosts?: Record<string, HostConfig>; connectors?: import("./config.ts").ConnectorsConfig }> => {
		const config = await readConfig();
		const server = config.servers[id];
		if (!server) throw new Error(`No model server named "${id}" in config.json.`);
		return { server: model ? { ...server, model } : server, servers: config.servers, commands: config.commands, vivadoRoot: config.vivado?.root, mcpServers: config.mcpServers, cloud: config.cloud, hosts: config.hosts, connectors: config.connectors };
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

	const engineApi: CoreEngine = {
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
				servers: Object.entries(config.servers).map(([id, server]) => ({
					id,
					baseUrl: server.baseUrl,
					model: server.model,
					...(server.draftModel ? { draftModel: server.draftModel } : {}),
					...(isLmStudioServer(server) ? { isLmStudio: true } : {}),
					...(server.temperature !== undefined ? { temperature: server.temperature } : {}),
					...(typeof (server.maxTokens ?? server.extra?.max_tokens) === "number" ? { maxTokens: (server.maxTokens ?? server.extra?.max_tokens) as number } : {}),
					...(server.contextTokens !== undefined ? { contextTokens: server.contextTokens } : {}),
					...(typeof server.extra?.reasoning_effort === "string" ? { reasoningEffort: server.extra.reasoning_effort } : {}),
					...(server.seconds !== undefined ? { seconds: server.seconds } : {}),
				})),
				...(config.draftServer ? { draftServer: config.draftServer } : {}),
				defaultFolder: options.defaultFolder,
				guides: guidesEnabled(),
			};
		},

		async listServerModels(serverId) {
			const config = await readConfig();
			const server = config.servers[serverId];
			if (!server) throw new Error(`No model server named "${serverId}" in config.json.`);
			const catalog: Awaited<ReturnType<typeof fetchLoadedLmStudioModels>> = await (isLmStudioServer(server)
				? fetchLoadedLmStudioModels(server, options.fetchFn)
				: fetchOpenAiModelCatalog(server, options.fetchFn));
			// A reachable response is authoritative, including an empty list.
			// Keep the configured model only when the endpoint itself could not be read.
			return { models: catalog.reachable ? [...new Set(catalog.models)] : [server.model].filter(Boolean), reachable: catalog.reachable, ...(catalog.contexts ? { contexts: catalog.contexts } : {}) };
		},

		async createSession(request) {
			const { server: picked, servers, commands, vivadoRoot, mcpServers, cloud, hosts, connectors } = await pickServer(request.server, request.model);
			const server = await withLoadedContext(picked, options.fetchFn);
			const workspace = await checkFolder(request.folder);
			const reqExtra = request as { id?: string; mode?: "act" | "plan"; continueFromContext?: { title: string; summary: string } };
			return createSession({
				id: reqExtra.id ?? randomUUID(),
				agentDir: await agentDirOf(request.agent),
				workspace,
				server,
				serverId: request.server,
				speculativeDecoding: request.speculativeDecoding,
				serverName: request.server,
				servers,
				escalate: Boolean(request.escalate),
				commands,
				vivadoRoot,
				runsDir,
				askFirst: request.askFirst,
				yolo: request.yolo,
				globalSkillDirs,
				agentsDirs,
				mode: reqExtra.mode,
				effort: request.effort,
				branch: request.branch,
				loadNotes: request.loadNotes,
				responseLanguage: request.responseLanguage,
				...(request.factory ? { factory: true } : {}),
				projectContext: request.projectContext,
				verifyAfterEdit: request.verifyAfterEdit,
				notesLimit: request.notesLimit,
				ipPins: request.ipPins,
				compileAfterEdit: request.compileAfterEdit,
				vivadoLogDigest: request.vivadoLogDigest,
				errorLibraryHints: request.errorLibraryHints,
				collectErrorCandidates: request.collectErrorCandidates,
				askRemote: request.askRemote,
				hosts,
				cloud,
				continueFrom: reqExtra.continueFromContext,
				protect: request.protect,
				exec,
				fetchFn: options.fetchFn,
				connectors,
				configLocalPath,
				mcpServers,
				proposeWorkflow: async (goal, signal) => {
					const res = await engineApi.draftWorkflow!({ goal, folder: workspace, server: request.server }, signal);
					if (res.ok) {
						const cmds = res.newCommands.length ? ` and ${res.newCommands.length} new command(s)` : "";
						return {
							ok: true,
							text: `Drafted workflow "${res.workflow.name}" (${res.workflow.steps.length} steps${cmds}). The user can open it in Workflows to review and save.`,
							workflowDraft: res,
						};
					}
					return {
						ok: false,
						text: `Could not draft a valid workflow:\n${res.errors.map((e) => `- ${e}`).join("\n")}`,
					};
				},
				previewWorkflow: async (req) => {
					const auto = await prepareAutoFactory(workspace, req.task, { xpr: req.project });
					return auto.ok ? { ok: true, text: describeAutoFactoryPlan(auto.plan), fingerprint: fingerprintAutoFactory(auto) } : { ok: false, ...(auto.reason === "ambiguous-project" && auto.candidates ? { candidates: auto.candidates } : {}) };
				},
				runWorkflow: async (req, signal, hooks) => {
					let workflow: Workflow | undefined;
					let generated: Record<string, string> | undefined;
					let required: string[] | undefined;
					let software: string[] = [];
					let autoPlan: AutoFactoryPlan | undefined;
					let planText = "";
					if (!req.workflow.trim()) {
						// REL3-A1: an explicitly requested factory task, prepared from the open project without saved setup files.
						const auto = await prepareAutoFactory(workspace, req.task, { xpr: req.project });
						if (!auto.ok) return { ok: false, text: auto.text };
						// REL3-H1: the range is the approved plan's, from the user's words; a different one is never run.
						if (req.fromStep !== undefined || req.toStep !== undefined) return { ok: false, text: "A prepared factory task's stopping point comes from the user's own words and is shown on the plan card. Nothing ran." };
						if (req.approvedPlan && fingerprintAutoFactory(auto) !== req.approvedPlan) {
							return { ok: false, text: "The project changed after the plan was approved, so nothing ran. Prepare the task again and show the new plan." };
						}
						workflow = auto.workflow;
						generated = auto.files;
						required = auto.inputs;
						software = auto.plan.software;
						autoPlan = auto.plan;
						planText = `Prepared factory task:\n${describeAutoFactoryPlan(auto.plan)}\n\n`;
					} else {
						if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(req.workflow)) {
							return { ok: false, text: `Unknown workflow "${req.workflow}".` };
						}
						for (const dir of [path.join(workspace, "workflows"), ...workflowDirs]) {
							try {
								workflow = JSON.parse(await readFile(path.join(dir, `${req.workflow}.json`), "utf8")) as Workflow;
								break;
							} catch {
								// Try next location.
							}
						}
						if (!workflow) return { ok: false, text: `Unknown workflow "${req.workflow}".` };
						// A saved factory workflow belongs to a configured project. Never run its sample paths against another design.
						const goal = workflow.factory?.goal;
						if (goal && !await stat(path.join(workspace, goal)).then(() => true, () => false)) {
							return { ok: false, text: `Workflow "${req.workflow}" needs ${goal} in this project, which it does not have. Omit the workflow to prepare a factory task from the open Vivado project.` };
						}
					}
					const prepared = await prepareWorkflowSkills(workflow, undefined, agentDirOf, globalSkillDirs);
					const range = autoPlan?.stopAfter ? { toStep: autoPlan.stopAfter } : { fromStep: req.fromStep, toStep: req.toStep };
					const run = await workflowRun(prepared, req.task, workspace, request.server, server, servers, commands, undefined, range, undefined, { ipPins: request.ipPins, compileAfterEdit: request.compileAfterEdit, vivadoLogDigest: request.vivadoLogDigest, errorLibraryHints: request.errorLibraryHints, collectErrorCandidates: request.collectErrorCandidates, askRemote: request.askRemote, escalate: Boolean(request.escalate), hosts }, generated, required, autoPlan);
					const saver = attachWorkflowRunSaver(runsDir, {
						workflow: prepared,
						task: req.task,
						folder: workspace,
						server: request.server,
						model: server.model,
						...range,
					}, run);
					const onAbort = () => run.stop();
					signal?.addEventListener("abort", onAbort, { once: true });
					try {
						const finalState = await new Promise<import("./shared/api.ts").WorkflowRunState>((resolve) => {
							const check = (state: import("./shared/api.ts").WorkflowRunState) => {
								if (["done", "failed", "stopped", "paused"].includes(state.status)) {
									off();
									resolve(state);
								}
							};
							const off = run.subscribe((event) => {
								if (event.type === "state") check(event.state);
							});
							run.start();
							check(run.state);
						});
						const lines = [`${planText}Status: ${finalState.status} (round ${finalState.round})`];
						// REL3-H1: a requested stop is reported with what did not run and the run to continue.
						if (autoPlan?.stopAfter && finalState.status === "stopped" && finalState.stoppedAtStep !== undefined) {
							lines.push(`Stopped after ${autoPlan.stopName} (${autoPlan.stopAfter}) as requested.`, `Not run yet: ${autoPlan.notRun!.join(", ")}.`, `Run: ${run.id}`);
						}
						let firstFailure: { name: string; text: string } | undefined;
						for (const stepRun of finalState.steps) {
							const step = prepared.steps.find((s) => s.id === stepRun.stepId);
							const name = step?.name ?? stepRun.stepId;
							const firstLine = (stepRun.text.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().slice(0, 140);
							lines.push(`- ${name} (${stepRun.status}): ${firstLine || "—"}`);
							if (!firstFailure && stepRun.status === "failed" && stepRun.text.trim()) {
								firstFailure = { name, text: stepRun.text };
							}
						}
						if (firstFailure) {
							const capped = firstFailure.text.split(/\r?\n/).slice(0, 40).join("\n");
							lines.push("", `First failure (${firstFailure.name}):`, capped);
						}
						if (finalState.factory) {
							// REL3-A4: say what changed, where the candidate is and that nothing was applied.
							const changes = await factoryCandidateChanges(finalState.factory.workspace).catch(() => []);
							const diffs: Record<string, string> = await factoryCandidateDiffs(finalState.factory.workspace, changes).catch(() => ({}));
							let applied: { files: string[]; backup: string } | undefined;
							const reviewed = applicableChanges(changes);
							// REL3-A4.5: only a verified, publishing run offers to apply, and only its reviewed source changes.
							// REL3-E4: an HDL-only result for a mixed request is not complete and is not applied by itself.
							if (software.length) lines.push("", `Not complete: the request also needs software changes (${software.join(", ")}), which this route does not make.`);
							if (!software.length && finalState.verifiedCandidate && prepared.factory?.promote !== false && reviewed.length && hooks?.approveApply && !signal?.aborted) {
								const summary = ["Apply these verified changes to the open project?", ...reviewed.map((c) => `- ${c.status} ${c.path} (+${c.added} -${c.removed})${diffs[c.path] ? "\n" + diffs[c.path] : ""}`)].join("\n");
								if (await hooks.approveApply(summary)) {
									try {
										applied = await applyFactoryCandidate(finalState.factory.workspace, finalState.factory.revision);
									} catch (error) {
										lines.push("", `Apply refused: ${(error as Error).message}`);
									}
								}
							}
							lines.push("", describeFactoryResult(finalState, changes, diffs, applied));
						}
						const ok = finalState.status === "done" || (finalState.status === "stopped" && finalState.stoppedAtStep !== undefined);
						return { ok, text: lines.join("\n") };
					} finally {
						signal?.removeEventListener("abort", onAbort);
						saver.unsubscribe();
					}
				},
			});
		},

		async listWorkflows() {
			const byId = new Map<string, Workflow>();
			for (const dir of workflowDirs) {
				const group = groupOfWorkflowDir(dir);
				for (const name of await readdir(dir).catch(() => [])) {
					if (!name.endsWith(".json")) continue;
					try {
						const workflow = JSON.parse(await readFile(path.join(dir, name), "utf8")) as Workflow;
						if (!byId.has(workflow.id)) byId.set(workflow.id, { ...workflow, group: workflow.starterId ? "yours" : group });
					} catch {
						// An unreadable file is skipped; the others still load.
					}
				}
			}
			return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
		},

		async listWorkflowStarters() {
			return listWorkflowStarters();
		},

		async addWorkflowStarter(id) {
			return addWorkflowStarter(id, userWorkflowsDir, await engineApi.listWorkflows());
		},

		async saveWorkflow(workflow) {
			await mkdir(userWorkflowsDir, { recursive: true });
			const { group: _group, ...toSave } = workflow;
			await writeFile(path.join(userWorkflowsDir, `${workflow.id}.json`), `${JSON.stringify(toSave, null, "\t")}\n`);
		},

		async deleteWorkflow(id) {
			await rm(path.join(userWorkflowsDir, `${id}.json`), { force: true });
		},

		async createSpecialWorkflowRun(request, runSpecial) {
			const { server, servers, commands } = await pickServer(request.server, request.model);
			const workspace = await checkFolder(request.folder);
			const workflow = await prepareWorkflowSkills(request.workflow, request.skills, agentDirOf, globalSkillDirs);
			return workflowRun(workflow, request.task, workspace, request.server, server, servers, commands, runSpecial);
		},

		async createWorkflowRun(request) {
			const { server: picked, servers, commands, hosts } = await pickServer(request.server, request.model);
			const server = await withLoadedContext(picked, options.fetchFn);
			const workspace = await checkFolder(request.folder);
			const workflow = await prepareWorkflowSkills(request.workflow, request.skills, agentDirOf, globalSkillDirs);
			const extra = request as { id?: string; restore?: import("./shared/api.ts").WorkflowRunState };
			return workflowRun(workflow, request.task, workspace, request.server, server, servers, commands, undefined, { fromStep: request.fromStep, toStep: request.toStep, restore: extra.restore }, extra.id, { ipPins: request.ipPins, compileAfterEdit: request.compileAfterEdit, vivadoLogDigest: request.vivadoLogDigest, errorLibraryHints: request.errorLibraryHints, collectErrorCandidates: request.collectErrorCandidates, askRemote: request.askRemote, escalate: Boolean(request.escalate), hosts });
		},

		async draftNotes(serverId, source) {
			const { server } = await pickServer(serverId);
			return draftNotes({ server, source, fetchFn: options.fetchFn });
		},

		async summarizeSession(serverId, transcript) {
			const { server } = await pickServer(serverId);
			return summarizeSessionTranscript(server, transcript, options.fetchFn);
		},

		async draftWorkflow(request, signal) {
			return draftWorkflow({ ...await workflowDesignContext(request, signal), goal: request.goal });
		},

		async planWorkflow(request, signal) {
			return planWorkflow({
				...await workflowDesignContext(request, signal),
				messages: request.messages,
				context: request.context,
			});
		},

		async suggestDraftModel(serverId) {
			const { server } = await pickServer(serverId);
			const suggestedDraft = await suggestDraftForServer({ server, fetchFn: options.fetchFn });
			return suggestedDraft ? { suggestedDraft } : {};
		},

		async setServerDraftModel(serverId, draftModel) {
			await pickServer(serverId);
			await saveServerDraftModel(options.root, serverId, draftModel, configLocalPath);
		},
	};
	return engineApi;

	async function workflowDesignContext(request: Omit<DraftWorkflowRequest, "goal">, signal?: AbortSignal) {
		const config = await readConfig();
		let servers = config.servers;
		if (request.server && request.model) {
			const selected = config.servers[request.server];
			if (selected) servers = { ...config.servers, [request.server]: { ...selected, model: request.model } };
		}
		const workspace = await checkFolder(request.folder);
		const byId = new Map<string, DraftAgentSummary>();
		for (const agentsDir of agentsDirs) {
			for (const entry of await readdir(agentsDir, { withFileTypes: true }).catch(() => [])) {
				if (!entry.isDirectory() || byId.has(entry.name)) continue;
				try {
					const file = JSON.parse(await readFile(path.join(agentsDir, entry.name, "agent.json"), "utf8")) as AgentFile;
					byId.set(entry.name, { id: entry.name, name: file.name, tools: file.tools, skills: file.skills ?? [] });
				} catch {
					// Skip non-agent folders.
				}
			}
		}
		const agents = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
		const examples = await engineApi.listWorkflows();
		return { folder: workspace, servers, draftServer: config.draftServer, sessionServer: request.server, agents, examples, fetchFn: options.fetchFn, signal };
	}

	async function workflowRun(workflow: Workflow, task: string, workspace: string, defaultServerId: string, defaultServer: ServerConfig, servers: Record<string, ServerConfig>, commands: CommandConfig, runSpecial?: WorkflowDeps["runSpecial"], runOptions?: WorkflowRunOptions, runId?: string, switches?: { ipPins?: boolean; compileAfterEdit?: boolean; vivadoLogDigest?: boolean; errorLibraryHints?: boolean; collectErrorCandidates?: boolean; askRemote?: boolean; escalate?: boolean; hosts?: Record<string, HostConfig> }, generated?: Record<string, string>, required?: string[], plan?: AutoFactoryPlan) {
			const libraryRunId = runId ?? randomUUID();
			// Factory runs show library hints unless the switch is explicitly false.
			const errorHints = switches?.errorLibraryHints ?? (workflow.factory ? workflow.factory.errorHints !== false : false);
			if (workflow.id === AUTO_WORKFLOW_ID && workflow.factory && !generated && !runOptions?.restore) {
				// A saved automatic task (Past runs, Workflows) re-runs by preparing its inputs again from the same request and project.
				const again = await prepareAutoFactory(workspace, task, { xpr: workflow.vars.xpr });
				if (!again.ok || autoWorkflowShape(again.workflow) !== autoWorkflowShape(workflow)) {
					throw new Error(`The project changed since this automatic task was prepared${again.ok ? "" : ` (${again.text})`}. Ask for the task again in Work to review the new plan.`);
				}
				generated = again.files;
				required = again.inputs;
				plan = again.plan;
			}
			const candidate = await prepareFactoryCandidate(workspace, runsDir, libraryRunId, workflow, Boolean(runOptions?.restore), generated, required);
			// REL3-G3: a save that landed after the plan was read would make the candidate differ from what was approved.
			if (plan && candidate && !(await stagedSourcesMatch(candidate.workspace, plan))) {
				throw new Error("The project's sources changed while the task was being staged, so nothing ran. Ask for the task again in Work to review the new plan.");
			}
			workspace = candidate?.workspace ?? workspace;
			const hostManager = new HostManager(workspace);
			return createWorkflowRun(libraryRunId, workflow, task, {
				...candidate,
				...(workflow.factory?.timeScale === undefined ? {} : { timeScale: workflow.factory.timeScale }),
				serverEndpoints: Object.fromEntries(Object.entries(servers).map(([id, config]) => [id, config.baseUrl])),
				errorLibrary: makeLibraryContext({ hints: errorHints, collect: switches?.collectErrorCandidates, runId: libraryRunId }),
				// A VerilogEval run has nobody to answer questions.
				interactiveQuestions: !runSpecial,
				workspace,
				exec,
				knownServers: Object.keys(servers),
				defaultServer: defaultServerId,
				hosts: switches?.hosts,
				hostManager,
				runSpecial: candidate ? undefined : runSpecial,
				runResearch: async (step, query, tools, signal) => {
					const allowed = filterResearchTools(tools).filter(tool => !candidate || ["read_file", "knowledge_search"].includes(tool));
					const serverId = step.server ?? defaultServerId;
					const baseServer = step.server ? servers[step.server] : defaultServer;
					return await runWorkflowResearch({
						policy: step.type === "research" ? "explicit" : (step.research?.policy ?? "off"),
						query,
						tools: allowed,
						search: !baseServer ? undefined : async (q, searchTools) => {
							const config = await readConfig();
							const agentId = selectResearchAgent(searchTools);
							const result = await runAgent({
								globalSkillDirs,
								agentsDirs,
								workspace,
								factoryOutputs: candidate ? [] : undefined,
								agentDir: await agentDirOf(agentId),
								task: `Read-only research lookup. Do NOT modify any files. Answer with JSON {"findings": string[], "references": string[], "unresolved": string[]} only.\n\nQuery: ${q}`,
								server: { ...baseServer, ...(step.model ? { model: step.model } : {}) },
								serverName: serverId,
								servers,
								overrides: { maxTurns: 6, tools: searchTools },
								maxSeconds: (step.type === "research" ? step.maxSeconds : undefined) ?? 90,
								commands,
								connectors: config.connectors,
								runsDir,
								exec,
								fetchFn: options.fetchFn,
								signal,
							});
							if (result.error) return { available: false, findings: [], references: [], unresolved: [result.error] };
							try {
								const cleaned = result.finalText.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
								const parsed = JSON.parse(cleaned) as { findings?: unknown; references?: unknown; unresolved?: unknown };
								return {
									findings: Array.isArray(parsed.findings) ? parsed.findings.map(String) : [],
									references: Array.isArray(parsed.references) ? parsed.references.map(String) : [],
									unresolved: Array.isArray(parsed.unresolved) ? parsed.unresolved.map(String) : [],
								};
							} catch {
								const text = result.finalText.trim();
								return text ? { findings: [text], references: [] } : { findings: [], references: [] };
							}
						},
					});
				},
				// Each agent step is a fresh run: its own context, its own trace.
				runAgent: async (step, task, signal, onLine, onQuestion, questionBudget, captureEdits, hooks) => {
					const { id: serverId, server: stepServer } = resolveWorkflowServer(step, defaultServerId, defaultServer, servers, workflow.factory);
					const config = await readConfig();
					const result = await runAgent({
						onTrace: hooks?.onTrace,
						factoryOutputs: candidate?.workerOutputs(step),
						captureEdits,
						globalSkillDirs,
						agentsDirs,
						ipPins: switches?.ipPins === false || step.ipPins === false ? false : step.ipPins,
						// Factory HDL steps are checked by default inside runAgent; an explicit false wins here.
						compileAfterEdit: switches?.compileAfterEdit === false || step.compileAfterEdit === false ? false : (step.compileAfterEdit ?? switches?.compileAfterEdit),
						vivadoLogDigest: switches?.vivadoLogDigest,
						errorLibraryHints: errorHints,
						collectErrorCandidates: switches?.collectErrorCandidates,
						askRemote: switches?.askRemote,
						cloud: config.cloud,
						hosts: config.hosts ?? switches?.hosts,
						hostManager,
						vivadoRoot: config.vivado?.root,
						questionBudget,
						agentDir: await agentDirOf(step.agent),
						skills: step.skills,
						excludedSkills: step.excludedSkills,
						excludedMcpServers: step.excludedMcpServers,
						configLocalPath,
						mcpServers: config.mcpServers,
						workspace,
						task: step.referenceContext
							? `${task}\n\nReference (${step.referenceContext.kind}, ${step.referenceContext.source}). Use this as background evidence:\n${step.referenceContext.text}`
							: task,
						server: stepServer,
						serverName: serverId,
						servers,
						escalate: !candidate && Boolean(switches?.escalate),
						escalateList: step.escalate,
						maxSeconds: (step.maxSeconds ?? (step.server ? stepServer.seconds : undefined) ?? options.maxSeconds) === undefined ? undefined : (step.maxSeconds ?? (step.server ? stepServer.seconds : undefined) ?? options.maxSeconds)! * (workflow.factory?.timeScale ?? 1),
						protect: step.protect,
						overrides: { maxTurns: step.maxTurns, tools: step.tools },
						editPolicy: step.editPolicy,
						commands,
						connectors: config.connectors,
						runsDir,
						exec,
						fetchFn: options.fetchFn,
						onStep: onLine,
						onQuestion,
						signal,
					});
					return {
						ok: result.reason === "done",
						text: result.finalText || result.error || `The agent ended with: ${result.reason}.`,
						limit: result.reason === "time" ? "time" : result.reason === "limit" ? "turns" : undefined,
						server: result.server ?? serverId,
						model: result.model ?? stepServer.model,
						modelCalls: result.modelCalls,
						agentContext: {
							traceDir: result.traceDir,
							skills: result.skillEvidence ?? [],
							mcp: result.mcpEvidence,
							...(result.reason === "time" ? { limit: "time" } : result.reason === "limit" ? { limit: "turns" } : {}),
							...(step.referenceContext ? { reference: { kind: step.referenceContext.kind, source: step.referenceContext.source } } : {}),
						},
						...(result.netResults ? { netResults: result.netResults } : {}),
						...(result.repairEdits ? { repairEdits: result.repairEdits } : {}),
					};
				},
			}, runOptions);
	}
}
