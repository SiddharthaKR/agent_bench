import { AgentStoreError, createAgent, deleteAgent, listAgentDetails, readAgentDetail, readAgentSkill, saveAgent, saveAgentSkill, writableAgentDir } from "../agent-store.ts";
import { loadConnectors, loadMcpLibrary, loadSearxngSettings, loadWebFetchProxy, saveSearxngUrl, saveWebFetchProxy, readAgentMcpEnv, sanitizeMcpLibrary, saveMcpLibraryServer } from "../config.ts";
import { parseMcpJson, testMcpConnection } from "../mcp.ts";
import { discoverSkillsFromGit, discoverSkillsFromPath, importSkills, type SkillCandidate } from "../skill-import.ts";
import { saveLearnedSkill } from "../skill-learn.ts";
import type { AgentUpdate } from "../shared/agents.ts";
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { attachWorkflowRunSaver, listSavedWorkflowRuns, readSavedWorkflowRun, safeStoreDir, writeJsonAtomic } from "../run-store.ts";
import { addObservation, factoryMetrics, observations } from "../factory/observations.ts";
import type { ResumableSession, SessionSnapshot } from "../session.ts";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Engine, Session, WorkflowRun } from "../shared/engine.ts";
import { REASONING_EFFORTS, type CreateSessionRequest, type ReasoningEffort, type RunWorkflowRequest, type Workflow } from "../shared/api.ts";
import { projectFolder, readRawFile, readTree, readText, searchFiles, writeText, serveStatic, filePath, createEntry, renameEntry, deleteEntry } from "./files.ts";
import { savePlotPng } from "./plot-export.ts";
import { changedFilesWithStats, currentBranch, fileDiff, isRepo } from "../git.ts";
import { collectTryBothChanges, createTryBothRun, discardTryBoth, keepTryBoth, type TryBothRun } from "../try-both.ts";
import { killTree, spawnShell } from "../tools/exec.ts";
import { benchEnv, createPtyManager, PtyError, type PtyFactory } from "../pty.ts";
import { booleanField, HttpError, readJson, record, sendJson, stringField } from "./responses.ts";
import { streamEvents } from "./sse.ts";
import { streamTreeChanges } from "./tree-watch.ts";
import { listTraces, readTrace } from "../traces.ts";
import type { TraceInfo } from "../shared/trace.ts";
import { wavePage } from "../wave/tools.ts";
import { findGtkWave, openGtkWave } from "./gtkwave.ts";
import { findWireshark, openWireshark, resolveLocalPcap } from "./wireshark.ts";
import { loadCloudSettings, loadConfig, saveCloudSettings, saveKnowledgeEmbedding } from "../config.ts";
import { DEFAULT_REDACTION_KINDS, normalizeRedactionConfig, type CloudSettings } from "../shared/cloud.ts";
import { regmapTool } from "../regmap/generate.ts";
import { realExec } from "../tools/exec.ts";
import { installPreset, templates } from "../command-presets.ts";
import { loadProjectConfig, projectTemplateJson, upsertProjectCommand } from "../project.ts";
import { buildRepoMap } from "../repo-map.ts";
import { applyStarter, detectStarter, isStarterId, listStarters } from "../starters/index.ts";
import { archiveNotes, readNotes, writeNotes } from "../notes.ts";
import { formatSessionTranscript } from "../context.ts";
import { checkKnowledgeName, deleteKnowledge, embedKnowledge, isPdf, KNOWLEDGE_PDF_MAX_BYTES, KnowledgeError, knowledgeDir, knowledgeEmbedStatus, listKnowledge, readKnowledge, saveKnowledge, saveKnowledgePdf, searchKnowledgeDetailed, setKnowledgeAgents } from "../knowledge/library.ts";
import { embedSetupOf } from "../knowledge/embeddings.ts";
import { autoChooseEmbedding } from "../knowledge/auto-embed.ts";
import { allServerModels } from "../knowledge/embed-models.ts";

export interface RouteContext {
	request: IncomingMessage;
	response: ServerResponse;
	pathname: string;
	query: URLSearchParams;
	runsDir: string | undefined;
	runsDirs: string[] | undefined;
	sendJson: typeof sendJson;
	readJson: typeof readJson;
	streamEvents: typeof streamEvents;
	method: (request: IncomingMessage, expected: string) => void;
	record: typeof record;
	stringField: typeof stringField;
}

export type RouteHandler = (context: RouteContext) => Promise<boolean> | boolean;

export interface ServerOptions {
	/** Root folder holding config.json. Optional. */
	root?: string;
	/** Folder holding the built browser app (index.html, assets). Optional. */
	webDir?: string;
	runsDirs?: string[];
	agentsDir?: string;
	agentsDirs?: string[];
	allowedHosts?: string[];
	configLocalPath?: string;
	ptyFactory?: PtyFactory;
	killTree?: typeof killTree;
	stopGraceMs?: number;
	/** Optional route handlers registered by example plug-ins. */
	extraRoutes?: RouteHandler[];
}

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const workflowId = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function allowedAuthority(authority: string | undefined, hosts: Set<string>): boolean {
	const match = authority?.match(/^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::[0-9]+)?$/i);
	if (!match || !hosts.has(match[1]!.toLowerCase())) return false;
	try { return hosts.has(new URL(`http://${authority}`).hostname); }
	catch { return false; }
}

function checkSafety(request: IncomingMessage, hosts: Set<string>): void {
	if (!allowedAuthority(request.headers.host, hosts)) throw new HttpError(403, "Requests from other hosts are not allowed.");
	const origin = request.headers.origin;
	if (origin !== undefined) {
		try {
			const url = new URL(origin);
			if ((url.protocol === "http:" || url.protocol === "https:") && allowedAuthority(url.host, hosts) && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return;
		} catch { /* Invalid origins are rejected below. */ }
		throw new HttpError(403, "Requests from other sites are not allowed.");
	}
}

function method(request: IncomingMessage, expected: string): void {
	if (request.method !== expected) throw new HttpError(405, "Method not allowed.");
}

function validWorkflowId(id: string): void {
	if (!workflowId.test(id)) throw new HttpError(400, "Invalid workflow id.");
}

export function createAppServer(engine: Engine, options: ServerOptions = {}): Server {
	const hosts = new Set([...localHosts, ...(options.allowedHosts ?? []).map((host) => host.toLowerCase())]);
	type Info = CreateSessionRequest & { id: string; title: string; createdAt: string; updatedAt: string; titled: boolean; mode?: "act" | "plan"; tryBoth?: { run: string; side: "a" | "b"; outcome?: "kept" | "discarded" } };
	type Live = { info: Info; session: Session; unsubscribe?: () => void };
	const sessions = new Map<string, Live>();
	const opening = new Map<string, Promise<Live>>();
	const store = options.runsDirs?.[0] && path.resolve(options.runsDirs[0], "sessions");
	function directory(id: string) {
		if (!store || !/^[a-z0-9_-]+$/i.test(id)) throw new HttpError(404, "No such session.");
		const dir = path.join(store, id);
		for (const folder of [store, dir]) {
			if (lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) throw new HttpError(400, "Invalid session folder.");
		}
		return dir;
	}
	function readSaved<T>(id: string, name: string): T {
		const file = path.join(directory(id), name);
		if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new HttpError(404, "No such session.");
		return JSON.parse(readFileSync(file, "utf8")) as T;
	}
	function save(id: string, name: string, value: unknown) {
		if (!store) return;
		writeJsonAtomic(path.join(directory(id), name), value);
	}
	function touch(info: Info) {
		info.updatedAt = new Date().toISOString();
		save(info.id, "session.json", info);
	}
	function attach(info: Info, session: Session) {
		const live: Live = { info, session };
		const resumable = session as Partial<ResumableSession>;
		if (store && resumable.snapshot) {
			const checkpoint = () => {
				save(info.id, "state.json", resumable.snapshot!());
				touch(info);
			};
			checkpoint();
			resumable.onHistoryChange = checkpoint;
			const off = session.subscribe((event) => {
				if (event.type === "usage") {
					if (event.server) info.server = event.server;
					if (event.model) info.model = event.model;
				}
				if (event.type !== "stream") checkpoint();
			});
			live.unsubscribe = () => { off(); resumable.onHistoryChange = undefined; };
		}
		sessions.set(info.id, live);
		return live;
	}
	/** Saves a new session's record and starts checkpointing it; used by chats and by both sides of a try-both run. */
	function register(request: CreateSessionRequest, session: Session, extra: Partial<Info> = {}) {
		const now = new Date().toISOString();
		const info: Info = { ...request, mode: "act", id: session.id, title: "New session", createdAt: now, updatedAt: now, titled: false, ...extra };
		if (store) mkdirSync(directory(info.id), { recursive: true });
		touch(info);
		return attach(info, session);
	}
	/** Records which side of a try-both run was kept (the other, or both when nothing was kept, is discarded). */
	function markTryBoth(run: TryBothRun, kept: "a" | "b" | undefined) {
		for (const [side, session] of [["a", run.sessionA], ["b", run.sessionB]] as const) {
			const info = sessions.get(session.id)?.info;
			if (!info?.tryBoth) continue;
			info.tryBoth.outcome = side === kept ? "kept" : "discarded";
			touch(info);
		}
	}
	async function openSession(id: string) {
		const live = sessions.get(id);
		if (live) return live;
		const pending = opening.get(id);
		if (pending) return pending;
		const info = readSaved<Info>(id, "session.json");
		if (info.id !== id) throw new HttpError(400, "Invalid saved session.");
		const snapshot = readSaved<SessionSnapshot>(id, "state.json");
		const promise = engine.createSession(info).then((session) => {
			(session as ResumableSession).restore(snapshot);
			return attach(info, session);
		});
		opening.set(id, promise);
		try { return await promise; }
		finally { opening.delete(id); }
	}
	async function getSessionSummary(id: string): Promise<{ title: string; summary: string }> {
		const live = sessions.get(id);
		const info = live?.info ?? readSaved<Info>(id, "session.json");
		if (info.id !== id) throw new HttpError(400, "Invalid saved session.");
		if (store) {
			try {
				const cached = readSaved<{ updatedAt: string; summary: string }>(id, "summary.json");
				if (cached.updatedAt === info.updatedAt && typeof cached.summary === "string") {
					return { title: info.title, summary: cached.summary };
				}
			} catch {
				// No cached summary yet.
			}
		}
		const events = live?.session.events ?? readSaved<SessionSnapshot>(id, "state.json").events;
		const transcript = formatSessionTranscript(events);
		if (!transcript.trim()) {
			return { title: info.title, summary: "No conversation yet." };
		}
		if (!engine.summarizeSession) throw new HttpError(501, "Session summary is not available.");
		let summary: string;
		try {
			summary = await engine.summarizeSession(info.server, transcript);
		} catch (error) {
			throw new HttpError(502, error instanceof Error ? error.message : String(error));
		}
		save(id, "summary.json", { updatedAt: info.updatedAt, summary });
		return { title: info.title, summary };
	}
	const runsDir = options.runsDirs?.[0] ? path.resolve(options.runsDirs[0]) : undefined;
	const runs = new Map<string, WorkflowRun>();
	const runMeta = new Map<string, { startedAt: string; getEndedAt: () => string | undefined; unsubscribe: () => void }>();
	const tryBothRuns = new Map<string, TryBothRun>();
	const skillPreviews = new Map<string, SkillCandidate[]>();
	// The app's own address is read when a terminal opens, because the port is only known after listen().
	const ptyManager = createPtyManager({
		ptyFactory: options.ptyFactory,
		extraEnv: () => {
			const address = server.address();
			const url = address && typeof address !== "string" ? `http://127.0.0.1:${address.port}` : undefined;
			return benchEnv(process.env, options.root && path.join(options.root, "bin"), url);
		},
	});
	type TerminalEvent = { type: "data"; stream: "stdout" | "stderr"; text: string } | { type: "exit"; code: number | null };
	type TerminalRun = { events: TerminalEvent[]; subscribe: (fn: (event: TerminalEvent) => void) => () => void; stop: () => Promise<{ ok: boolean; error?: string }> };
	// shortcut: finished terminal runs stay in memory until the server restarts; add cleanup if long-running servers grow too big.
	const terminals = new Map<string, TerminalRun>();
	function startTerminalRun(folder: string, command: string): string {
		const id = randomUUID();
		const child = spawnShell(command, folder);
		const listeners = new Set<(event: TerminalEvent) => void>();
		const events: TerminalEvent[] = [];
		let lineCount = 0;
		const push = (event: TerminalEvent) => {
			events.push(event);
			if (event.type === "data") {
				lineCount += event.text.split("\n").length - 1;
				while (lineCount > 2000 && events.length > 1) {
					const first = events.shift()!;
					if (first.type === "data") lineCount -= first.text.split("\n").length - 1;
				}
			}
			for (const listener of listeners) listener(event);
		};
		let exited = false;
		const exitWaiters: Array<() => void> = [];
		const emitExit = (code: number | null) => {
			if (exited) return;
			exited = true;
			push({ type: "exit", code });
			while (exitWaiters.length) exitWaiters.pop()!();
		};
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (text: string) => push({ type: "data", stream: "stdout", text }));
		child.stderr.on("data", (text: string) => push({ type: "data", stream: "stderr", text }));
		child.on("error", (err) => {
			push({ type: "data", stream: "stderr", text: String(err.message) + "\n" });
			emitExit(null);
		});
		child.on("close", (code) => emitExit(code));
		terminals.set(id, {
			events,
			subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
			async stop() {
				if (exited) return { ok: true };
				const res = await (options.killTree ?? killTree)(child);
				if (!exited) {
					await new Promise<void>((resolve) => {
						const timer = setTimeout(resolve, options.stopGraceMs ?? 2000);
						exitWaiters.push(() => { clearTimeout(timer); resolve(); });
					});
				}
				if (!res.ok || !exited) {
					const reason = res.error ?? "Process did not exit after stop.";
					push({ type: "data", stream: "stderr", text: `Failed to stop process tree: ${reason}\n` });
					if (!exited) {
						child.stdout.destroy();
						child.stderr.destroy();
						emitExit(null);
					}
					return { ok: false, error: reason };
				}
				return { ok: true };
			},
		});
		return id;
	}
	async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
		checkSafety(request, hosts);
		const rawUrl = request.url ?? "/";
		let pathname: string;
		try { pathname = decodeURIComponent(rawUrl.split("?")[0] ?? "/"); }
		catch { throw new HttpError(400, "Invalid URL."); }
		const query = new URL(rawUrl, "http://localhost").searchParams;
		if (options.extraRoutes?.length) {
			const ctx: RouteContext = {
				request,
				response,
				pathname,
				query,
				runsDir,
				runsDirs: options.runsDirs,
				sendJson,
				readJson,
				streamEvents,
				method,
				record,
				stringField,
			};
			for (const handler of options.extraRoutes) {
				if (await handler(ctx)) return;
			}
		}
		if (pathname === "/api/agents" || /^\/api\/agents\/[^/]+$/.test(pathname)) {
			const id = pathname === "/api/agents" ? undefined : pathname.slice("/api/agents/".length);
			if (id === undefined) {
				if (request.method !== "GET" && request.method !== "POST") throw new HttpError(405, "Method not allowed.");
			} else if (!["GET", "PUT", "DELETE"].includes(request.method ?? "")) throw new HttpError(405, "Method not allowed.");
			const agentsDirs = options.agentsDirs ?? (options.agentsDir ? [options.agentsDir] : undefined);
			if (!agentsDirs?.length) throw new HttpError(500, "Agents folder is not configured.");
			try {
				const mcpLibrary = await loadMcpLibrary(options.root, options.configLocalPath);
				const connectors = await loadConnectors(options.root, options.configLocalPath);
				const folderParam = query.get("folder");
				const projectTools = folderParam
					? (await loadProjectConfig(await projectFolder(folderParam))).config.commands
						.filter((cmd) => cmd.agentTool)
						.map((cmd) => ({ name: cmd.name, summary: `Runs the project's ${cmd.label} command: ${cmd.run}.` }))
					: undefined;
				const storeOptions = { mcpLibrary, connectors, ...(projectTools ? { projectTools } : {}) };
				if (id === undefined) {
					if (request.method === "GET") return sendJson(response, await listAgentDetails(agentsDirs, storeOptions));
					const body = record(await readJson(request));
					return sendJson(response, await createAgent(agentsDirs, stringField(body.id, "Id"), stringField(body.name, "Name")));
				}
				if (request.method === "GET") return sendJson(response, await readAgentDetail(agentsDirs, id, storeOptions));
				if (request.method === "PUT") return sendJson(response, await saveAgent(agentsDirs, id, record(await readJson(request)) as unknown as AgentUpdate, options.configLocalPath, storeOptions));
				await readJson(request, true);
				await deleteAgent(agentsDirs, id);
				return sendJson(response, { ok: true });
			} catch (error) {
				if (error instanceof AgentStoreError) throw new HttpError(error.status, error.message);
				throw error;
			}
		}
		const agentSkillRoute = /^\/api\/agents\/([^/]+)\/skills\/(preview|import|learned|[^/]+)$/.exec(pathname);
		if (agentSkillRoute) {
			const [, agentId, action] = agentSkillRoute;
			const agentsDirs = options.agentsDirs ?? (options.agentsDir ? [options.agentsDir] : undefined);
			if (!agentsDirs?.length) throw new HttpError(500, "Agents folder is not configured.");
			try {
				if (action === "preview") {
					method(request, "POST");
					const body = record(await readJson(request));
					const sourceType = stringField(body.sourceType, "Source type");
					const source = stringField(body.source, "Source");
					const agentDir = await writableAgentDir(agentsDirs, agentId!);
					const candidates = sourceType === "git"
						? (await discoverSkillsFromGit(source, agentDir)).candidates
						: await discoverSkillsFromPath(source, agentDir);
					const previewId = randomUUID();
					skillPreviews.set(previewId, candidates);
					return sendJson(response, {
						previewId,
						candidates: candidates.map((c, index) => ({
							index,
							name: c.name,
							suggestedName: c.suggestedName,
							nameValid: c.nameValid,
							description: c.description,
							bodyChars: c.bodyChars,
							supportingCount: c.supportingFiles.length,
							supportingBytes: c.supportingBytes,
							hasConflict: c.hasConflict,
							error: c.error,
						})),
					});
				}
				if (action === "import") {
					method(request, "POST");
					const body = record(await readJson(request));
					const previewId = stringField(body.previewId, "Preview id");
					const candidates = skillPreviews.get(previewId);
					if (!candidates) throw new HttpError(404, "Skill preview expired.");
					if (!Array.isArray(body.selections)) throw new HttpError(400, "Selections must be a list.");
					const agentDir = await writableAgentDir(agentsDirs, agentId!);
					const selections = body.selections.map((s) => {
						const item = record(s);
						const idx = Number(item.index);
						const candidate = candidates[idx];
						if (!candidate) throw new HttpError(400, "Invalid skill selection.");
						return {
							candidate,
							name: stringField(item.name, "Skill name"),
							conflict: item.conflict === "replace" ? "replace" as const : undefined,
						};
					});
					const result = await importSkills(agentDir, selections);
					skillPreviews.delete(previewId);
					return sendJson(response, result);
				}
				if (action === "learned") {
					method(request, "POST");
					const body = record(await readJson(request));
					const agentDir = await writableAgentDir(agentsDirs, agentId!);
					await saveLearnedSkill(agentDir, {
						name: stringField(body.name, "Skill name"),
						description: stringField(body.description, "Description"),
						text: stringField(body.text, "Text"),
					});
					return sendJson(response, { ok: true });
				}
				if (request.method === "GET") return sendJson(response, await readAgentSkill(agentsDirs, agentId!, action!));
				method(request, "PUT");
				const body = record(await readJson(request));
				return sendJson(response, await saveAgentSkill(agentsDirs, agentId!, action!, {
					description: stringField(body.description, "Description"),
					always: booleanField(body.always, "Always"),
					text: stringField(body.text, "Text"),
				}));
			} catch (error) {
				if (error instanceof AgentStoreError) throw new HttpError(error.status, error.message);
				if (error instanceof HttpError) throw error;
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}
		}
		const agentMcpRoute = /^\/api\/agents\/([^/]+)\/mcp\/(parse|test)$/.exec(pathname);
		if (agentMcpRoute) {
			const [, agentId, action] = agentMcpRoute;
			method(request, "POST");
			const body = record(await readJson(request));
			if (action === "parse") {
				try { return sendJson(response, parseMcpJson(stringField(body.text, "JSON text"))); }
				catch (error) { throw new HttpError(400, error instanceof Error ? error.message : String(error)); }
			}
			const agentsDirs = options.agentsDirs ?? (options.agentsDir ? [options.agentsDir] : undefined);
			if (!agentsDirs?.length) throw new HttpError(500, "Agents folder is not configured.");
			const name = stringField(body.name, "Name");
			const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined;
			if (body.url !== undefined && typeof body.url !== "string") throw new HttpError(400, "MCP server address must start with http:// or https://.");
			const command = url ? (typeof body.command === "string" ? body.command : "") : stringField(body.command, "Command");
			const args = Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === "string") : [];
			const libEnv = (await loadMcpLibrary(options.root, options.configLocalPath)).find((s) => s.name === name)?.env;
			const localEnv = options.configLocalPath ? (await readAgentMcpEnv(options.configLocalPath, agentId!))[name] : undefined;
			const bodyEnv = body.env && typeof body.env === "object" && !Array.isArray(body.env) ? body.env as Record<string, string> : undefined;
			try {
				return sendJson(response, await testMcpConnection({
					name,
					command,
					args,
					...(url ? { url } : {}),
					env: { ...libEnv, ...localEnv, ...bodyEnv },
					enabled: true,
				}));
			} catch (error) {
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}
		}
		if (pathname === "/api/traces") {
			method(request, "GET");
			const traces = new Map<string, TraceInfo>();
			for (const dir of options.runsDirs ?? []) {
				for (const info of await listTraces(dir)) if (!traces.has(info.id)) traces.set(info.id, info);
			}
			return sendJson(response, [...traces.values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.id.localeCompare(a.id)).slice(0, 200));
		}
		const traceRoute = /^\/api\/traces\/([^/]+)$/.exec(pathname);
		if (traceRoute) {
			method(request, "GET");
			for (const dir of options.runsDirs ?? []) {
				const detail = await readTrace(dir, traceRoute[1]!);
				if (detail) return sendJson(response, detail);
			}
			throw new HttpError(404, "No such trace.");
		}
		// The knowledge library shared by all agents (knowledge_search). Documents are plain text beside config.local.json.
		if (pathname === "/api/knowledge" || pathname === "/api/knowledge/search" || pathname.startsWith("/api/knowledge/")) {
			if (!options.root && !options.configLocalPath) throw new HttpError(500, "The knowledge library folder is not configured.");
			const dir = knowledgeDir(options.root ?? "", options.configLocalPath);
			const embedSetup = async () => embedSetupOf((await loadConnectors(options.root, options.configLocalPath))?.library?.embed);
			// Embedding runs in the background after a change; the card polls the status. Failures show in the status.
			const embedInBackground = async () => { const setup = await embedSetup(); if (setup) void embedKnowledge(dir, setup).catch(() => {}); };
			const settings = async () => {
				const config = options.root ? await loadConfig(options.root, options.configLocalPath).catch(() => undefined) : undefined;
				const saved = config?.connectors?.library?.embed;
				const setup = embedSetupOf(saved);
				return {
					server: saved?.server ?? "", model: saved?.model ?? "",
					servers: Object.keys(config?.servers ?? {}),
					status: setup ? await knowledgeEmbedStatus(dir, setup) : null,
				};
			};
			try {
				if (pathname === "/api/knowledge") { method(request, "GET"); return sendJson(response, await listKnowledge(dir)); }
				if (pathname === "/api/knowledge/search") {
					method(request, "GET");
					const setup = await embedSetup();
					// agent: search as that agent would, leaving out documents tagged for other agents.
					const agent = query.get("agent")?.trim() || undefined;
					return sendJson(response, await searchKnowledgeDetailed(dir, query.get("q") ?? "", 5, { agent, ...(setup ? { embed: setup } : {}) }));
				}
				if (pathname === "/api/knowledge/agents") {
					// Which agents search a document; an empty list means every agent.
					method(request, "PUT");
					const body = record(await readJson(request));
					if (typeof body.name !== "string" || !Array.isArray(body.agents) || body.agents.some((a) => typeof a !== "string")) throw new HttpError(400, "Give a document name and a list of agents.");
					return sendJson(response, { name: body.name, agents: await setKnowledgeAgents(dir, body.name, body.agents as string[]) });
				}
				if (pathname === "/api/knowledge/models") {
					method(request, "GET");
					const config = options.root ? await loadConfig(options.root, options.configLocalPath) : undefined;
					return sendJson(response, { servers: await allServerModels(config?.servers ?? {}) });
				}
				if (pathname === "/api/knowledge/settings") {
					// No choice saved yet: take the first embedding model a configured server offers (at most once a minute).
					if (request.method === "GET" && options.root && options.configLocalPath && await autoChooseEmbedding(options.root, options.configLocalPath).catch(() => undefined)) await embedInBackground();
					if (request.method !== "GET") {
						method(request, "PUT");
						if (!options.configLocalPath) throw new HttpError(500, "Local settings path is missing.");
						const body = record(await readJson(request));
						if (Object.keys(body).some((key) => key !== "server" && key !== "model")) throw new HttpError(400, "Unknown knowledge setting.");
						const server = typeof body.server === "string" ? body.server.trim() : "";
						const model = typeof body.model === "string" ? body.model.trim() : "";
						const known = (await settings()).servers;
						if (server && !known.includes(server)) throw new HttpError(400, `No model server named "${server}" in config.json.`);
						if (server && !model) throw new HttpError(400, "Choose an embedding model, or turn embedding search off.");
						await saveKnowledgeEmbedding(options.configLocalPath, server, model);
						await embedInBackground();
					}
					return sendJson(response, await settings());
				}
				if (pathname === "/api/knowledge/embed") {
					method(request, "POST");
					const setup = await embedSetup();
					if (!setup) throw new HttpError(400, "Choose an embedding model first.");
					void embedKnowledge(dir, setup).catch(() => {});
					return sendJson(response, await settings());
				}
				const name = decodeURIComponent(pathname.slice("/api/knowledge/".length));
				if (request.method === "GET") return sendJson(response, { name: checkKnowledgeName(name), text: await readKnowledge(dir, name) });
				if (request.method === "PUT") {
					let saved;
					if (isPdf(name) && String(request.headers["content-type"] ?? "").startsWith("application/pdf")) {
						saved = await saveKnowledgePdf(dir, name, await readRawBody(request, KNOWLEDGE_PDF_MAX_BYTES, `"${name}" is larger than 20 MB. Split it into smaller documents.`));
					} else {
						const body = record(await readJson(request));
						if (typeof body.text !== "string") throw new HttpError(400, "Document text is missing.");
						saved = await saveKnowledge(dir, name, body.text);
					}
					await embedInBackground();
					return sendJson(response, saved);
				}
				method(request, "DELETE");
				await deleteKnowledge(dir, name);
				await embedInBackground();
				return sendJson(response, { deleted: name });
			} catch (error) {
				if (error instanceof KnowledgeError) throw new HttpError(400, error.message);
				throw error;
			}
		}
		if (pathname === "/api/mcp-servers") {
			if (request.method === "GET") {
				const servers = await loadMcpLibrary(options.root, options.configLocalPath);
				return sendJson(response, sanitizeMcpLibrary(servers));
			}
			method(request, "POST");
			if (!options.configLocalPath) throw new HttpError(500, "config.local.json path is not configured.");
			const body = record(await readJson(request));
			const name = stringField(body.name, "Name");
			const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined;
			if (body.url !== undefined && typeof body.url !== "string") throw new HttpError(400, "MCP server address must start with http:// or https://.");
			const command = url ? (typeof body.command === "string" ? body.command : "") : stringField(body.command, "Command");
			const args = Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === "string") : [];
			const env = body.env && typeof body.env === "object" && !Array.isArray(body.env)
				? Object.fromEntries(Object.entries(body.env as Record<string, unknown>).filter((pair): pair is [string, string] => typeof pair[1] === "string"))
				: undefined;
			const envKeys = Array.isArray(body.envKeys) ? body.envKeys.filter((k): k is string => typeof k === "string") : undefined;
			const enabled = typeof body.enabled === "boolean" ? body.enabled : true;
			try {
				const saved = await saveMcpLibraryServer(options.configLocalPath, { name, command, args, ...(url ? { url } : {}), env, envKeys, enabled });
				return sendJson(response, sanitizeMcpLibrary([saved])[0]);
			} catch (error) {
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}
		}
		if (pathname === "/api/connectors/searxng") {
			if (request.method !== "GET") {
				method(request, "PUT");
				if (!options.configLocalPath) throw new HttpError(500, "Local settings path is missing.");
				const body = record(await readJson(request));
				if (Object.keys(body).some((key) => key !== "url")) throw new HttpError(400, "Unknown SearXNG setting.");
				const url = typeof body.url === "string" ? body.url.trim() : "";
				if (!/^https?:\/\/[^\s/]+/i.test(url)) throw new HttpError(400, "Enter a SearXNG URL starting with http:// or https://.");
				await saveSearxngUrl(options.configLocalPath, url);
			}
			return sendJson(response, await loadSearxngSettings(options.root, options.configLocalPath));
		}
		if (pathname === "/api/connectors/web-fetch") {
			if (request.method !== "GET") {
				method(request, "PUT");
				if (!options.configLocalPath) throw new HttpError(500, "Local settings path is missing.");
				const body = record(await readJson(request));
				if (Object.keys(body).some((key) => key !== "proxy")) throw new HttpError(400, "Unknown web_fetch setting.");
				const proxy = typeof body.proxy === "string" ? body.proxy.trim() : undefined;
				if (proxy === undefined || (proxy && !/^https?:\/\/[^\s/]+/i.test(proxy))) throw new HttpError(400, "Enter a proxy URL starting with http:// or https://, or leave it empty.");
				await saveWebFetchProxy(options.configLocalPath, proxy);
			}
			return sendJson(response, await loadWebFetchProxy(options.root, options.configLocalPath));
		}
		if (pathname === "/api/cloud/settings") {
			if (request.method !== "GET") {
				method(request, "PUT");
				if (!options.configLocalPath) throw new HttpError(500, "Local settings path is missing.");
				const body = record(await readJson(request));
				const patch: Partial<CloudSettings> = {};
				if (Object.keys(body).some((key) => !["enabled", "provider", "redaction"].includes(key))) throw new HttpError(400, "Unknown cloud setting.");
				if ("enabled" in body) patch.enabled = booleanField(body.enabled, "Enabled");
				if ("provider" in body) {
					if (body.provider !== "copilot-cli" && body.provider !== "gemini" && body.provider !== "github-models") throw new HttpError(400, "Unknown cloud provider.");
					patch.provider = body.provider;
				}
				if ("redaction" in body) {
					const { kinds, words, keep } = record(body.redaction);
					const flags = record(kinds);
					if (!Object.keys(DEFAULT_REDACTION_KINDS).every((key) => typeof flags[key] === "boolean") ||
						![words, keep].every((list) => Array.isArray(list) && list.every((word) => typeof word === "string"))) {
						throw new HttpError(400, "Invalid redaction list.");
					}
					patch.redaction = normalizeRedactionConfig({ kinds: flags, words: words as string[], keep: keep as string[] });
				}
				await saveCloudSettings(options.configLocalPath, patch);
			}
			return sendJson(response, await loadCloudSettings(options.root, options.configLocalPath));
		}
		if (pathname === "/api/config") {
			method(request, "GET");
			return sendJson(response, await engine.config());
		}
		if (pathname.startsWith("/api/servers/")) {
			const parts = pathname.slice("/api/servers/".length).split("/");
			const serverId = decodeURIComponent(parts[0] ?? "");
			if (!serverId) throw new HttpError(400, "Server id is required.");
			if (parts[1] === "models" && parts.length === 2) {
				method(request, "GET");
				if (!engine.listServerModels) return sendJson(response, { models: [], reachable: false });
				try { return sendJson(response, await engine.listServerModels(serverId)); }
				catch (error) { throw new HttpError(400, error instanceof Error ? error.message : String(error)); }
			}
			if (parts[1] === "draft-suggestion" && parts.length === 2) {
				method(request, "GET");
				if (!engine.suggestDraftModel) return sendJson(response, {});
				return sendJson(response, await engine.suggestDraftModel(serverId));
			}
			if (parts[1] === "draft-model" && parts.length === 2) {
				method(request, "POST");
				const body = record(await readJson(request));
				const draftModel = typeof body.draftModel === "string" ? body.draftModel.trim() : "";
				if (!draftModel) throw new HttpError(400, "Draft model must be a non-empty string.");
				if (!engine.setServerDraftModel) throw new HttpError(400, "Draft model saving is unavailable.");
				await engine.setServerDraftModel(serverId, draftModel);
				return sendJson(response, { ok: true });
			}
		}
		if (pathname === "/api/tree/events") {
			method(request, "GET");
			return streamTreeChanges(response, await projectFolder(query.get("folder")));
		}
		if (pathname === "/api/tree") {
			method(request, "GET");
			return sendJson(response, await readTree(await projectFolder(query.get("folder")), options.configLocalPath));
		}
		if (pathname === "/api/git/status") {
			method(request, "GET");
			const folder = await projectFolder(query.get("folder"));
			if (!(await isRepo(folder))) return sendJson(response, { repo: false });
			const [branch, files] = await Promise.all([currentBranch(folder), changedFilesWithStats(folder)]);
			return sendJson(response, { repo: true, branch, files });
		}
		if (pathname === "/api/git/diff") {
			method(request, "GET");
			const folder = await projectFolder(query.get("folder"));
			const target = filePath(folder, query.get("path"));
			if (!(await isRepo(folder))) throw new HttpError(400, "Folder is not a git repository.");
			return sendJson(response, { path: target.rel, diff: await fileDiff(folder, target.rel) });
		}
		if (pathname === "/api/try-both") {
			method(request, "POST");
			const body = record(await readJson(request));
			const agent = stringField(body.agent, "Agent");
			const folder = await projectFolder(body.folder);
			const serverA = stringField(body.serverA, "Server A");
			const serverB = stringField(body.serverB, "Server B");
			const text = stringField(body.text, "Text");
			try {
				const run = await createTryBothRun({
					agent,
					folder,
					serverA,
					serverB,
					text,
					runsDir: options.runsDirs?.[0] ?? path.join(folder, "runs"),
					createSession: async (req, tag) => {
						const session = await engine.createSession(req);
						register(req, session, { title: `Try on both, side ${tag.side.toUpperCase()}`, titled: true, tryBoth: tag });
						return session;
					},
				});
				tryBothRuns.set(run.id, run);
				return sendJson(response, { id: run.id });
			} catch (error) {
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}
		}
		const tryBothRoute = /^\/api\/try-both\/([^/]+)(?:\/(keep|discard))?$/.exec(pathname);
		if (tryBothRoute) {
			const [, id, action] = tryBothRoute;
			const run = tryBothRuns.get(id!);
			if (!run) throw new HttpError(404, "No such try-both run.");
			if (!action) {
				method(request, "GET");
				// A session keeps one status event, updated in place, so "working then idle" never shows in the list.
				// Sending sets "working" before anything is awaited: a user message plus an idle status means the turn ended.
				const isDone = (events: readonly { type: string; state?: string }[]) =>
					events.some((e) => e.type === "user") && events.some((e) => e.type === "status" && e.state === "idle");
				const [changesA, changesB] = await Promise.all([
					collectTryBothChanges(run, "a"),
					collectTryBothChanges(run, "b"),
				]);
				return sendJson(response, {
					id: run.id,
					serverA: run.serverA,
					serverB: run.serverB,
					sessionAId: run.sessionA.id,
					sessionBId: run.sessionB.id,
					eventsA: run.sessionA.events,
					eventsB: run.sessionB.events,
					changesA,
					changesB,
					done: isDone(run.sessionA.events) && isDone(run.sessionB.events),
				});
			}
			method(request, "POST");
			if (action === "discard") {
				await readJson(request, true);
				await discardTryBoth(run);
				markTryBoth(run, undefined);
				tryBothRuns.delete(run.id);
				return sendJson(response, { ok: true });
			}
			const body = record(await readJson(request));
			if (body.choice !== "a" && body.choice !== "b") throw new HttpError(400, "Choice must be a or b.");
			const result = await keepTryBoth(run, body.choice);
			markTryBoth(run, body.choice);
			tryBothRuns.delete(run.id);
			return sendJson(response, { ok: true, copied: result.copied });
		}
		if (pathname === "/api/search") {
			method(request, "GET");
			return sendJson(response, await searchFiles(await projectFolder(query.get("folder")), stringField(query.get("q"), "Query"), query.get("regex") === "true", options.configLocalPath));
		}
		if (pathname === "/api/wave") {
			method(request, "GET");
			const folder = await projectFolder(query.get("folder"));
			try { return sendJson(response, await wavePage(folder, query)); }
			catch (error) { throw new HttpError(400, (error as Error).message); }
		}
		if (pathname === "/api/gtkwave") {
			const config = options.root ? await loadConfig(options.root, options.configLocalPath) : undefined;
			const viewer = await findGtkWave(config?.gtkwave);
			if (request.method === "GET") return sendJson(response, { available: Boolean(viewer) });
			method(request, "POST");
			if (!viewer) throw new HttpError(404, "GTKWave was not found.");
			const body = record(await readJson(request));
			await openGtkWave(viewer, await projectFolder(body.folder), body.path);
			return sendJson(response, { ok: true });
		}
		if (pathname === "/api/wireshark") {
			const config = options.root ? await loadConfig(options.root, options.configLocalPath) : undefined;
			const viewer = await findWireshark(config?.wireshark);
			if (request.method === "GET") {
				const folderParam = query.get("folder");
				const pathParam = query.get("path");
				if (folderParam && pathParam) {
					const folder = await projectFolder(folderParam);
					const local = await resolveLocalPcap(folder, pathParam);
					return sendJson(response, { available: Boolean(viewer), exists: Boolean(local) });
				}
				return sendJson(response, { available: Boolean(viewer) });
			}
			method(request, "POST");
			if (!viewer) throw new HttpError(404, "Wireshark was not found.");
			const body = record(await readJson(request));
			await openWireshark(viewer, await projectFolder(body.folder), body.path);
			return sendJson(response, { ok: true });
		}
		if (pathname === "/api/regmap") {
			method(request, "POST");
			const body = record(await readJson(request));
			const workspace = await projectFolder(body.folder);
			const result = await regmapTool.run({ spec: stringField(body.path, "Path"), out_dir: typeof body.out_dir === "string" ? body.out_dir : "regmap_out" }, { workspace, exec: realExec, commands: { compile: [], simulate: [] } });
			if (!result.ok) throw new HttpError(400, result.text);
			return sendJson(response, result);
		}
		if (pathname === "/api/project-commands") {
			if (request.method === "GET") {
				const folder = await projectFolder(query.get("folder"));
				const loaded = await loadProjectConfig(folder);
				return sendJson(response, { templates, exists: loaded.exists, commands: loaded.config.commands, agentTools: loaded.config.agentTools, ...(loaded.error ? { error: loaded.error } : {}) });
			}
			method(request, "POST");
			const body = record(await readJson(request));
			const folder = await projectFolder(body.folder);
			const action = stringField(body.action, "Action");
			const file = path.join(folder, "project.json");
			if (action === "template") {
				// The example is for a new project only; it never replaces the user's own file.
				if (lstatSync(file, { throwIfNoEntry: false })) throw new HttpError(409, "project.json already exists.");
				writeFileSync(file, projectTemplateJson(), "utf8");
			} else if (action === "add") {
				let existingRaw: string | null = null;
				if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
					existingRaw = readFileSync(file, "utf8");
				}
				try {
					const next = upsertProjectCommand(existingRaw, {
						name: stringField(body.name, "Name"),
						run: stringField(body.run, "Command"),
						label: typeof body.label === "string" ? body.label : undefined,
						seconds: typeof body.seconds === "number" ? body.seconds : undefined,
						agentTool: typeof body.agentTool === "boolean" ? body.agentTool : undefined,
					});
					if (body.preset) await installPreset(folder, stringField(body.preset, "Preset"));
					writeFileSync(file, next, "utf8");
				} catch (error) {
					throw new HttpError(400, error instanceof Error ? error.message : String(error));
				}
			} else {
				throw new HttpError(400, "Action must be template or add.");
			}
			const loaded = await loadProjectConfig(folder);
			return sendJson(response, { templates, exists: loaded.exists, commands: loaded.config.commands, agentTools: loaded.config.agentTools, ...(loaded.error ? { error: loaded.error } : {}) });
		}
		if (pathname === "/api/starters") {
			method(request, "GET");
			const folder = await projectFolder(query.get("folder"));
			const det = await detectStarter(folder);
			return sendJson(response, { ...det, starters: listStarters() });
		}
		if (pathname === "/api/starters/apply") {
			method(request, "POST");
			const body = record(await readJson(request));
			const folder = await projectFolder(body.folder);
			const starter = stringField(body.starter, "Starter");
			if (!isStarterId(starter)) throw new HttpError(400, `Unknown starter "${starter}".`);
			const rawAnswers = body.answers;
			const answers: Record<string, string> = {};
			if (rawAnswers !== undefined) {
				if (!rawAnswers || typeof rawAnswers !== "object" || Array.isArray(rawAnswers)) {
					throw new HttpError(400, "Answers must be an object.");
				}
				for (const [k, v] of Object.entries(rawAnswers as Record<string, unknown>)) {
					if (typeof v === "string") answers[k] = v;
				}
			}
			const dryRun = body.dryRun === true;
			try {
				return sendJson(response, await applyStarter(folder, starter, answers, { dryRun, root: options.root }));
			} catch (error) {
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}
		}
		if (pathname === "/api/repo-map") {
			method(request, "GET");
			const folder = await projectFolder(query.get("folder"));
			const recentRaw = query.get("recent") ?? "";
			const recentFiles = recentRaw ? recentRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
			return sendJson(response, await buildRepoMap(folder, { recentFiles }));
		}
		if (pathname === "/api/terminal") {
			method(request, "POST");
			const body = record(await readJson(request));
			const folder = await projectFolder(body.folder);
			const command = stringField(body.command, "Command");
			return sendJson(response, { id: startTerminalRun(folder, command) });
		}
		const terminalRoute = /^\/api\/terminal\/([^/]+)\/(events|stop)$/.exec(pathname);
		if (terminalRoute) {
			const [, id, action] = terminalRoute;
			method(request, action === "events" ? "GET" : "POST");
			const term = terminals.get(id!);
			if (!term) throw new HttpError(404, "No such terminal.");
			if (action === "events") return streamEvents(response, term);
			await readJson(request, true);
			const stopped = await term.stop();
			if (!stopped.ok) return sendJson(response, { ok: false, error: stopped.error }, 500);
			return sendJson(response, { ok: true });
		}
		if (pathname === "/api/pty") {
			if (request.method === "GET") return sendJson(response, ptyManager.list());
			method(request, "POST");
			const body = record(await readJson(request));
			const folder = await projectFolder(body.folder);
			try {
				return sendJson(response, await ptyManager.create(folder, body.cols, body.rows));
			} catch (error) {
				if (error instanceof PtyError) throw new HttpError(error.status, error.message);
				throw error;
			}
		}
		const ptyRoute = /^\/api\/pty\/([^/]+)\/(stream|input|resize|kill|open-folder)$/.exec(pathname);
		if (ptyRoute) {
			const [, id, action] = ptyRoute;
			method(request, action === "stream" ? "GET" : "POST");
			try {
				if (action === "stream") return streamEvents(response, ptyManager.streamSource(id!));
				if (action === "kill") {
					await readJson(request, true);
					ptyManager.kill(id!);
					return sendJson(response, { ok: true });
				}
				const body = record(await readJson(request));
				if (action === "open-folder") {
					ptyManager.openFolder(id!, await projectFolder(body.folder));
					return sendJson(response, { ok: true });
				}
				if (action === "input") {
					if (typeof body.data !== "string") throw new HttpError(400, "Data must be a string.");
					ptyManager.input(id!, body.data);
					return sendJson(response, { ok: true });
				}
				ptyManager.resize(id!, body.cols, body.rows);
				return sendJson(response, { ok: true });
			} catch (error) {
				if (error instanceof PtyError) throw new HttpError(error.status, error.message);
				throw error;
			}
		}
		if (pathname === "/api/file/raw") {
			if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "Method not allowed.");
			const file = await readRawFile(await projectFolder(query.get("folder")), query.get("path"), options.configLocalPath);
			const headers: Record<string, string> = {
				"content-type": file.contentType,
				"content-length": String(file.size),
				"x-content-type-options": "nosniff",
				"cache-control": "no-store",
				"last-modified": file.modified.toUTCString(),
			};
			if (file.isSvg) headers["content-security-policy"] = "default-src 'none'; style-src 'unsafe-inline'";
			response.writeHead(200, headers);
			response.end(request.method === "HEAD" ? undefined : file.bytes);
			return;
		}
		if (pathname === "/api/file/create") {
			method(request, "POST");
			const body = record(await readJson(request));
			return sendJson(response, await createEntry(await projectFolder(body.folder), body.path, body.directory === true, options.configLocalPath));
		}
		if (pathname === "/api/file/rename") {
			method(request, "POST");
			const body = record(await readJson(request));
			return sendJson(response, await renameEntry(await projectFolder(body.folder), body.from, body.to, options.configLocalPath));
		}
		if (pathname === "/api/file/delete") {
			method(request, "POST");
			const body = record(await readJson(request));
			await deleteEntry(await projectFolder(body.folder), body.path, options.configLocalPath);
			return sendJson(response, { ok: true });
		}
		if (pathname === "/api/file") {
			if (request.method === "GET") {
				return sendJson(response, await readText(await projectFolder(query.get("folder")), query.get("path"), options.configLocalPath));
			}
			method(request, "PUT");
			const body = record(await readJson(request));
			await writeText(await projectFolder(body.folder), body.path, body.text, options.configLocalPath);
			return sendJson(response, { ok: true });
		}
		if (pathname === "/api/plots/png") {
			method(request, "POST");
			const body = record(await readJson(request));
			const folder = await projectFolder(body.folder);
			const name = stringField(body.name, "Plot name");
			const data = stringField(body.data, "PNG data");
			const overwrite = body.overwrite === true;
			try {
				const result = await savePlotPng({ folder, name, data, overwrite });
				if (!result.ok) {
					return sendJson(response, result, 409);
				}
				return sendJson(response, result);
			} catch (error) {
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}
		}
		if (pathname === "/api/notes") {
			if (request.method === "GET") {
				const folder = await projectFolder(query.get("folder"));
				return sendJson(response, { text: await readNotes(folder) });
			}
			method(request, "PUT");
			const body = record(await readJson(request));
			const folder = await projectFolder(body.folder);
			if (typeof body.text !== "string") throw new HttpError(400, "Text must be a string.");
			if (typeof body.limit !== "number" || !Number.isInteger(body.limit) || body.limit < 1) {
				throw new HttpError(400, "Limit must be a positive integer.");
			}
			try {
				await writeNotes(folder, body.text, body.limit);
			} catch (error) {
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}
			return sendJson(response, { ok: true });
		}
		if (pathname === "/api/notes/archive") {
			method(request, "POST");
			const body = record(await readJson(request));
			const folder = await projectFolder(body.folder);
			try {
				return sendJson(response, await archiveNotes(folder));
			} catch (error) {
				throw new HttpError(400, error instanceof Error ? error.message : String(error));
			}
		}
		if (pathname === "/api/notes/draft") {
			method(request, "POST");
			const body = record(await readJson(request));
			await projectFolder(body.folder);
			const serverId = stringField(body.server, "Server");
			const source = stringField(body.source, "Source");
			if (!engine.draftNotes) throw new HttpError(501, "Note drafting is not available.");
			try {
				const draft = await engine.draftNotes(serverId, source);
				return sendJson(response, { draft });
			} catch (error) {
				throw new HttpError(502, error instanceof Error ? error.message : String(error));
			}
		}
		if (pathname === "/api/sessions") {
			if (request.method === "GET") {
				const folder = path.resolve(stringField(query.get("folder"), "Folder"));
				const infos = store && lstatSync(store, { throwIfNoEntry: false })?.isDirectory()
					? readdirSync(store, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
						// A damaged or half-written session folder is skipped, so one bad folder never hides the others.
						try { return [readSaved<Info>(entry.name, "session.json")]; } catch { return []; }
					})
					: [...sessions.values()].map((live) => live.info);
				return sendJson(response, infos.filter((info) => path.relative(folder, info.folder) === "")
					.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)));
			}
			method(request, "POST");
			const body = record(await readJson(request));
			stringField(body.agent, "Agent");
			stringField(body.folder, "Folder");
			stringField(body.server, "Server");
			booleanField(body.askFirst, "Ask first");
			if (body.yolo !== undefined) booleanField(body.yolo, "YOLO");
			if (body.factory !== undefined && typeof body.factory !== "boolean") throw new HttpError(400, "FPGA Factory must be true or false.");
			if (body.branch !== undefined && typeof body.branch !== "boolean") throw new HttpError(400, "Branch must be true or false.");
			if (body.loadNotes !== undefined && typeof body.loadNotes !== "boolean") throw new HttpError(400, "Load notes must be true or false.");
			if (body.responseLanguage !== undefined && body.responseLanguage !== "ja") throw new HttpError(400, "Response language must be ja when provided.");
			if (body.projectContext !== undefined && typeof body.projectContext !== "boolean") throw new HttpError(400, "Project understanding must be true or false.");
			if (body.verifyAfterEdit !== undefined && typeof body.verifyAfterEdit !== "boolean") throw new HttpError(400, "Verify after edits must be true or false.");
			if (body.tclCheck !== undefined && typeof body.tclCheck !== "boolean") throw new HttpError(400, "Safe Tcl check must be true or false.");
			if (body.ipPins !== undefined && typeof body.ipPins !== "boolean") throw new HttpError(400, "IP pins up front must be true or false.");
			if (body.compileAfterEdit !== undefined && typeof body.compileAfterEdit !== "boolean") throw new HttpError(400, "Compile after every edit must be true or false.");
			if (body.vivadoLogDigest !== undefined && typeof body.vivadoLogDigest !== "boolean") throw new HttpError(400, "Vivado log digest must be true or false.");
			if (body.errorLibraryHints !== undefined && typeof body.errorLibraryHints !== "boolean") throw new HttpError(400, "Error library hints must be true or false.");
			if (body.collectErrorCandidates !== undefined && typeof body.collectErrorCandidates !== "boolean") throw new HttpError(400, "Collect candidates must be true or false.");
			if (body.askRemote !== undefined && typeof body.askRemote !== "boolean") throw new HttpError(400, "Ask before every remote command must be true or false.");
			if (body.speculativeDecoding !== undefined && typeof body.speculativeDecoding !== "boolean") throw new HttpError(400, "Speculative decoding must be true or false.");
			if (body.escalate !== undefined && typeof body.escalate !== "boolean") throw new HttpError(400, "Escalate to a bigger model must be true or false.");
			if (body.notesLimit !== undefined && (typeof body.notesLimit !== "number" || !Number.isInteger(body.notesLimit) || body.notesLimit < 1)) throw new HttpError(400, "Notes limit must be a positive integer.");
			if (body.mode !== undefined && body.mode !== "act" && body.mode !== "plan") throw new HttpError(400, "Mode must be act or plan.");
			if (body.effort !== undefined && !(REASONING_EFFORTS as readonly unknown[]).includes(body.effort)) throw new HttpError(400, "Reasoning effort must be low, medium, high or xhigh.");
			const mode = body.mode === "plan" ? "plan" : "act";
			let continueFromContext: { title: string; summary: string } | undefined;
			let initialTitle = "New session";
			let initialTitled = false;
			if (body.continueFrom !== undefined) {
				const sourceId = stringField(body.continueFrom, "Continue from");
				const source = await getSessionSummary(sourceId);
				continueFromContext = source;
				initialTitle = `${source.title} (cont.)`;
				initialTitled = true;
			}
			let session: Session;
			try {
				session = await engine.createSession({
					...(body as unknown as CreateSessionRequest),
					...(continueFromContext ? { continueFromContext } : {}),
				} as CreateSessionRequest);
			}
			catch (error) { throw new HttpError(400, error instanceof Error ? error.message : String(error)); }
			register(body as unknown as CreateSessionRequest, session, { mode, title: initialTitle, titled: initialTitled });
			return sendJson(response, { id: session.id });
		}
		const savedRoute = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
		if (savedRoute) {
			const id = savedRoute[1]!;
			if (request.method === "GET") return sendJson(response, (await openSession(id)).info);
			if (request.method !== "PUT" && request.method !== "DELETE") throw new HttpError(405, "Method not allowed.");
			const body = await readJson(request, request.method === "DELETE");
			if (opening.has(id)) await opening.get(id);
			const live = sessions.get(id);
			const info = live?.info ?? readSaved<Info>(id, "session.json");
			if (info.id !== id) throw new HttpError(400, "Invalid saved session.");
			if (request.method === "PUT") {
				info.title = stringField(record(body).title, "Title").trim();
				info.titled = true;
				touch(info);
				return sendJson(response, info);
			}
			if (live?.session.events.some((e) => e.type === "status" && e.state !== "idle")) throw new HttpError(409, "Stop this session before deleting it.");
			if (store) rmSync(directory(id), { recursive: true });
			live?.unsubscribe?.();
			(live?.session as Partial<ResumableSession> | undefined)?.close?.();
			sessions.delete(id);
			return sendJson(response, { ok: true });
		}
		const summaryRoute = /^\/api\/sessions\/([^/]+)\/summary$/.exec(pathname);
		if (summaryRoute) {
			method(request, "GET");
			const { summary } = await getSessionSummary(summaryRoute[1]!);
			return sendJson(response, { summary });
		}
		const sessionRoute = /^\/api\/sessions\/([^/]+)\/(events|message|stop|resolve|ask-first|yolo|answer|compact|mode|effort|checkpoints|restore|restore-preview|propose-skill)$/.exec(pathname);
		if (sessionRoute) {
			const [, id, action] = sessionRoute;
			method(request, action === "events" || action === "checkpoints" || action === "restore-preview" ? "GET" : "POST");
			const { session, info } = await openSession(id!);
			if (action === "events") return streamEvents(response, session);
			if (action === "checkpoints") return sendJson(response, (await (session as Partial<ResumableSession>).listCheckpoints?.()) ?? []);
			if (action === "restore-preview") {
				const turn = Number(query.get("turn"));
				if (!Number.isInteger(turn) || turn < 1) throw new HttpError(400, "Turn must be a positive integer.");
				try {
					const preview = await (session as Partial<ResumableSession>).previewRestore?.(turn);
					return sendJson(response, preview ?? { turn, files: [] });
				} catch (error) {
					throw new HttpError(400, error instanceof Error ? error.message : String(error));
				}
			}
			if (action === "propose-skill") {
				const body = record(await readJson(request));
				const walkthroughId = stringField(body.walkthroughId, "Walkthrough id");
				const turn = Number(body.turn) || 1;
				try {
					const draft = await (session as Partial<ResumableSession>).proposeSkill?.(walkthroughId, turn);
					if (!draft) throw new Error("Skill proposal is not available.");
					return sendJson(response, draft);
				} catch (error) {
					throw new HttpError(502, error instanceof Error ? error.message : String(error));
				}
			}
			if (action === "stop") {
				await readJson(request, true);
				session.stop();
			} else if (action === "compact") {
				await readJson(request, true);
				await (session as Partial<ResumableSession>).compact?.();
			} else {
				const body = record(await readJson(request));
				if (action === "answer" && !session.answer?.(stringField(body.questionId, "Question id"), stringField(body.text, "Text"))) throw new HttpError(409, "This question is no longer waiting for an answer.");
				if (action === "message") {
					const text = stringField(body.text, "Text");
					if (!info.titled) {
						info.title = [...text.trim()].slice(0, 60).join("");
						info.titled = true;
						touch(info);
					}
					if (body.request !== undefined && typeof body.request !== "string") throw new HttpError(400, "Request must be text.");
					if (typeof body.request === "string") session.send(text, body.request);
					else session.send(text);
				}
				if (action === "resolve" && !session.resolve(stringField(body.proposalId, "Proposal id"), booleanField(body.accept, "Accept"))) {
					throw new HttpError(409, "This change is no longer waiting for approval, so nothing was changed.");
				}
				if (action === "ask-first") {
					info.askFirst = booleanField(body.askFirst, "Ask first");
					session.setAskFirst(info.askFirst);
					touch(info);
				}
				if (action === "yolo") {
					const enabled = booleanField(body.yolo, "YOLO");
					if (!session.setYolo) throw new HttpError(501, "YOLO mode is unavailable.");
					session.setYolo(enabled);
					info.yolo = enabled;
					touch(info);
				}
				if (action === "mode") {
					if (body.mode !== "act" && body.mode !== "plan") throw new HttpError(400, "Mode must be act or plan.");
					info.mode = body.mode;
					(session as Partial<ResumableSession>).setMode?.(body.mode);
					touch(info);
				}
				if (action === "effort") {
					// null or absent clears the override, so the server's own config applies again.
					if (body.effort != null && !(REASONING_EFFORTS as readonly unknown[]).includes(body.effort)) throw new HttpError(400, "Reasoning effort must be low, medium, high or xhigh.");
					const next = body.effort == null ? undefined : body.effort as ReasoningEffort;
					if (next) info.effort = next; else delete info.effort;
					(session as Partial<ResumableSession>).setEffort?.(next);
					touch(info);
				}
				if (action === "restore") {
					const turn = Number(body.turn);
					if (!Number.isInteger(turn) || turn < 1) throw new HttpError(400, "Turn must be a positive integer.");
					if (body.target !== "files" && body.target !== "chat" && body.target !== "both") throw new HttpError(400, "Target must be files, chat, or both.");
					let overwriteConflicts: string[] | undefined;
					if (body.overwriteConflicts !== undefined) {
						if (!Array.isArray(body.overwriteConflicts) || !body.overwriteConflicts.every((p) => typeof p === "string")) {
							throw new HttpError(400, "overwriteConflicts must be an array of strings.");
						}
						overwriteConflicts = body.overwriteConflicts;
					}
					if (session.events.some((e) => e.type === "status" && e.state !== "idle")) throw new HttpError(409, "Stop this session before restoring.");
					try {
						const result = await (session as Partial<ResumableSession>).restoreCheckpoint?.(turn, body.target, overwriteConflicts);
						return sendJson(response, { ok: true, ...(result ?? { restored: [], skipped: [], notRestorable: [] }) });
					} catch (error) {
						const msg = error instanceof Error ? error.message : String(error);
						throw new HttpError(msg.includes("Stop this session") ? 409 : 400, msg);
					}
				}
			}
			return sendJson(response, { ok: true });
		}
		if (pathname === "/api/workflows") {
			method(request, "GET");
			return sendJson(response, await engine.listWorkflows());
		}
		if (pathname === "/api/workflow-starters") {
			method(request, "GET");
			if (!engine.listWorkflowStarters) throw new HttpError(501, "Workflow starters are not available.");
			return sendJson(response, await engine.listWorkflowStarters());
		}
		const workflowStarterRoute = /^\/api\/workflow-starters\/([^/]+)$/.exec(pathname);
		if (workflowStarterRoute) {
			method(request, "POST");
			await readJson(request, true);
			if (!engine.addWorkflowStarter) throw new HttpError(501, "Workflow starters are not available.");
			try {
				return sendJson(response, await engine.addWorkflowStarter(workflowStarterRoute[1]!));
			} catch (error) {
				throw new HttpError(/Unknown workflow starter/.test(String(error)) ? 404 : 400, error instanceof Error ? error.message : String(error));
			}
		}
		if (pathname === "/api/workflows/draft" || pathname === "/api/workflows/plan") {
			method(request, "POST");
			const body = record(await readJson(request));
			const folder = await projectFolder(body.folder);
			const server = typeof body.server === "string" && body.server.trim() ? body.server.trim() : undefined;
			const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
			const target = { folder, server, model };
			const planning = pathname.endsWith("/plan");
			let respond: (signal: AbortSignal) => Promise<unknown>;
			if (planning) {
				const plan = engine.planWorkflow;
				if (!plan) throw new HttpError(501, "Workflow planning is not available.");
				if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 25 || body.messages.length % 2 === 0) {
					throw new HttpError(400, "Send up to 25 alternating planning messages ending with a user message.");
				}
				const messages = body.messages.map((value, index) => {
					const message = record(value);
					const role = index % 2 === 0 ? "user" as const : "assistant" as const;
					if (message.role !== role) throw new HttpError(400, "Planning messages must alternate between user and assistant.");
					return { role, content: stringField(message.content, "Planning message").trim() };
				});
				const context = typeof body.context === "string" ? body.context : undefined;
				if (messages.reduce((size, message) => size + message.content.length, context?.length ?? 0) > 24000) {
					throw new HttpError(400, "The planning conversation is too long.");
				}
				respond = (signal) => plan({ ...target, messages, context }, signal);
			} else {
				const draft = engine.draftWorkflow;
				if (!draft) throw new HttpError(501, "Workflow drafting is not available.");
				const goal = stringField(body.goal, "Goal");
				respond = (signal) => draft({ ...target, goal }, signal);
			}
			const controller = new AbortController();
			const onClose = () => { if (!response.writableEnded) controller.abort(); };
			response.on("close", onClose);
			try {
				return sendJson(response, await respond(controller.signal));
			} catch (error) {
				if (error instanceof HttpError) throw error;
				const msg = error instanceof Error ? error.message : String(error);
				if (/No model servers|must not be empty/i.test(msg)) throw new HttpError(400, msg);
				throw new HttpError(502, msg);
			} finally {
				response.off("close", onClose);
			}
		}
		const workflowRoute = /^\/api\/workflows\/([^/]+)$/.exec(pathname);
		if (workflowRoute) {
			if (request.method !== "PUT" && request.method !== "DELETE") throw new HttpError(405, "Method not allowed.");
			const id = workflowRoute[1]!;
			validWorkflowId(id);
			if (request.method === "DELETE") {
				await readJson(request, true);
				await engine.deleteWorkflow(id);
			}
			else {
				const body = record(await readJson(request));
				if (body.id !== id) throw new HttpError(400, "Workflow id must match the URL id.");
				await engine.saveWorkflow(body as unknown as Workflow);
			}
			return sendJson(response, { ok: true });
		}
		if (pathname === "/api/runs") {
			if (request.method === "GET") {
				if (!runsDir) return sendJson(response, []);
				const live = new Map(
					[...runs.entries()].map(([id, run]) => {
						const meta = runMeta.get(id);
						return [id, { state: run.state, startedAt: meta?.startedAt ?? new Date().toISOString(), endedAt: meta?.getEndedAt() }];
					}),
				);
				return sendJson(response, listSavedWorkflowRuns(runsDir, live));
			}
			method(request, "POST");
			const body = record(await readJson(request));
			if (body.ipPins !== undefined && typeof body.ipPins !== "boolean") throw new HttpError(400, "IP pins up front must be true or false.");
			if (body.compileAfterEdit !== undefined && typeof body.compileAfterEdit !== "boolean") throw new HttpError(400, "Compile after every edit must be true or false.");
			if (body.vivadoLogDigest !== undefined && typeof body.vivadoLogDigest !== "boolean") throw new HttpError(400, "Vivado log digest must be true or false.");
			if (body.errorLibraryHints !== undefined && typeof body.errorLibraryHints !== "boolean") throw new HttpError(400, "Error library hints must be true or false.");
			if (body.collectErrorCandidates !== undefined && typeof body.collectErrorCandidates !== "boolean") throw new HttpError(400, "Collect candidates must be true or false.");
			if (body.askRemote !== undefined && typeof body.askRemote !== "boolean") throw new HttpError(400, "Ask before every remote command must be true or false.");
			if (body.speculativeDecoding !== undefined && typeof body.speculativeDecoding !== "boolean") throw new HttpError(400, "Speculative decoding must be true or false.");
			if (body.escalate !== undefined && typeof body.escalate !== "boolean") throw new HttpError(400, "Escalate to a bigger model must be true or false.");
			for (const [field, label] of [["fromStep", "fromStep"], ["toStep", "toStep"]] as const) {
				const value = body[field];
				if (value !== undefined && typeof value !== "string" && typeof value !== "number") {
					throw new HttpError(400, `${label} must be a step id or 1-based index.`);
				}
			}
			let run: WorkflowRun;
			const req = body as unknown as RunWorkflowRequest;
			// A wrong folder or server name is the caller's mistake, not a server fault.
			try { run = await engine.createWorkflowRun(req); }
			catch (error) { throw new HttpError(400, error instanceof Error ? error.message : String(error)); }
			runs.set(run.id, run);
			if (runsDir) {
				const saver = attachWorkflowRunSaver(runsDir, {
					workflow: req.workflow,
					task: req.task,
					folder: path.resolve(req.folder),
					server: req.server,
					model: req.model,
					fromStep: req.fromStep,
					toStep: req.toStep,
				}, run);
				runMeta.set(run.id, saver);
			}
			run.start();
			return sendJson(response, { id: run.id });
		}
		if (pathname === "/api/factory/metrics") {
			method(request, "GET");
			const params = new URL(request.url!, "http://localhost").searchParams;
			try { return sendJson(response, runsDir ? factoryMetrics(runsDir, params.get("from") ?? "1970-01-01", params.get("until") ?? new Date().toISOString()) : []); }
			catch (error) { throw new HttpError(400, (error as Error).message); }
		}
		const feedback = /^\/api\/runs\/([^/]+)\/observations$/.exec(pathname);
		if (feedback && runsDir) {
			if (request.method === "GET") return sendJson(response, observations(runsDir, feedback[1]!));
			method(request, "POST");
			const input = record(await readJson(request));
			try { return sendJson(response, addObservation(runsDir, feedback[1]!, input), 201); }
			catch (error) { throw new HttpError(400, (error as Error).message); }
		}
		const savedRunRoute = /^\/api\/runs\/([^/]+)$/.exec(pathname);
		if (savedRunRoute) {
			const id = savedRunRoute[1]!;
			if (request.method === "GET") {
				const liveRun = runs.get(id);
				const meta = runMeta.get(id);
				const live = liveRun ? { state: liveRun.state, startedAt: meta?.startedAt ?? new Date().toISOString(), endedAt: meta?.getEndedAt() } : undefined;
				const saved = runsDir ? readSavedWorkflowRun(runsDir, id, live) : null;
				if (!saved) {
					if (!liveRun) throw new HttpError(404, "No such run.");
					return sendJson(response, { id: liveRun.id, state: liveRun.state, live: true });
				}
				return sendJson(response, saved);
			}
			method(request, "DELETE");
			await readJson(request, true);
			const liveRun = runs.get(id);
			if (liveRun && (liveRun.state.status === "running" || liveRun.state.status === "waiting")) {
				throw new HttpError(409, "Stop this run before deleting it.");
			}
			const dir = runsDir ? safeStoreDir(path.join(runsDir, "workflow-runs"), id) : null;
			if (!dir || !lstatSync(path.join(dir, "run.json"), { throwIfNoEntry: false })?.isFile()) {
				if (!liveRun) throw new HttpError(404, "No such run.");
			}
			if (dir) rmSync(dir, { recursive: true, force: true });
			runMeta.get(id)?.unsubscribe();
			runMeta.delete(id);
			runs.delete(id);
			return sendJson(response, { ok: true });
		}
		const runRoute = /^\/api\/runs\/([^/]+)\/(events|resume|stop|answer)$/.exec(pathname);
		if (runRoute) {
			const [, id, action] = runRoute;
			method(request, action === "events" ? "GET" : "POST");
			let run = runs.get(id!);
			if (!run && action === "resume" && runsDir) {
				const saved = readSavedWorkflowRun(runsDir, id!);
				if (saved) {
					if (!["interrupted", "paused", "failed", "stopped"].includes(saved.state.status)) {
						throw new HttpError(409, "This run has already finished.");
					}
					const restoreState = {
						...saved.state,
						status: saved.state.status === "interrupted" ? "stopped" as const : saved.state.status,
					};
					try {
						run = await engine.createWorkflowRun({
							workflow: saved.workflow,
							folder: saved.folder,
							server: saved.server,
							model: saved.model,
							task: saved.task,
							fromStep: saved.fromStep,
							toStep: saved.toStep,
							id: saved.id,
							restore: restoreState,
						} as RunWorkflowRequest);
					} catch (error) {
						throw new HttpError(400, error instanceof Error ? error.message : String(error));
					}
					runs.set(run.id, run);
					const saver = attachWorkflowRunSaver(runsDir, {
						workflow: saved.workflow,
						task: saved.task,
						folder: saved.folder,
						server: saved.server,
						model: saved.model,
						fromStep: saved.fromStep,
						toStep: saved.toStep,
						startedAt: saved.startedAt,
					}, run);
					runMeta.set(run.id, saver);
				}
			}
			if (!run) throw new HttpError(404, "No such run.");
			if (action === "events") return streamEvents(response, run);
			if (action === "stop") {
				await readJson(request, true);
				run.stop();
			}
			else {
				const body = record(await readJson(request));
				if (action === "answer") {
					if (!run.answer?.(stringField(body.questionId, "Question id"), stringField(body.text, "Text"))) throw new HttpError(409, "This question is no longer waiting for an answer.");
				} else {
					if (body.fromStepId !== undefined) stringField(body.fromStepId, "From step id");
					run.resume(body.fromStepId as string | undefined);
				}
			}
			return sendJson(response, { ok: true });
		}
		if (pathname.startsWith("/api/") || pathname === "/api") throw new HttpError(404, "Unknown route.");
		method(request, "GET");
		return serveStatic(response, pathname, options.webDir);
	}
	const server = createServer((request, response) => {
		void route(request, response).catch((error: unknown) => {
			if (response.headersSent) { response.destroy(); return; }
			sendJson(response, { error: error instanceof Error ? error.message : String(error) }, error instanceof HttpError ? error.status : 500);
		});
	});
	server.on("close", () => {
		ptyManager.killAll();
		for (const meta of runMeta.values()) meta.unsubscribe();
	});
	return server;
}

/** A raw request body (an uploaded PDF) up to limit bytes. */
function readRawBody(request: IncomingMessage, limit: number, tooLarge: string): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let bytes = 0;
		let oversized = false;
		request.on("error", reject);
		request.on("data", (chunk: Buffer) => {
			bytes += chunk.length;
			if (oversized) return;
			if (bytes > limit) { oversized = true; chunks.length = 0; reject(new HttpError(413, tooLarge)); return; }
			chunks.push(chunk);
		});
		request.on("end", () => { if (!oversized) resolve(Buffer.concat(chunks)); });
	});
}
