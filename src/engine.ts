/**
 * The real engine behind the local server: reads config.json, the agents/
 * and workflows/ folders, and creates sessions and workflow runs.
 */
import { randomUUID } from "node:crypto";
import { checkHandoffFindings } from "./factory/handoff-findings.ts";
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
import { AUTO_WORKFLOW_ID, autoWorkflowShape, continuationOf, describeAutoFactoryPlan, retryOf, fingerprintAutoFactory, prepareAutoFactory, resolveStop, stagedSourcesMatch, stopOf, withoutFindings, type AutoFactoryPlan } from "./factory/auto.ts";
import { applicableChanges, applyFactoryCandidate, changedCandidateInput, describeFactoryResult, factoryCandidateChanges, factoryCandidateDiffs, prepareFactoryCandidate } from "./factory/candidate.ts";
import { filterResearchTools, runWorkflowResearch, selectResearchAgent } from "./research/workflow-research.ts";
import type { WorkflowDeps } from "./workflow.ts";
import { attachWorkflowRunSaver, listSavedWorkflowRuns, readSavedWorkflowRun } from "./run-store.ts";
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
			const sessionId = reqExtra.id ?? randomUUID();
			// REL3-H3: only this session's latest run can be continued, and only when it stopped at a requested boundary or
			// paused as asked. Its saved state is the truth, so a reopened session continues it after the app restarts.
			const continuation = async (task: string) => {
				let latest: ReturnType<typeof readSavedWorkflowRun> = null;
				for (const summary of runsDir ? listSavedWorkflowRuns(runsDir) : []) {
					const run = readSavedWorkflowRun(runsDir, summary.id);
					if (run?.session === sessionId) { latest = run; break; }
				}
				const retry = retryOf(task);
				const saved = latest?.state.factory && (retry ? latest.state.status === "failed" : latest.state.status === "paused" || (latest.state.status === "stopped" && latest.state.stoppedAtStep !== undefined)) ? latest : null;
				if (!saved || !saved.state.factory) {
					return { ok: false as const, text: retry
						? "The last factory run in this session did not fail, so there is no failed step to retry. Nothing ran."
						: "There is no stopped or paused factory run in this session to continue. Nothing ran. Ask for the task again to start a new run." };
				}
				const drifted = await changedCandidateInput(saved.state.factory.workspace);
				if (drifted) return { ok: false as const, text: `${drifted} changed since the candidate was created, so run ${saved.id} cannot continue on it. Nothing ran. Ask for the task again to start a new run on the current project.` };
				const steps = saved.workflow.steps;
				const paused = saved.state.status === "paused";
				const fromIndex = retry ? saved.state.steps.findIndex((step) => step.status === "failed") : paused ? steps.findIndex((step) => step.id === saved.state.current) : saved.state.stoppedAtStep!;
				const from = steps[fromIndex];
				const stop = stopOf(task);
				const through = stop ? resolveStop(steps, stop) : undefined;
				if (stop && !through) return { ok: false as const, text: "This run has no step for that stopping point. Nothing ran." };
				// A paused or retried run stays within its approved range; a run stopped at a boundary continues to the end unless told where to stop.
				const approvedEnd = (paused || retry) && saved.toStep !== undefined ? steps[typeof saved.toStep === "number" ? saved.toStep - 1 : steps.findIndex((step) => step.id === saved.toStep)]?.id : undefined;
				const end = through?.after ?? approvedEnd ?? steps.at(-1)!.id;
				if (!from || steps.findIndex((step) => step.id === end) < fromIndex) return { ok: false as const, text: `Run ${saved.id} already ran through that point. Nothing ran.` };
				const endName = steps.find((step) => step.id === end)!.name;
				const text = [
					retry ? `Retries run ${saved.id} on the same candidate: ${saved.state.factory.workspace}` : `Continues run ${saved.id} on the same candidate: ${saved.state.factory.workspace}`,
					retry ? `Failed step: ${from.name} (${from.id}). It runs again; a repair that would go back before it does not run.` : `From: ${from.name} (${from.id}).`,
					`Through: ${endName} (${end}).`,
					...(through?.notRun.length ? [`Not run: ${through.notRun.join(", ")}.`, "The result is not verified and is not offered for apply."] : []),
					"Completed steps are not run again. The open project is not changed.",
				].join("\n");
				const fingerprint = JSON.stringify([saved.id, end, saved.state.factory.revision, retry ? "retry" : "continue"]);
				return { ok: true as const, text, fingerprint, saved, from: from.id, end, stopInfo: through, retry };
			};
			return createSession({
				id: sessionId,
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
				tclCheck: request.tclCheck,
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
					if (continuationOf(req.task) || retryOf(req.task)) {
						const next = await continuation(req.task);
						return next.ok ? { ok: true, text: next.text, fingerprint: next.fingerprint } : { ok: false };
					}
					const auto = await prepareAutoFactory(workspace, req.task, { xpr: req.project, ...(req.target ? { target: req.target } : {}), ...(req.findings ? { findings: await checkHandoffFindings(workspace, req.findings) } : {}) });
					return auto.ok ? { ok: true, text: describeAutoFactoryPlan(auto.plan), fingerprint: fingerprintAutoFactory(auto) } : { ok: false, ...((auto.reason === "ambiguous-project" || auto.choice === "target") && auto.candidates ? { candidates: auto.candidates, choice: auto.choice === "target" ? "target" as const : "project" as const } : {}) };
				},
				runWorkflow: async (req, signal, hooks) => {
					let workflow: Workflow | undefined;
					let generated: Record<string, string> | undefined;
					let required: string[] | undefined;
					let software: string[] = [];
					let autoPlan: AutoFactoryPlan | undefined;
					let planText = "";
					let resumed: { saved: NonNullable<ReturnType<typeof readSavedWorkflowRun>>; from: string; end: string; retry: boolean } | undefined;
					let stopInfo: { after: string; name: string; notRun: string[] } | undefined;
					if (!req.workflow.trim() && (continuationOf(req.task) || retryOf(req.task))) {
						// REL3-H3: continue the session's stopped run on its own candidate; completed steps are not run again.
						if (req.fromStep !== undefined || req.toStep !== undefined) return { ok: false, text: "A prepared factory task's stopping point comes from the user's own words and is shown on the plan card. Nothing ran." };
						const next = await continuation(req.task);
						if (!next.ok) return { ok: false, text: next.text };
						if (req.approvedPlan && next.fingerprint !== req.approvedPlan) return { ok: false, text: "The run changed after the plan was approved, so nothing ran. Ask again to see the current plan." };
						workflow = next.saved.workflow;
						resumed = { saved: next.saved, from: next.from, end: next.end, retry: next.retry };
						stopInfo = next.stopInfo;
						planText = `${next.text}\n\n`;
					} else if (!req.workflow.trim()) {
						// REL3-A1: an explicitly requested factory task, prepared from the open project without saved setup files.
						const auto = await prepareAutoFactory(workspace, req.task, { xpr: req.project, ...(req.target ? { target: req.target } : {}), ...(req.findings ? { findings: await checkHandoffFindings(workspace, req.findings) } : {}) });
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
						if (auto.plan.stopAfter) stopInfo = { after: auto.plan.stopAfter, name: auto.plan.stopName!, notRun: auto.plan.notRun! };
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
					// REL3-H2: a continuation is strict: it runs only from the step after the stop, never back into completed work.
					const range = resumed ? { fromStep: resumed.from, toStep: resumed.end } : autoPlan?.stopAfter ? { toStep: autoPlan.stopAfter } : { fromStep: req.fromStep, toStep: req.toStep };
					const task = resumed?.saved.task ?? req.task;
					const run = await workflowRun(prepared, task, workspace, request.server, server, servers, commands, undefined, { ...range, ...(resumed ? { restore: { ...resumed.saved.state, status: "stopped" as const, log: [...resumed.saved.state.log, ...(resumed.retry ? [`Retrying ${prepared.steps.find((step) => step.id === resumed!.from)?.name ?? resumed.from}.`] : [])] }, strict: true } : autoPlan?.stopAfter ? { strict: true } : {}) }, resumed?.saved.id, { ipPins: request.ipPins, compileAfterEdit: request.compileAfterEdit, vivadoLogDigest: request.vivadoLogDigest, errorLibraryHints: request.errorLibraryHints, collectErrorCandidates: request.collectErrorCandidates, askRemote: request.askRemote, escalate: Boolean(request.escalate), hosts }, generated, required, autoPlan);
					const saver = attachWorkflowRunSaver(runsDir, {
						workflow: prepared,
						task,
						folder: workspace,
						server: request.server,
						model: server.model,
						...range,
						session: sessionId,
						...(resumed ? { startedAt: resumed.saved.startedAt } : {}),
					}, run);
					hooks?.onRun?.(run, prepared.steps.map((step) => ({ id: step.id, name: step.name })));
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
							if (resumed) run.resume(resumed.from);
							else run.start();
							check(run.state);
						});
						const lines = [`${planText}Status: ${finalState.status} (round ${finalState.round})`];
						// REL3-H1: a requested stop is reported with what did not run and the run to continue.
						const stoppedAsAsked = Boolean(stopInfo && finalState.status === "stopped" && finalState.stoppedAtStep !== undefined && finalState.factory);
						if (stoppedAsAsked) lines.push(`Stopped after ${stopInfo!.name} (${stopInfo!.after}) as requested.`, `Not run yet: ${stopInfo!.notRun.join(", ")}.`, `Run: ${run.id}`);
						if (finalState.status === "paused" && finalState.factory) lines.push(`Paused before ${prepared.steps.find((step) => step.id === finalState.current)?.name ?? finalState.current} as you asked. Ask to continue to resume run ${run.id} on the same candidate.`);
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
							let applyError: string | undefined;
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
										applyError = (error as Error).message;
										lines.push("", `Apply refused: ${applyError}`);
									}
								}
							}
							const result = describeFactoryResult(finalState, changes, diffs, applied);
							lines.push("", result);
							const ok = finalState.status === "done" || (finalState.status === "stopped" && finalState.stoppedAtStep !== undefined);
							// REL3-A6: the final answer is the recorded result, not a paraphrase (l-oss10 claimed an unapplied change was applied).
							const body = [
								...(stoppedAsAsked ? [`Stopped after ${stopInfo!.name} (${stopInfo!.after}) as requested. Not run yet: ${stopInfo!.notRun.join(", ")}.`] : []),
								...(finalState.status === "paused" ? [`Paused before ${prepared.steps.find((step) => step.id === finalState.current)?.name ?? finalState.current}. Ask to continue to resume it.`] : []),
								...(firstFailure ? [`First failure (${firstFailure.name}):`, ...firstFailure.text.split(/\r?\n/).slice(0, 6)] : []),
								...(software.length ? [`Not complete: the request also needs software changes (${software.join(", ")}), which this route does not make.`] : []),
								...(applyError ? [`Apply refused: ${applyError}`] : []),
								result,
							].join("\n");
							return { ok, text: lines.join("\n"), factoryFinal: { run: run.id, status: finalState.status, verified: Boolean(finalState.verifiedCandidate), applied: Boolean(applied), ...(applyError ? { applyError } : {}), text: body } };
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
				const again = await prepareAutoFactory(workspace, task, { xpr: workflow.vars.xpr, ...(workflow.vars.target ? { target: workflow.vars.target } : {}) });
				// REL3-J: findings belong to the handoff that sent them, never to a later re-run.
				workflow = withoutFindings(workflow);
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
				lintCommand: (commands as CommandConfig & { lint?: string[] }).lint,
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
					const resolved = resolveWorkflowServer(step, defaultServerId, defaultServer, servers, workflow.factory);
					const serverId = resolved.id;
					// REL3-LM1: the run's loaded context belongs to the run's own model. A worker on another model or server
					// reads its own (or uses that profile's configured value), never the parent's.
					const stepServer = resolved.id === defaultServerId && resolved.server.model === defaultServer.model
						? resolved.server
						: await withLoadedContext({ ...resolved.server, contextTokens: servers[resolved.id]?.contextTokens }, options.fetchFn);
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
						...(result.serverFailure ? { stop: "model_server" as const } : {}),
						...(result.reason === "reply_limit" ? { stop: "reply_limit" as const } : {}),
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
