import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, type ChildProcess } from "node:child_process";
import { killTree } from "../../../src/tools/exec.ts";
import { readJsonSafe, safeStoreDir, writeJsonAtomic } from "../../../src/run-store.ts";
import { findBash, readEvalCatalog } from "./dashboard-catalog.ts";
import type { RouteHandler } from "../../../src/server/http.ts";
import { HttpError } from "../../../src/server/responses.ts";
import type { EvalJob, EvalJobRequest } from "./dashboard-types.ts";
import { performanceArgs, performanceSummary } from "./performance.ts";

const EVAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIMIT = 200_000;
const safeId = /^[a-f0-9-]{36}$/;
type Live = { child: ChildProcess; job: EvalJob; stopping: boolean; pendingClose?: number | null; persistedAt: number; stopPromise?: Promise<{ ok: boolean; error?: string }> };

export type EvalDashboardRoute = RouteHandler & { close(): Promise<void> };
export function createEvalDashboardRoutes(options: { root: string; dataDir: string; getEngine: () => { config(): Promise<{ servers: { id: string }[] }> }; spawnFn?: typeof spawn; killTreeFn?: typeof killTree; catalogFn?: typeof readEvalCatalog }): EvalDashboardRoute {
	const store = path.join(options.dataDir, "runs", "eval-jobs");
	const live = new Map<string, Live>();
	function load(): EvalJob[] {
		const storeStat = lstatSync(store, { throwIfNoEntry: false });
		if (!storeStat || !storeStat.isDirectory() || storeStat.isSymbolicLink()) return [];
		const recent = readdirSync(store).filter((id) => safeId.test(id)).map((id) => ({ id, stat: lstatSync(path.join(store, id), { throwIfNoEntry: false }) })).filter((entry) => entry.stat?.isDirectory() && !entry.stat.isSymbolicLink()).map(({ id, stat }) => ({ id, mtime: stat!.mtimeMs })).sort((a, b) => b.mtime - a.mtime).slice(0, 100);
		return recent.flatMap(({ id }) => {
			const dir = safeStoreDir(store, id); if (!dir) return [];
			const file = path.join(dir, "job.json"); const fileStat = lstatSync(file, { throwIfNoEntry: false });
			if (!fileStat?.isFile() || fileStat.isSymbolicLink() || fileStat.size > LIMIT * 6 + 64_000) return [];
			const job = readJsonSafe<EvalJob>(file);
			const artifact = safeStoreDir(dir, "artifact");
			if (!job || job.id !== id || !job.request || !["performance", "rtllm", "cvdp", "project"].includes(job.request.suite) || typeof job.request.server !== "string" || !["raw", "harness", "cheap", "opencode"].includes(job.request.mode) || typeof job.startedAt !== "string" || !Number.isFinite(Date.parse(job.startedAt)) || typeof job.output !== "string" || job.output.length > LIMIT || !["running", "done", "failed", "stopped", "interrupted"].includes(job.status) || typeof job.artifactFolder !== "string" || !artifact || path.resolve(job.artifactFolder) !== artifact || !within(path.resolve(job.artifactFolder), dir)) return [];
			return [job];
		}).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 100);
	}
	function save(job: EvalJob) { const dir = safeStoreDir(store, job.id); if (!dir) throw new Error("Invalid evaluation job folder."); mkdirSync(dir, { recursive: true }); writeJsonAtomic(path.join(dir, "job.json"), job); }
	function finish(item: Live, code: number | null, status?: EvalJob["status"]) {
		if (item.job.status !== "running") return;
		item.job.status = status ?? (code === 0 ? "done" : "failed"); item.job.exitCode = code; item.job.endedAt = new Date().toISOString(); save(item.job); live.delete(item.job.id);
	}
	for (const job of load()) if (job.status === "running") { job.status = "interrupted"; job.endedAt = new Date().toISOString(); job.output = ""; save(job); }
	function within(p: string, base: string) { const rel = path.relative(base, p); return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel)); }
	function executable(suite: EvalJobRequest["suite"], request: EvalJobRequest, id: string): { command: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv } {
		const args = ["--import", "tsx"];
		const env = { ...process.env, AGENT_BENCH_CONFIG_LOCAL: path.join(options.dataDir, "config.local.json"), ...(request.model ? { AGENT_BENCH_MODEL_OVERRIDES: JSON.stringify({ [request.server]: request.model }) } : {}) };
		if (suite === "performance") {
			args.push(path.join(EVAL, "scripts/perf/dashboard.ts"), ...performanceArgs(request.servers ?? [request.server], request.seconds ?? 60, path.join(store, id, "artifact")));
			return { command: process.execPath, args, cwd: options.root, env: { ...env, ELECTRON_RUN_AS_NODE: "1" } };
		}
		if (suite === "rtllm") { args.push(path.join(EVAL, "scripts", "bench", "rtllm.ts"), "--server", request.server, "--mode", request.mode, "--results", path.join(store, id, "results.tsv"), "--output", path.join(store, id, "artifact")); if (request.repeats) args.push("--repeats", String(request.repeats)); if (request.limit) args.push("--limit", String(request.limit)); if (request.seconds) args.push("--seconds", String(request.seconds)); if (request.task) args.push("--task", request.task); if (request.root) args.push("--root", request.root); return { command: process.execPath, args, cwd: options.root, env: { ...env, ELECTRON_RUN_AS_NODE: "1" } }; }
		if (suite === "project") { args.push(path.join(EVAL, "scripts", "project_tasks.ts"), "--server", request.server, "--mode", request.mode, "--output", path.join(store, id, "artifact")); if (request.workflow) args.push("--workflow", request.workflow); if (request.ross) args.push("--ross"); if (request.pyrplSource) args.push("--source", `pyrpl=${request.pyrplSource}`); if (request.zcu208Source) args.push("--source", `zcu208=${request.zcu208Source}`); for (const task of (request.task ?? "").split(",").filter(Boolean)) args.push("--task", task); if (request.repeats) args.push("--repeats", String(request.repeats)); if (request.limit) args.push("--limit", String(request.limit)); if (request.seconds) args.push("--seconds", String(request.seconds)); return { command: process.execPath, args, cwd: options.root, env: { ...env, ELECTRON_RUN_AS_NODE: "1" } }; }
		const script = path.join(EVAL, "scripts", "bench", "cvdp.sh");
		const bash = findBash();
		if (!bash) throw new HttpError(400, "Git Bash is required to run CVDP.");
		const sh = [script, "--server", request.server, "--mode", request.mode]; if (request.dataset) sh.push("--dataset", request.dataset); if (request.root) sh.push("--root", request.root); sh.push("--output", path.join(store, id, "artifact"), "--limit", String(request.limit ?? 1));
		return { command: bash, args: sh, cwd: options.root, env };
	}
	const handler: RouteHandler = async (ctx) => {
		const { request, response, pathname, query, sendJson, readJson, method, record } = ctx;
		if (pathname === "/api/evals/catalog") { method(request, "GET"); sendJson(response, await (options.catalogFn ?? readEvalCatalog)(options.root, query, { configLocalPath: path.join(options.dataDir, "config.local.json") })); return true; }
		if (pathname === "/api/evals/runs") {
			if (request.method === "GET") { sendJson(response, load().map((j) => ({ ...(live.get(j.id)?.job ?? j), output: "" }))); return true; }
			method(request, "POST"); const body = record(await readJson(request));
			if (!["performance", "rtllm", "cvdp", "project"].includes(String(body.suite))) throw new HttpError(400, "Unknown evaluation suite.");
			const suite = body.suite as EvalJobRequest["suite"];
			if (typeof body.server !== "string" || !body.server || !["raw", "harness", "cheap", "opencode"].includes(String(body.mode))) throw new HttpError(400, "Choose a configured server and supported mode.");
			const config = await options.getEngine().config(); if (!config.servers.some((s) => s.id === body.server)) throw new HttpError(400, "Unknown model server.");
			const requestData: EvalJobRequest = { suite, server: body.server, mode: body.mode as EvalJobRequest["mode"] };
			if (body.model !== undefined) {
				if (typeof body.model !== "string" || !body.model.trim() || body.model.length > 500) throw new HttpError(400, "Choose a valid model.");
				requestData.model = body.model.trim();
			}
			if (suite === "performance") {
				if (body.mode !== "raw") throw new HttpError(400, "Performance measurements use raw model requests.");
				const servers = body.servers ?? [body.server];
				if (!Array.isArray(servers) || !servers.length || servers.length > 8 || !servers.every(id => typeof id === "string" && config.servers.some(server => server.id === id))) throw new HttpError(400, "Choose 1–8 configured model servers.");
				requestData.servers = [...new Set(servers as string[])];
			}
			for (const key of ["repeats", "limit", "seconds"] as const) if (body[key] !== undefined) { const max = key === "seconds" ? 3600 : key === "repeats" ? 10 : 25; if (!Number.isInteger(body[key]) || Number(body[key]) < 1 || Number(body[key]) > max) throw new HttpError(400, `${key} must be an integer between 1 and ${max}.`); requestData[key] = Number(body[key]); }
			for (const key of ["task", "dataset", "root", "pyrplSource", "zcu208Source"] as const) if (body[key] !== undefined) { if (typeof body[key] !== "string" || !body[key]) throw new HttpError(400, `Invalid ${key}.`); requestData[key] = body[key] as never; }
			requestData.repeats ??= 1; requestData.limit ??= 1;
			if (suite === "cvdp" && requestData.mode === "cheap") throw new HttpError(400, "CVDP supports raw and harness modes.");
			if (suite === "rtllm" && requestData.mode === "cheap") throw new HttpError(400, "RTLLM supports raw and harness modes.");
			if (suite !== "project" && requestData.mode === "opencode") throw new HttpError(400, "OpenCode mode is only available for project tasks.");
			if (body.workflow !== undefined) {
				if (typeof body.workflow !== "string" || !body.workflow.trim() || body.workflow.length > 500) throw new HttpError(400, "Choose a valid workflow.");
				if (suite !== "project" || requestData.mode !== "harness") throw new HttpError(400, "Workflow selection is only available for project tasks in harness mode.");
				requestData.workflow = body.workflow.trim();
			}
			if (body.ross !== undefined) {
				if (typeof body.ross !== "boolean") throw new HttpError(400, "Invalid ross flag.");
				if (suite !== "project" || requestData.mode !== "opencode") throw new HttpError(400, "AMD Ross is only available for project tasks in OpenCode mode.");
				if (body.ross) requestData.ross = true;
			}
			if (suite === "cvdp" && requestData.repeats !== undefined && requestData.repeats > 1) throw new HttpError(400, "CVDP supports one repeat per job.");
			if (suite === "cvdp" && requestData.seconds !== undefined) throw new HttpError(400, "CVDP uses its runner timeout and does not accept a seconds limit.");
			if (suite === "cvdp") requestData.limit ??= 1;
			if (suite === "project" && requestData.task?.startsWith("pyrpl/") && !requestData.pyrplSource) throw new HttpError(400, "Provide a PyRPL source folder for PyRPL tasks.");
			if (suite === "project" && requestData.task?.startsWith("zcu208/") && !requestData.zcu208Source) throw new HttpError(400, "Provide a private target RFSoC source folder for private target RFSoC tasks.");
			if (requestData.dataset && !existsSync(path.resolve(requestData.dataset))) throw new HttpError(400, "Dataset file does not exist.");
			if (suite === "cvdp" && requestData.dataset && /_commercial(?:_|\.)/i.test(path.basename(requestData.dataset)) && !/_no_commercial/i.test(path.basename(requestData.dataset))) throw new HttpError(400, "Commercial CVDP datasets are not supported.");
			if (suite === "project") for (const source of [requestData.pyrplSource, requestData.zcu208Source]) if (source && !existsSync(path.resolve(source))) throw new HttpError(400, "Project source folder does not exist.");
			if (suite === "rtllm" && requestData.root && !existsSync(path.resolve(requestData.root))) throw new HttpError(400, "RTLLM root does not exist.");
			const catalogQuery = new URLSearchParams();
			if (suite === "rtllm" && requestData.root) catalogQuery.set("rtllmRoot", requestData.root);
			if (suite === "cvdp" && requestData.root) catalogQuery.set("cvdpRoot", requestData.root);
			if (requestData.pyrplSource) catalogQuery.set("pyrplSource", requestData.pyrplSource);
			if (requestData.zcu208Source) catalogQuery.set("zcu208Source", requestData.zcu208Source);
			if (requestData.dataset) catalogQuery.set("cvdpDataset", requestData.dataset);
			if (suite === "cvdp") catalogQuery.set("cvdpMode", requestData.mode);
			const catalog = await (options.catalogFn ?? readEvalCatalog)(options.root, catalogQuery, { configLocalPath: path.join(options.dataDir, "config.local.json") }); const suiteInfo = catalog.suites.find((entry) => entry.id === suite);
			if (!suiteInfo?.ready) throw new HttpError(400, suiteInfo?.issues.join(" ") || "Suite prerequisites are not ready.");
			if (requestData.task && !suiteInfo.tasks.some((task) => task.id === requestData.task)) throw new HttpError(400, "Task is not available for this suite.");
			if (suite === "project" && !requestData.task) requestData.task = suiteInfo.tasks.slice(0, requestData.limit).map((task) => task.id).join(",");
			if (suite === "project" && !requestData.task) throw new HttpError(400, "No runnable project tasks match the selected sources.");
			if ([...live.values()].some((item) => item.job.status === "running")) throw new HttpError(409, "Another evaluation job is already running.");
			if (suite !== "cvdp") requestData.seconds ??= suite === "performance" ? 60 : 120;
			const id = randomUUID(); const folder = path.join(store, id); mkdirSync(folder, { recursive: true });
			const artifactFolder = path.join(folder, "artifact"); mkdirSync(artifactFolder);
			const job: EvalJob = { id, request: requestData, status: "running", startedAt: new Date().toISOString(), output: "", artifactFolder };
			const spec = executable(suite, requestData, id); let child: ChildProcess;
			try { child = (options.spawnFn ?? spawn)(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, shell: false, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] }); }
			catch (error) { throw new HttpError(500, error instanceof Error ? error.message : String(error)); }
			const item: Live = { child, job, stopping: false, persistedAt: Date.now() }; live.set(id, item); save(job);
			const append = (chunk: Buffer | string) => { job.output = (job.output + String(chunk)).slice(-LIMIT); if (Date.now() - item.persistedAt >= 1000) { item.persistedAt = Date.now(); save(job); } };
			child.stdout?.on("data", append); child.stderr?.on("data", append); child.on("error", (err) => { append(`${err.message}\n`); if (item.stopping) item.pendingClose = null; else finish(item, null); }); child.on("close", (code) => { if (item.stopping) item.pendingClose = code; else finish(item, code); });
			sendJson(response, job); return true;
		}
		const match = /^\/api\/evals\/runs\/([^/]+)(?:\/(stop))?$/.exec(pathname); if (!match) return false;
		const id = match[1]!; if (!safeId.test(id)) throw new HttpError(404, "No such run.");
		if (!match[2]) { method(request, "GET"); const job = live.get(id)?.job ?? load().find((j) => j.id === id); if (!job) throw new HttpError(404, "No such run."); const copy = { ...job }; if (job.request.suite === "performance" && job.status !== "running") { const folder = safeStoreDir(store, id); const artifact = folder && safeStoreDir(folder, "artifact"); const file = artifact && path.join(artifact, "results.json"); if (file && lstatSync(file, { throwIfNoEntry: false })?.isFile() && !lstatSync(file).isSymbolicLink() && lstatSync(file).size < 1_000_000) copy.performance = performanceSummary(readJsonSafe(file)); } sendJson(response, copy); return true; }
		method(request, "POST"); await readJson(request, true); const item = live.get(id); if (!item) throw new HttpError(404, "No running job.");
		item.stopPromise ??= (async () => { item.stopping = true; try { return await (options.killTreeFn ?? killTree)(item.child); } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; } })();
		const result = await item.stopPromise; item.stopPromise = undefined;
		if (result.ok) finish(item, null, "stopped");
		else {
			item.job.output = (item.job.output + `\nFailed to stop process tree: ${result.error ?? "unknown error"}`).slice(-LIMIT);
			if (item.pendingClose !== undefined) finish(item, item.pendingClose);
			else { item.stopping = false; save(item.job); }
			sendJson(response, { error: result.error ?? "Failed to stop process tree." }, 500); return true;
		}
		sendJson(response, { ok: true }); return true;
	};
	return Object.assign(handler, { async close() { await Promise.all([...live.values()].map(async (item) => {
			item.stopPromise ??= (async () => { item.stopping = true; try { return await (options.killTreeFn ?? killTree)(item.child); } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; } })();
			const result = await item.stopPromise; item.stopPromise = undefined;
			if (result.ok) finish(item, null, "stopped");
			else { item.job.output = (item.job.output + `\nFailed to stop process tree: ${result.error ?? "unknown error"}`).slice(-LIMIT); if (item.pendingClose !== undefined) finish(item, item.pendingClose); else { item.stopping = false; save(item.job); } }
		})); } });
}
