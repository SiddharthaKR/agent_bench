import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, resolveAgentMcpEntries } from "../../src/config.ts";
import type { AgentFile } from "../../src/agent.ts";
import type { CoreEngine } from "../../src/engine.ts";
import { safeStoreDir, writeJsonAtomic } from "../../src/run-store.ts";
import type { RouteHandler } from "../../src/server/http.ts";
import { HttpError } from "../../src/server/responses.ts";
import { prepareWorkflowSkills } from "../../src/workflow.ts";
import { attachEvalRunSaver, listSavedEvalRuns, readSavedEvalRun } from "./src/eval-run-store.ts";
import { createEvalRun, evalProblems } from "./src/eval-run.ts";
import { comparisonWorkflow } from "./src/eval-variants.ts";
import type { EvalRunHandle, EvalRunState, StartEvalRequest } from "./src/eval-types.ts";
import { readResults } from "./src/results.ts";
import { readProblemFiles } from "./src/problem-files.ts";
import { describeRunSetup } from "./src/run-setup.ts";
import { createEvalDashboardRoutes } from "./src/dashboard-routes.ts";
import { performanceWorkflow } from "./src/performance.ts";
import { globalSkillDirsForAgents } from "../../src/skills.ts";

const EVAL_ROOT = path.dirname(fileURLToPath(import.meta.url));

export function createEvalRouteHandler(options: {
	root: string;
	dataDir: string;
	getEngine: () => CoreEngine;
}): RouteHandler & { close(): void } {
	const evalRuns = new Map<string, EvalRunHandle>();
	const evalMeta = new Map<string, { startedAt: string; getState: () => EvalRunState | undefined; getEndedAt: () => string | undefined; unsubscribe: () => void }>();

	const handler: RouteHandler = async (ctx) => {
		const { request, response, pathname, runsDir, runsDirs, sendJson, readJson, streamEvents, method, record, stringField } = ctx;

		if (pathname === "/api/results") {
			method(request, "GET");
			sendJson(response, runsDirs?.[0] ? await readResults(runsDirs[0]) : []);
			return true;
		}
		if (pathname === "/api/verilog-eval/problems") {
			method(request, "GET");
			try { sendJson(response, evalProblems()); }
			catch (error) { throw new HttpError(400, error instanceof Error ? error.message : String(error)); }
			return true;
		}
		if (pathname === "/api/verilog-eval/runs") {
			if (request.method === "GET") {
				if (!runsDir) { sendJson(response, []); return true; }
				const live = new Map(
					[...evalRuns.entries()].map(([id]) => {
						const meta = evalMeta.get(id);
						return [id, { state: meta?.getState(), startedAt: meta?.startedAt ?? new Date().toISOString(), endedAt: meta?.getEndedAt() }];
					}),
				);
				sendJson(response, listSavedEvalRuns(runsDir, live));
				return true;
			}
			method(request, "POST");
			const body = record(await readJson(request));
			const problems = Array.isArray(body.problems) && body.problems.every((name) => typeof name === "string") ? body.problems as string[] : undefined;
			if (!problems) throw new HttpError(400, "Problems must be a list of names.");
			if (body.repeats !== undefined && typeof body.repeats !== "number") throw new HttpError(400, "Repeats must be a number.");
			if (body.seconds !== undefined && typeof body.seconds !== "number") throw new HttpError(400, "Seconds per problem must be a number.");
			const evalRequest: StartEvalRequest = {
				workflowId: stringField(body.workflowId, "Workflow id"),
				server: stringField(body.server, "Server"),
				...(typeof body.model === "string" && body.model.trim() ? { model: body.model.trim() } : {}),
				problems,
				repeats: body.repeats as number | undefined,
				...(body.seconds !== undefined ? { seconds: body.seconds as number } : {}),
			};
			if (body.comparison !== undefined) {
				const comparison = record(body.comparison);
				const stepId = stringField(comparison.stepId, "Comparison step").trim();
				if (comparison.kind === "skill") {
					evalRequest.comparison = { kind: "skill", stepId, skill: stringField(comparison.skill, "Skill").trim() };
				} else if (comparison.kind === "mcp") {
					evalRequest.comparison = { kind: "mcp", stepId, serverName: stringField(comparison.serverName, "MCP server").trim() };
				} else if (comparison.kind === "rag" || comparison.kind === "memory") {
					const source = stringField(comparison.source, "Reference source").trim();
					const text = stringField(comparison.text, "Reference text").trim();
					if (source.length > 180 || text.length > 12000) throw new HttpError(400, "Use a source label up to 180 characters and reference text up to 12,000 characters.");
					evalRequest.comparison = { kind: comparison.kind, stepId, source, text };
				} else throw new HttpError(400, "Choose a skill, MCP server, RAG excerpt, or memory snapshot to compare.");
			}

			const engine = options.getEngine();
			const config = await loadConfig(options.root, path.join(options.dataDir, "config.local.json"));
			const configuredServer = config.servers[evalRequest.server];
			const server = configuredServer && evalRequest.model ? { ...configuredServer, model: evalRequest.model } : configuredServer;
			if (!server) throw new HttpError(400, `No model server named "${evalRequest.server}" in config.json.`);
			const workflows = await engine.listWorkflows();
			const workflow = workflows.find((item) => item.id === evalRequest.workflowId);
			if (!workflow) throw new HttpError(400, `There is no workflow named "${evalRequest.workflowId}".`);
			const agentsDirs = [...new Set([path.join(options.dataDir, "agents"), path.join(options.root, "agents")])];
			const agentDirOf = async (id: string) => agentsDirs.map(dir => path.join(dir, id)).find(dir => existsSync(path.join(dir, "agent.json"))) ?? path.join(options.root, "agents", id);
			const prepared = await prepareWorkflowSkills(workflow, undefined, agentDirOf, globalSkillDirsForAgents(agentsDirs));
			const activeRunsDir = runsDir ?? path.join(options.dataDir, "runs");

			let run: EvalRunHandle;
			try {
				if (evalRequest.comparison) {
					await prepareWorkflowSkills(comparisonWorkflow(prepared, evalRequest.comparison, "candidate"), undefined, agentDirOf, globalSkillDirsForAgents(agentsDirs));
					if (evalRequest.comparison.kind === "mcp") {
						const { stepId, serverName } = evalRequest.comparison;
						const step = prepared.steps.find((item) => item.id === stepId);
						if (step?.type !== "agent") throw new Error("Choose an agent step for MCP comparison.");
						const profile = JSON.parse(await readFile(path.join(await agentDirOf(step.agent), "agent.json"), "utf8")) as AgentFile;
						const attached = resolveAgentMcpEntries(profile.mcp, config.mcpServers).servers;
						if (!attached.some((server) => server.enabled && server.name === serverName)) throw new Error("Choose an enabled MCP server attached to the agent.");
					}
				}
				const setupOf = (wf: typeof prepared) => describeRunSetup({ workflow: wf, serverId: evalRequest.server, server, repeats: evalRequest.repeats ?? 1, seconds: evalRequest.seconds, agentDirOf, globalSkillDirs: globalSkillDirsForAgents(agentsDirs), mcpLibrary: config.mcpServers });
				const setup = await setupOf(prepared);
				const variantSetups = evalRequest.comparison
					? { baseline: (await setupOf(comparisonWorkflow(prepared, evalRequest.comparison, "baseline"))).steps, candidate: (await setupOf(comparisonWorkflow(prepared, evalRequest.comparison, "candidate"))).steps }
					: undefined;
				run = createEvalRun(randomUUID(), prepared, evalRequest.problems, evalRequest.repeats ?? 1, {
					setup: variantSetups ? { ...setup, comparison: evalRequest.comparison, variants: variantSetups } : setup,
					runsDir: activeRunsDir,
					server,
					serverId: evalRequest.server,
					commands: config.commands,
					comparison: evalRequest.comparison,
					seconds: evalRequest.seconds,
					makeRun: async (workspace, wired, task, runSpecial) =>
						engine.createSpecialWorkflowRun({ workflow: wired, folder: workspace, server: evalRequest.server, model: evalRequest.model, task }, runSpecial),
				});
			} catch (error) {
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}

			evalRuns.set(run.id, run);
			if (runsDir) {
				const saver = attachEvalRunSaver(runsDir, {
					workflowId: evalRequest.workflowId,
					workflowName: workflow.name || evalRequest.workflowId,
					server: evalRequest.server,
					model: server.model,
					repeats: evalRequest.repeats ?? 1,
					...(evalRequest.seconds !== undefined ? { secondsPerProblem: evalRequest.seconds } : {}),
				}, run);
				evalMeta.set(run.id, saver);
			}
			run.start();
			sendJson(response, { id: run.id });
			return true;
		}
		const evalSavedRoute = /^\/api\/verilog-eval\/runs\/([^/]+)$/.exec(pathname);
		if (evalSavedRoute) {
			const id = evalSavedRoute[1]!;
			if (request.method === "GET") {
				const meta = evalMeta.get(id);
				const live = evalRuns.has(id) ? { state: meta?.getState(), startedAt: meta?.startedAt ?? new Date().toISOString(), endedAt: meta?.getEndedAt() } : undefined;
				const saved = runsDir ? readSavedEvalRun(runsDir, id, live) : null;
				if (!saved) throw new HttpError(404, "No such run.");
				sendJson(response, saved);
				return true;
			}
			method(request, "DELETE");
			await readJson(request, true);
			const meta = evalMeta.get(id);
			if (evalRuns.has(id) && meta?.getState()?.status === "running") throw new HttpError(409, "Stop this run before deleting it.");
			const dir = runsDir ? safeStoreDir(path.join(runsDir, "eval-runs"), id) : null;
			if (!dir || !lstatSync(path.join(dir, "run.json"), { throwIfNoEntry: false })?.isFile()) {
				if (!evalRuns.has(id)) throw new HttpError(404, "No such run.");
			}
			if (dir) rmSync(dir, { recursive: true, force: true });
			meta?.unsubscribe();
			evalMeta.delete(id);
			evalRuns.delete(id);
			sendJson(response, { ok: true });
			return true;
		}
		const filesRoute = /^\/api\/verilog-eval\/runs\/([^/]+)\/files$/.exec(pathname);
		if (filesRoute) {
			method(request, "GET");
			const id = filesRoute[1]!;
			const key = new URL(request.url ?? "", "http://localhost").searchParams.get("problem") ?? "";
			const run = evalRuns.get(id);
			const liveState = run ? [...run.events].reverse().find((event) => event.type === "eval")?.state : undefined;
			const state = liveState ?? (runsDir ? readSavedEvalRun(runsDir, id)?.state : undefined);
			if (!state) throw new HttpError(404, "No such run.");
			const problem = state.problems.find((item) => item.key === key);
			if (!problem?.workspace) throw new HttpError(404, "That problem has not started yet.");
			const base = path.dirname(path.resolve(problem.workspace));
			const inside = (root: string) => { const relative = path.relative(path.resolve(root), base); return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative); };
			if (!inside(state.folder)) throw new HttpError(400, "That problem folder is outside its run.");
			sendJson(response, readProblemFiles(base, state.judges));
			return true;
		}
		const evalRoute = /^\/api\/verilog-eval\/runs\/([^/]+)\/(events|stop)$/.exec(pathname);
		if (evalRoute) {
			const [, id, action] = evalRoute;
			method(request, action === "events" ? "GET" : "POST");
			const run = evalRuns.get(id!);
			if (!run) throw new HttpError(404, "No such run.");
			if (action === "events") { streamEvents(response, run); return true; }
			await readJson(request, true);
			run.stop();
			sendJson(response, { ok: true });
			return true;
		}
		return false;
	};
	return Object.assign(handler, { close() {
		for (const run of evalRuns.values()) run.stop();
		for (const meta of evalMeta.values()) meta.unsubscribe();
	} });
}

export function registerEval(options: {
	root: string;
	dataDir: string;
	extraWorkflowDirs: string[];
	extraRoutes: RouteHandler[];
	getEngine: () => CoreEngine;
}): () => Promise<void> {
	options.extraWorkflowDirs.push(path.join(EVAL_ROOT, "workflows"));
	const generated = path.join(options.dataDir, "runs", "eval-workflows");
	mkdirSync(generated, { recursive: true });
	writeJsonAtomic(path.join(generated, "model-hardware.json"), performanceWorkflow(options.root, options.dataDir));
	options.extraWorkflowDirs.push(generated);
	const verilog = createEvalRouteHandler(options);
	const dashboard = createEvalDashboardRoutes(options);
	options.extraRoutes.push(verilog, dashboard);
	return async () => { verilog.close(); await dashboard.close(); };
}
