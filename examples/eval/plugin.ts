import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../src/config.ts";
import type { CoreEngine } from "../../src/engine.ts";
import { safeStoreDir, writeJsonAtomic } from "../../src/run-store.ts";
import type { RouteHandler } from "../../src/server/http.ts";
import { HttpError } from "../../src/server/responses.ts";
import { prepareWorkflowSkills } from "../../src/workflow.ts";
import { attachEvalRunSaver, listSavedEvalRuns, readSavedEvalRun } from "./src/eval-run-store.ts";
import { createEvalRun, evalProblems } from "./src/eval-run.ts";
import type { EvalRunHandle, EvalRunState, StartEvalRequest } from "./src/eval-types.ts";
import { readResults } from "./src/results.ts";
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
			const evalRequest: StartEvalRequest = {
				workflowId: stringField(body.workflowId, "Workflow id"),
				server: stringField(body.server, "Server"),
				...(typeof body.model === "string" && body.model.trim() ? { model: body.model.trim() } : {}),
				problems,
				repeats: body.repeats as number | undefined,
			};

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
				run = createEvalRun(randomUUID(), prepared, evalRequest.problems, evalRequest.repeats ?? 1, {
					runsDir: activeRunsDir,
					server,
					serverId: evalRequest.server,
					commands: config.commands,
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
					repeats: evalRequest.repeats ?? 1,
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
