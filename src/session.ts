/**
 * One interactive chat with one agent: the Work screen's engine. The agent
 * keeps its conversation between messages, every tool call becomes an event
 * the screen can show, and edits can wait for the user's yes or no.
 */
import { createQuestionHandler } from "./tools/ask_user.ts";
import { factoryTextJa } from "./factory/text-ja.ts";
import { handoffFindingsOf } from "./shared/handoff.ts";
import { checkBenchClaims, withholdBenchClaims } from "./bench-evidence.ts";
import { reportCitationProblems, reportCitationRefusal } from "./report-citations.ts";
import { checkVivadoClaims, VIVADO_EVIDENCE_REMINDER, withholdVivadoClaims } from "./vivado-claims.ts";
import { shellCommandText } from "./tools/run_shell.ts";
import { createDeadline } from "./deadline.ts";
import { existsSync, readdirSync } from "node:fs";
import { GENERATED_DIR, SKIP_DIRS } from "./tools/paths.ts";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { makeLibraryContext } from "./error-library/index.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { hasUnsavedCode, invalidTool, loadAgent, SAVE_REMINDER, toAgentTool } from "./agent.ts";
import { FILE_EDIT_TOOLS, planFileChanges, changedSince, snapshotFiles } from "./tools/file_changes.ts";
import { lineDiff } from "./diff.ts";
import { LoopGuard } from "./guard.ts";
import { compactContext, createSummarizer, DEFAULT_CONTEXT_TOKENS, estimateMessagesTokens, fitContext, trimContext, type Summarizer } from "./context.ts";
import type { ProtectedContext } from "./tools/edit_policy.ts";
import { FailureDebugger } from "./debug-failure.ts";
import { protectedRefusal, smallFileRefusal } from "./tools/edit_policy.ts";
import type { ServerConfig } from "./model.ts";
import { createStreamFn, HARNESS_PROVIDER, makeModel, scriptedTextStream, scriptedToolCallStream } from "./model.ts";
import { continuationOf, operationOf, retryOf, turnScopeOf, type TurnScope } from "./factory/auto.ts";
import { INVALID_CALL, renderCall, renderToolHelp } from "./protocol.ts";
import { loadMcpLibrary, resolveAgentMcpEntries, resolveMcpServersEnv, type HostConfig, type McpLibraryServer } from "./config.ts";
import { classifyHostCommand, HostManager, type HostToolContext } from "./tools/hosts/index.ts";
import { connectMcp } from "./mcp.ts";
import type { ReasoningEffort, SessionEvent, StepStatus } from "./shared/api.ts";
import type { Session } from "./shared/engine.ts";
import { realExec, resolveInWorkspace } from "./tools/index.ts";
import { createUpdateNotesTool, MAX_NOTES_CHARS, NOTES_PATH, updateNotes } from "./tools/update_notes.ts";
import { createTrace } from "./trace.ts";
import { createSubagentRunner } from "./subagent.ts";
import type { SubagentRunner } from "./subagent.ts";
import type { CommandConfig, Exec, ToolSpec } from "./types.ts";
import { checkpointsDir, finalizeTurnCheckpoint, initTurnCheckpoint, listCheckpoints, previewRestoreToTurn, readCheckpoint, recordFileBeforeWrite, removeCheckpointsFrom, restoreFilesToTurn, type CheckpointSummary, type RestorePreview } from "./checkpoints.ts";
import { proposeSkillFromTurn, type LearnedSkillDraft } from "./skill-learn.ts";
import { buildWalkthrough, checkLine } from "./walkthrough.ts";
import { recoverJobs, type JobRecord } from "./tools/vivado_job.ts";
import { buildJobEvidence } from "./fpga/build-evidence.ts";
import { changedFiles, commitAll, createBranch, isRepo } from "./git.ts";
import { loadProjectConfig } from "./project.ts";
import { buildProjectCommandTools } from "./project-tools.ts";
import { createRepoMapTool } from "./repo-map.ts";
import { withIpReference } from "./tools/ip/bd.ts";
import { ipPinsEnabled } from "./tools/ip/settings.ts";
import { compileAfterEditEnabled } from "./tools/compile_settings.ts";
import { compileAfterEdit } from "./tools/edit_compile.ts";
import { ESCALATE_AFTER_FAILS, EscalationTracker } from "./escalate.ts";
import { buildProjectContext, CODING_WORKFLOW_GUIDANCE } from "./project-context.ts";
import { isProjectOverview, ProjectOverview } from "./project-overview.ts";

/** What a usage event reports about the server's limits, so the chat shows the budget actually used. */
export function usageLimits(server: ServerConfig): { contextLimit: number; temperature?: number } {
	return { contextLimit: server.contextTokens ?? DEFAULT_CONTEXT_TOKENS, ...(server.temperature !== undefined ? { temperature: server.temperature } : {}) };
}

export type SessionMode = "act" | "plan";

export interface SessionOptions {
	/** How the session edits existing files. Unset is "rewrite". */
	editPolicy?: import("./tools/edit_policy.ts").EditPolicy;
	protect?: string[];
	id: string;
	agentDir: string;
	globalSkillDirs?: readonly string[];
	/** Agents folders to search for subagents after the parent agent's own folder. */
	agentsDirs?: readonly string[];
	workspace: string;
	server: ServerConfig;
	serverId?: string;
	speculativeDecoding?: boolean;
	serverName?: string;
	servers?: Record<string, ServerConfig>;
	escalate?: boolean;
	commands: CommandConfig;
	vivadoRoot?: string;
	runsDir: string;
	askFirst: boolean;
	yolo?: boolean;
	mode?: SessionMode;
	effort?: ReasoningEffort;
	branch?: boolean;
	loadNotes?: boolean;
	responseLanguage?: "ja";
	/** REL3-F: an FPGA Factory session. Act mode offers reading tools and run_workflow only, so a task goes through automatic factory preparation. */
	factory?: boolean;
	projectContext?: boolean;
	verifyAfterEdit?: boolean;
	notesLimit?: number;
	ipPins?: boolean;
	compileAfterEdit?: boolean;
	vivadoLogDigest?: boolean;
	cloud?: import("./shared/cloud.ts").CloudConfig;
	errorLibraryHints?: boolean;
	collectErrorCandidates?: boolean;
	askRemote?: boolean;
	hosts?: Record<string, HostConfig>;
	continueFrom?: { title: string; summary: string };
	exec?: Exec;
	fetchFn?: typeof fetch;
	/** Search and fetch connectors from config; without them the chat has no web tools. */
	connectors?: import("./config.ts").ConnectorsConfig;
	summarizer?: Summarizer;
	configLocalPath?: string;
	mcpServers?: McpLibraryServer[];
	/** Prepares an automatic factory task without running it, for the approval card. */
	previewWorkflow?: (request: { task: string; project?: string; target?: string; findings?: import("./shared/handoff.ts").HandoffFindings }) => Promise<{ ok: true; text: string; fingerprint: string } | { ok: false; candidates?: string[]; choice?: "project" | "target" }>;
	runWorkflow?: (request: { workflow: string; task: string; project?: string; target?: string; findings?: import("./shared/handoff.ts").HandoffFindings; approvedPlan?: string; fromStep?: string | number; toStep?: string | number }, signal?: AbortSignal, hooks?: { approveApply?: (summary: string) => Promise<boolean>; onRun?: (run: import("./shared/engine.ts").WorkflowRun, steps: { id: string; name: string }[]) => void }) => Promise<import("./types.ts").ToolOutput>;
	proposeWorkflow?: (goal: string, signal?: AbortSignal) => Promise<{ ok: boolean; text: string; workflowDraft?: import("./shared/api.ts").DraftWorkflowSuccess }>;
}

/** A request that rules out repo_map ("without repo_map", repo_mapを使わないで); the overview then does not route it. */
const REPO_MAP_REFUSED = /\b(?:no|not|without|never|skip|avoid|don'?t\s+use)\s+(?:the\s+|a\s+)?repo[_ ]?map\b|repo[_ ]?map\s*(?:を|は)?\s*(?:使わ|使用しない|使用せず|なし|禁止)/i;

const NO_OVERVIEW_TOOLS = /\b(?:no|without|never|do not|don['’]?t|avoid|skip)\s+(?:(?:use|using|calling|call)\s+)?(?:any\s+)?tools?\b|\b(?:without reading|do not read|don['’]?t read)\s+(?:any\s+)?files\b|ツール(?:を|は)?(?:使わ|使用せず|使用しない|なし|禁止)|ファイルを読ま(?:ず|ない)/i;

/** Tools that change a file. Their calls can wait for the user. */
const EDIT_TOOLS = FILE_EDIT_TOOLS;
const CODE_EDIT_TOOLS = new Set(["write_file", "replace_lines", "edit_text"]);
const READ_ONLY_TOOLS = new Set([
	"read_file",
	"ask_user",
	"use_skill",
	"repo_map",
	"search_code",
	"calc_fixed",
	"calc_cordic",
	"calc_crc",
	"calc_numbers",
	"calc_float",
	"calc_sizing",
	"golden_compare",
	"csv_summary",
	"csv_plot",
	"wave_signals",
	"wave_window",
	"ip_search",
	"ip_pins",
	"ip_params",
	"wave_find",
	"wave_diff",
	"net_expect",
	"propose_workflow",
]);
const NET_REMOTE_TOOLS = new Set(["net_iperf", "net_counters", "net_capture", "net_latency"]);
/** Names what the turn verdict still lacks; the generic text when it names nothing. */
export function verificationReminder(verdict: import("./shared/api.ts").TurnVerdict): string {
	if (verdict.state === "not-run" || verdict.remaining.length === 0) return VERIFY_AFTER_EDIT_REMINDER;
	const need = verdict.remaining.join(" and ");
	const lead = verdict.state === "stale" ? `Files changed after the last check. Required ${need} has not run after the last edit.` : `Required ${need} has not run after the last edit.`;
	return `${lead} Run it now and fix failures if possible; if it cannot run, say exactly why instead of claiming verification.`;
}

/**
 * REL3-A6: the final chat answer for a finished factory run, from its recorded state and actual apply outcome. The lead
 * sentence is in the session's language; the recorded result keeps its paths, names and diffs verbatim.
 */
/** The Japanese lead's run status; the recorded result below it keeps the English log text verbatim. */
const FACTORY_STATUS_JA: Record<string, string> = { failed: "失敗しました", stopped: "停止しました", paused: "一時停止中です", done: "完了しました" };
export function factoryFinalText(final: import("./types.ts").FactoryFinal, ja = false): string {
	const lead = final.applied
		? (ja ? `ファクトリー実行 ${final.run}: 検証済みの変更を開いているプロジェクトに適用しました。` : `Factory run ${final.run}: verified, and applied to the open project.`)
		: final.applyError
			? (ja ? `ファクトリー実行 ${final.run}: 検証は通りましたが、適用は拒否されました。開いているプロジェクトは変更されていません。` : `Factory run ${final.run}: verified, but the apply was refused. The open project is unchanged.`)
			: final.verified
				? (ja ? `ファクトリー実行 ${final.run}: 検証済みです。適用していません。開いているプロジェクトは変更されていません。` : `Factory run ${final.run}: verified, not applied. The open project is unchanged.`)
				: (ja ? `ファクトリー実行 ${final.run}: ${FACTORY_STATUS_JA[final.status] ?? final.status}。検証されていません。何も適用していません。開いているプロジェクトは変更されていません。` : `Factory run ${final.run}: ${final.status}, not verified. Nothing was applied; the open project is unchanged.`);
	return `${lead}\n\n${ja ? factoryTextJa(final.text) : final.text}`;
}

const PROJECT_FILE_RE = /[\w./\\-]+\.(?:v|sv|vh|svh|vhd|vhdl|xdc|tcl|py|ts|json|md)\b/i;
/** A question or answer that names a project file, with no tool call yet in the turn: the answer would come from memory. */
/** True when the text names a file that exists in the folder; a plan that proposes a new file names none. */
function namesExistingFile(text: string, folder: string): boolean {
	for (const match of text.matchAll(new RegExp(PROJECT_FILE_RE.source, "gi"))) {
		const resolved = path.resolve(folder, match[0]);
		if (resolved.startsWith(folder) && existsSync(resolved)) return true;
	}
	// REL3-A6 / C1: a module named by its project file's stem ("sync_fifo") is that file too (Qwen3 invented a port).
	const words = new Set(text.match(/\b[A-Za-z_]\w{2,}\b/g) ?? []);
	return words.size > 0 && hdlStems(folder).some((stem) => words.has(stem));
}

/** Stems of the project's HDL files, from a bounded scan that skips generated Vivado folders. */
function hdlStems(folder: string): string[] {
	const stems: string[] = [];
	let seen = 0;
	const walk = (dir: string): void => {
		let entries;
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			if (++seen > 5000) return;
			if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name.toLowerCase()) && !GENERATED_DIR.test(entry.name)) walk(path.join(dir, entry.name)); }
			else if (/\.(?:v|sv|vhd|vhdl)$/i.test(entry.name)) stems.push(entry.name.replace(/\.[^.]+$/, ""));
		}
	};
	walk(folder);
	return stems;
}

export const READ_BEFORE_ANSWER_REMINDER = "You answered without reading the project files this question refers to. Use read_file on each file it names, then answer from what you read. Do not change any files unless asked.";

/** REL3-A6 K2: sent once when an answer says what a bench expects or shows without reading or running one this turn. */
export const BENCH_EVIDENCE_REMINDER = "Your answer says what a testbench expects or shows, but no bench was read or run in this turn. Find the bench that checks this behavior (search_code or repo_map give leads only), read it with read_file, then answer again citing its file and line. If there is none, say that no bench was read and that its expectation is unknown.";

export const VERIFY_AFTER_EDIT_REMINDER = "Source files changed, but no successful check ran after the last edit. Run the most relevant available test, build, lint, compile, or simulation command now. Fix failures if possible; if no check can run, explain the exact blocker instead of claiming verification.";
const MEMORY_CAP = 6000;

async function readMemoryFile(filePath: string, cap = MEMORY_CAP): Promise<string | null> {
	try {
		const raw = (await readFile(filePath, "utf8")).replace(/\r\n/g, "\n").trim();
		if (!raw) return null;
		if (raw.length <= cap) return raw;
		return `${raw.slice(0, cap)}\n(truncated to ${cap} characters)`;
	} catch {
		return null;
	}
}

/** Events with the same key are versions of one thing. Null: every event stands alone. */
function keyOf(event: SessionEvent): string | null {
	if ("id" in event) return `${event.type}:${event.id}`;
	if (event.type === "status" || event.type === "usage") return event.type;
	return null;
}

/** Add an event, or replace the earlier version of it. Tool-call ids are reused by some servers every turn, so steps and proposals only replace within the current turn. */
export function keepEvent(events: SessionEvent[], event: SessionEvent, turnStart: number): void {
	const key = keyOf(event);
	const from = event.type === "step" || event.type === "proposal" ? turnStart : 0;
	let same = -1;
	if (key !== null) for (let i = from; i < events.length; i++) if (keyOf(events[i]!) === key) { same = i; break; }
	if (same >= 0) events[same] = event;
	else events.push(event);
}

function targetOf(args: Record<string, unknown>): string {
	return String(args.path ?? args.files ?? args.agent ?? "");
}

export interface SessionSnapshot {
	events: readonly SessionEvent[];
	messages: AgentMessage[];
	counter: number;
	mode?: SessionMode;
	turn?: number;
}

export interface ResumableSession extends Session {
	setYolo(yolo: boolean): void;
	snapshot(): SessionSnapshot;
	restore(saved: SessionSnapshot): void;
	compact(): Promise<void>;
	close(): void;
	setMode?(mode: SessionMode): void;
	setEffort?(effort: ReasoningEffort | undefined): void;
	getMode?(): SessionMode;
	listCheckpoints?(): Promise<CheckpointSummary[]>;
	previewRestore?(turn: number): Promise<RestorePreview>;
	restoreCheckpoint?(turn: number, target: "files" | "chat" | "both", overwriteConflicts?: string[]): Promise<{ restored: string[]; skipped: string[]; notRestorable: string[] }>;
	proposeSkill?(walkthroughId: string, turn: number): Promise<LearnedSkillDraft>;
	onHistoryChange?: () => void;
}

export async function createSession(options: SessionOptions): Promise<ResumableSession> {
	let sessionBranch: string | undefined;
	if (options.branch) {
		const ws = path.resolve(options.workspace);
		if (!(await isRepo(ws))) throw new Error("Work on a branch requires a git repository.");
		if ((await changedFiles(ws)).length > 0) {
			throw new Error("Working tree has uncommitted changes. Commit or stash first.");
		}
		const shortId = options.id.replace(/[^a-z0-9._-]/gi, "-").toLowerCase().slice(0, 8) || "session";
		sessionBranch = `agent/${shortId}`;
		await createBranch(ws, sessionBranch);
	}
	const project = await loadProjectConfig(options.workspace);
	const projectCommandToolNames = !project.error
		? project.config.commands.filter((cmd) => cmd.agentTool).map((cmd) => cmd.name)
		: [];
	let runSubagent: SubagentRunner;
	let { agentFile, specs, systemPrompt, skillNotes, promptFor } = await loadAgent(options.agentDir, {
		editPolicy: options.editPolicy,
		globalSkillDirs: options.globalSkillDirs,
		agentsDirs: options.agentsDirs,
		cloud: options.cloud,
		hosts: options.hosts,
		runSubagent: (id, task, signal) => runSubagent(id, task, signal),
		projectToolNames: projectCommandToolNames,
		vivadoRoot: options.vivadoRoot,
		connectors: options.connectors,
		fetchFn: options.fetchFn,
		chat: true,
	});
	const actPromptBody = promptFor(new Set(specs.map((spec) => spec.name)));
	const mcpLibrary = options.mcpServers ?? (options.configLocalPath ? await loadMcpLibrary(undefined, options.configLocalPath) : []);
	const mcpResolved = resolveAgentMcpEntries(agentFile.mcp, mcpLibrary);
	const resolvedMcp = mcpResolved.servers.some((server) => server.enabled)
		? await resolveMcpServersEnv(mcpResolved.servers, path.basename(options.agentDir), options.configLocalPath)
		: undefined;
	const mcp = resolvedMcp ? await connectMcp(resolvedMcp, { cwd: options.agentDir, closeOnExit: true, reservedNames: [INVALID_CALL, ...specs.map((spec) => spec.name)] }) : undefined;
	const mcpNames = new Set(mcp?.tools.map((spec) => spec.name));
	try {
		const notesLimit = options.notesLimit && options.notesLimit > 0 ? options.notesLimit : MAX_NOTES_CHARS;
		const notesTool = createUpdateNotesTool(notesLimit);
		const existingNotesIdx = specs.findIndex((spec) => spec.name === updateNotes.name);
		if (existingNotesIdx < 0) {
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp([...specs, notesTool]));
			specs.push(notesTool);
		} else if (notesLimit !== MAX_NOTES_CHARS) {
			const nextSpecs = specs.map((spec, i) => (i === existingNotesIdx ? notesTool : spec));
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp(nextSpecs));
			specs = nextSpecs;
		}
		if (mcp?.tools.length) {
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp([...specs, ...mcp.tools]));
			specs.push(...mcp.tools);
		}
		const recentFiles: string[] = [];
		const noteRecentFile = (relPath: string) => {
			const clean = relPath.replace(/\\/g, "/").trim();
			if (!clean) return;
			const idx = recentFiles.indexOf(clean);
			if (idx >= 0) recentFiles.splice(idx, 1);
			recentFiles.unshift(clean);
			if (recentFiles.length > 20) recentFiles.pop();
		};
		if (agentFile.tools.includes("repo_map") &&!specs.some((spec) => spec.name === "repo_map")) {
			const repoMapSpec = createRepoMapTool(() => recentFiles);
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp([...specs, repoMapSpec]));
			specs.push(repoMapSpec);
		}
		if (agentFile.tools.includes("run_workflow") && options.runWorkflow && !specs.some((spec) => spec.name === "run_workflow")) {
			const runWfSpec: ToolSpec = {
				name: "run_workflow",
				summary: "Run a saved workflow on this project and wait for its result. For a factory task the user asked for, omit workflow and the harness prepares it from the open Vivado project.",
				args: [
					{ name: "workflow", type: "string", required: false, help: "Saved workflow id. Omit for a factory task from the open Vivado project." },
					{ name: "task", type: "string", required: true, help: "Task text for {task}" },
					{ name: "project", type: "string", required: false, help: "Vivado .xpr path the user chose when the folder holds several" },
					{ name: "target", type: "string", required: false, help: "The wrapper or child instance path the user chose to change, when asked" },
					{ name: "fromStep", type: "string", required: false, help: "Optional step id or 1-based index to start from" },
					{ name: "toStep", type: "string", required: false, help: "Optional step id or 1-based index to stop after" },
				],
				// REL3-A6: an approved run is timed by its own step budgets and can be cancelled from chat; the chat turn's
				// time limit stops while it runs, so a long local-model repair is not cut off mid-step.
				run: async (args, toolCtx) => { deadline?.hold(); try { return await options.runWorkflow!({
					workflow: String(args.workflow ?? ""),
					task: String(args.task ?? ""),
					...(typeof args.project === "string" && args.project.trim() ? { project: args.project } : {}),
					...(typeof args.target === "string" && args.target.trim() ? { target: args.target.trim() } : {}),
					...requestFindings(args),
					...takeApprovedPlan(args),
					...(args.fromStep !== undefined ? { fromStep: args.fromStep } : {}),
					...(args.toStep !== undefined ? { toStep: args.toStep } : {}),
				}, toolCtx.signal, { ...applyHooks(args), onRun: (run, steps) => { liveFactoryRun = { run, steps }; } }); } finally { deadline?.release(); } },
			};
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp([...specs, runWfSpec]));
			specs.push(runWfSpec);
		}
		// REL3-J: Agent findings sent before the user's request reach the factory task only for that same request, never
		// from a model argument. The engine checks them against the current files; they never change scope or approval.
		const requestFindings = (args: Record<string, unknown>) => {
			const asked = String(args.task ?? "").replace(/\r\n/g, "\n").trim();
			// K3: a task the user's answer continued keeps the copy captured with the original request; the engine
			// rechecks its file revisions at preview and at dispatch, so a file changed meanwhile withholds it.
			if (activeRequest && carriedFindings?.owner === activeRequest.id && carriedFindings.task === asked) return carriedFindings.findings ? { findings: carriedFindings.findings } : {};
			if (!activeRequest || asked !== activeRequest.request.replace(/\r\n/g, "\n").trim()) return {};
			const findings = handoffFindingsOf(turnPrompt, activeRequest.request);
			return findings ? { findings } : {};
		};
		// The fingerprint of each approved factory plan, keyed by the call's task and project.
		const approvedPlans = new Map<string, string>();
		const planKey = (args: Record<string, unknown>) => JSON.stringify([String(args.task ?? ""), String(args.project ?? "").trim(), String(args.target ?? "").trim()]);
		const takeApprovedPlan = (args: Record<string, unknown>) => {
			const fingerprint = approvedPlans.get(planKey(args));
			approvedPlans.delete(planKey(args));
			return fingerprint ? { approvedPlan: fingerprint } : {};
		};
		// REL3-H3: the factory run a run_workflow call is executing, so chat can ask its status or cancel it while it works.
		let liveFactoryRun: { run: import("./shared/engine.ts").WorkflowRun; steps: { id: string; name: string }[] } | undefined;
		// Applying a verified factory change to the open project always asks (unless the user chose yolo), on the call's own card.
		const workflowCalls = new Map<string, string>();
		const applyHooks = (args: Record<string, unknown>) => {
			const id = workflowCalls.get(planKey(args));
			workflowCalls.delete(planKey(args));
			return id ? { approveApply: (summary: string) => requestApproval({ type: "proposal", id, path: "run_workflow: apply", kind: "command", label: "Apply verified changes", command: summary, isNew: false, diff: lineDiff("", summary) }, true) } : {};
		};
		const pendingWorkflowDrafts: import("./shared/api.ts").DraftWorkflowSuccess[] = [];
		if (agentFile.tools.includes("propose_workflow") && options.proposeWorkflow && !specs.some((spec) => spec.name === "propose_workflow")) {
			const proposeWfSpec: ToolSpec = {
				name: "propose_workflow",
				summary: "Draft a workflow from a goal for the user to review and save in Workflows.",
				args: [
					{ name: "goal", type: "string", required: true, help: "Plain-English description of what the workflow should do" },
				],
				run: async (args, toolCtx) => {
					const out = await options.proposeWorkflow!(String(args.goal ?? ""), toolCtx.signal);
					if (out.ok && out.workflowDraft) pendingWorkflowDrafts.push(out.workflowDraft);
					return { ok: out.ok, text: out.text };
				},
			};
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp([...specs, proposeWfSpec]));
			specs.push(proposeWfSpec);
		}
		const existingNames = new Set([INVALID_CALL, ...specs.map((spec) => spec.name)]);
		const projectTools = !project.error
			? buildProjectCommandTools(project.config).filter((spec) => !existingNames.has(spec.name))
			: [];
		const projectToolNames = new Set(projectTools.map((spec) => spec.name));
		if (projectTools.length) {
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp([...specs, ...projectTools]));
			specs.push(...projectTools);
		}
		// Which folder is open, so "this project", "here" and "the folder" mean something to the model.
		const folderPath = path.resolve(options.workspace);
		if (options.responseLanguage === "ja") systemPrompt += "\n\nRespond to the user in Japanese. Keep code, tool calls, commands, paths, identifiers and raw output unchanged.";
		systemPrompt += `\n\n## Open folder\nThe user has this folder open: ${folderPath} (named "${path.basename(folderPath)}"). File tools and commands work inside it; use paths relative to it.`;
		const projectInstructions = await readMemoryFile(path.join(options.workspace, "AGENTS.md"));
		if (projectInstructions) systemPrompt += `\n\n## Project instructions\n${projectInstructions}`;
		// The desktop UI opts in by default, while API/CLI callers that omit this
		// newer field retain the smaller legacy prompt.
		let projectProfile = "";
		const buildProfile = () => buildProjectContext(options.workspace, { inspection: {
			scratchDir: path.join(options.runsDir, options.id, "vivado-inspection"), timeoutMs: 30_000,
			...(options.vivadoRoot ? { vivado: path.join(options.vivadoRoot, "bin", process.platform === "win32" ? "vivado.bat" : "vivado") } : {}),
		} });
		if (options.projectContext === true) {
			const projectContext = await buildProfile();
			projectProfile = projectContext.text;
			systemPrompt += `\n\n${projectProfile}\n\n${CODING_WORKFLOW_GUIDANCE}`;
		}
		const initialProjectProfile = projectProfile;
		let profileDirty = false;
		const projectNotes = options.loadNotes === false
			? null
			: await readMemoryFile(path.join(options.workspace, NOTES_PATH), notesLimit);
		if (projectNotes) systemPrompt += `\n\n## Project notes\n${projectNotes}`;
		if (options.continueFrom) {
			systemPrompt += `\n\n## Earlier session: ${options.continueFrom.title}\n${options.continueFrom.summary}`;
		}
		if (options.factory && (!specs.some((spec) => spec.name === "run_workflow") || !options.previewWorkflow)) {
			throw new Error("FPGA Factory is not available with this agent: it needs the run_workflow tool and automatic factory preparation.");
		}
		const allSpecs = [...specs];
		// REL3-F: a Factory session never edits project files itself; the factory's own workers do, on an isolated candidate.
		const actSpecs = options.factory ? allSpecs.filter((spec) => READ_ONLY_TOOLS.has(spec.name) || spec.name === "run_workflow") : allSpecs;
		const planSpecs = allSpecs.filter((spec) => READ_ONLY_TOOLS.has(spec.name));
		if (options.factory) {
			systemPrompt = systemPrompt.replace(renderToolHelp(allSpecs), () => renderToolHelp(actSpecs)).replace(actPromptBody, () => promptFor(new Set(actSpecs.map((spec) => spec.name))))
				+ "\n\n## FPGA Factory\nThe user chose FPGA Factory. When the user asks to change, add, debug or verify something in the open project, call run_workflow once, with no workflow and with task set to the user's message exactly as they wrote it (do not shorten, translate or reword it). The harness prepares the task from the open Vivado project and shows the plan to the user before anything runs."
				+ " Answer questions, explanations and status requests yourself without calling run_workflow. If the request is unclear, ask one short question first. If run_workflow lists several Vivado projects, ask the user which one, then call it again with project set to their choice and the same task. You cannot edit files yourself in this session.";
		}
		const actSystemPrompt = systemPrompt;
		const planSystemPrompt = systemPrompt.replace(renderToolHelp(actSpecs), () => renderToolHelp(planSpecs)).replace(actPromptBody, () => promptFor(new Set(planSpecs.map((spec) => spec.name))))
			+ "\n\n## Plan mode (on now)\nThe user wants a plan first, not the change. Writing and command tools are switched off on purpose, so do not try to call them and do not say you cannot do the task."
			+ " Read files if you need to, then reply in plain text with a numbered task list: each step names the file to create or change, what to put in it, and the check to run afterwards (build, lint or simulation)."
			+ " The user approves the plan, and then you carry it out with all tools.";
		// REL3-A6 K1: what this accepted turn may do, from the user's own request.
		let turnScope: TurnScope = "any";
		// A broad project-overview question in the fpga agent: one controller per accepted request, with a bounded tool budget.
		const overviewMaxCalls = agentFile.maxTurns ?? 40;
		let overview: { turn: number; controller: ProjectOverview; routed: boolean; final: "none" | "asked" | "done"; refusals: number; noTools: boolean } | undefined;
		// REL3-A6 K1: an explanation turn is told only its inspection tools, as plan mode is; a no-edit turn, its checks.
		const scopedPrompt = (allowed: typeof actSpecs, note: string) => systemPrompt.replace(renderToolHelp(actSpecs), () => renderToolHelp(allowed)).replace(actPromptBody, () => promptFor(new Set(allowed.map((spec) => spec.name)))) + note;
		const explainSystemPrompt = scopedPrompt(planSpecs, "\n\n## This turn: explanation only\nThe user asked a question, not for a change. Writing, command and workflow tools are off for this turn. Read what you need, answer with the file and line you saw, and say what is still unknown. Do not say what a testbench expects or shows unless you read or ran it in this turn. Suggest any change in words only.");
		const noEditSystemPrompt = scopedPrompt(actSpecs.filter((spec) => !EDIT_TOOLS.has(spec.name) && spec.name !== "run_workflow"), "\n\n## This turn: no changes\nThe user asked you not to change anything. File-writing and workflow tools are off for this turn. Run checks if they help, then report what you found.");
		let mode: SessionMode = options.mode ?? "act";
		const activeSpecs = [...(mode === "plan" ? planSpecs : actSpecs)];
		const activePrompt = () => {
			const prompt = mode === "plan" ? planSystemPrompt : turnScope === "explain" ? explainSystemPrompt : turnScope === "no-edit" ? noEditSystemPrompt : actSystemPrompt;
			return withProfile(overview ? prompt + "\n\n" + overview.controller.guidance : prompt);
		};
		function withProfile(prompt: string): string {
			return initialProjectProfile ? prompt.replace(initialProjectProfile, () => projectProfile) : prompt;
		}
		/** A project overview: the fpga agent, a broad question about the open project, and no change asked for. */
		const isOverviewTurn = (request: string): boolean => {
			if (options.factory || path.basename(options.agentDir) !== "fpga" || !isProjectOverview(request)) return false;
			const operation = operationOf(request);
			return operation === "read-only" || operation === "unclear" || turnScopeOf(request) === "no-edit";
		};
		/** The scope of an accepted request; an overview gets a new controller once per request and explanation-only tools. */
		const scopeFor = (owner: number, request: string): TurnScope => {
			if (!isOverviewTurn(request)) {
				overview = undefined;
				return options.factory ? "any" : turnScopeOf(request);
			}
			if (overview?.turn !== owner) overview = {
				turn: owner, controller: new ProjectOverview(overviewMaxCalls, options.responseLanguage === "ja"),
				routed: false, final: "none", refusals: 0, noTools: NO_OVERVIEW_TOOLS.test(request),
			};
			return "explain";
		};
		/** The overview's tool budget is spent: the controller is done, the last slot is reserved, or calls keep being refused. */
		const overviewSpent = (): boolean => !!overview && (overview.noTools || overview.controller.finish || guard.allowed >= Math.max(1, overviewMaxCalls - 1) || guard.blocked >= 2 || overview.refusals >= 2);
		/** The final overview answer gets no further reminder model calls; K2 then withholds unsupported bench claims directly. */
		const settleOverviewReminders = () => { reminded = readReminded = benchReminded = verificationReminded = true; };
		const hostManager = new HostManager(path.resolve(options.workspace));
		const ctx: ProtectedContext & HostToolContext & { smallFileLines?: number; hostCallApproved?: boolean; vivadoRoot?: string } = {
			smallFileLines: agentFile.smallFileLines,
			protect: options.protect,
			workspace: path.resolve(options.workspace),
			exec: options.exec ?? realExec,
			commands: options.commands,
			notesLimit,
			vivadoLogDigest: options.vivadoLogDigest,
			vivadoRoot: options.vivadoRoot,
			errorLibrary: makeLibraryContext({ hints: options.errorLibraryHints, collect: options.collectErrorCandidates, runId: options.id }),
			hosts: options.hosts,
			askRemote: options.askRemote,
			hostManager,
		};
		// Per-session reasoning effort overrides the server's extra.reasoning_effort; undefined keeps the server config.
		let effort = options.effort;
		let escalated = false;
		const withEffort = (server: ServerConfig): ServerConfig => effort ? { ...server, extra: { ...server.extra, reasoning_effort: effort } } : server;
		let currentServer = withEffort(options.server);
		let currentServerName = options.serverName ?? options.server.baseUrl;
		const trace = createTrace(options.runsDir, `${path.basename(options.agentDir)}-session`);
		// REL3-F: Traces name what the session actually is.
		const traceAgent = options.factory ? "FPGA Factory" : agentFile.name;
		trace.write({ type: "run_start", sessionId: options.id, agent: traceAgent, server: currentServerName, model: currentServer.model, workspace: ctx.workspace, promptChars: activePrompt().length, systemPrompt: activePrompt() });

		trace.updateSummary?.({ sessionId: options.id, agent: traceAgent, server: currentServerName, model: currentServer.model, task: "" });
		const events: SessionEvent[] = [];
		const listeners = new Set<(event: SessionEvent) => void>();
		let askFirst = options.askFirst;
		let yolo = options.yolo === true;
		let busy = false;
		let finalizing = false;
		const afterFinalization: { text: string; turn: number; start: number }[] = [];
		let guard = new LoopGuard({ maxCalls: agentFile.maxTurns ?? 40 });
		const failureDebug = new FailureDebugger();
		let counter = 0;
		let turn = 0;
		let activeTurn = 0;
		const requestOwners = new WeakMap<AgentMessage, { turn: number; text: string; userEventId: string; eventIndex: number; time: string; request?: string }>();
		// REL3-G1: the request being executed, with what the user typed apart from Work's context, so a factory dispatch belongs to it.
		let activeRequest: { id: string; turn: number; request: string } | undefined;
		let factoryDispatchedFor: string | undefined;
		/** The request whose first reply the harness wrote as a run_workflow call; once per request. */
		let factoryRoutedFor: string | undefined;
		// A factory task waiting for the user to pick one of these Vivado projects; only the next request may continue it, once.
		let pendingProject: { turn: number; task: string; candidates: string[]; choice: "project" | "target"; project?: string; findings?: import("./shared/handoff.ts").HandoffFindings } | undefined;
		// REL3-A6 K3: the reviewed findings of a task continued by the user's validated answer, for that answer's request only.
		let carriedFindings: { owner: string; task: string; findings?: import("./shared/handoff.ts").HandoffFindings } | undefined;
		const cancelledRequests = new WeakSet<AgentMessage>();
		const cpDir = checkpointsDir(options.runsDir, options.id);
		let pendingCheckpointInit: Promise<void> = Promise.resolve();
		const notRestorableCalls = new Set<string>();
		let executionGenerationMs: number | null = 0;
		let executionUsageEstimated = false;
		let modelCalls = 0;
		const totals = { questions: 0, unanswered: 0 };
		let outputTokens = 0;
		let lastContextTokens = 0;
		let saved = false;
		let reminded = false;
		let verificationReminded = false;
		let readReminded = false;
		let benchReminded = false;
		const unreadAnswers = new WeakSet<AgentMessage>();
		let turnPrompt = "";
		const summarizer: Summarizer = options.summarizer ?? ((prompt) => createSummarizer(currentServer, options.fetchFn)(prompt));
		let compaction: { upToCount: number; summary: AgentMessage } | undefined;
		/** After a failed summary, trim only until the conversation has grown this far, instead of failing again every turn. */
		let summaryPausedUntil = 0;
		const applyCompaction = (messages: AgentMessage[]): AgentMessage[] => {
			if (!compaction || messages.length <= compaction.upToCount) return messages;
			const firstUser = messages.findIndex((m) => m.role === "user");
			const prefix = messages.slice(0, compaction.upToCount).filter((m, idx) => m.role === "system" || idx === firstUser);
			return [...prefix, compaction.summary, ...messages.slice(compaction.upToCount)];
		};
		// REL3-G: from the tools act mode really offers; a Factory session has no edit tool, so it never gets the save reminder.
		const canWrite = actSpecs.some((spec) => CODE_EDIT_TOOLS.has(spec.name));
		/** Reasoning and notes of the reply that made the current tool call. */
		let thinking = "";
		const waiting = new Map<string, (accept: boolean) => void>();
		/** Why a call did not run, by tool call id. */
		const refused = new Map<string, StepStatus>();
		const steps = new Map<string, Extract<SessionEvent, { type: "step" }>>();
		const proposals = new Map<string, Extract<SessionEvent, { type: "proposal" }>>();
		/** Contents of each file a call may write, taken just before it runs. */
		const plannedBefore = new Map<string, Map<string, string | null>>();
		/** Paths whose contents really changed, per edit call. */
		const actualChanges = new Map<string, string[]>();

		/** True while restore() feeds saved events back: they already happened and are not traced again. */
		let replaying = false;
		let currentTurnStart = 0;
		let executionModelStart = 0;
		let executionOutputStart = 0;
		let executionStartMs = Date.now();
		const executionMetrics = (owner: number) => {
			const tokens = outputTokens - executionOutputStart;
			const speed = executionGenerationMs !== null && executionGenerationMs > 0 && tokens > 0
				? Math.round(tokens / (executionGenerationMs / 1000) * 10) / 10 : undefined;
			return { turn: owner, checkpoint: `turn ${owner}`, task: turnPrompt,
				server: currentServerName, model: currentServer.model,
				modelCalls: modelCalls - executionModelStart, outputTokens: tokens, contextTokens: modelCalls > executionModelStart ? lastContextTokens : 0,
				seconds: Math.round(Math.max(0, Date.now() - executionStartMs) / 100) / 10,
				...(executionUsageEstimated ? { usageEstimated: true } : {}),
				...(speed !== undefined ? { tokensPerSec: speed } : {}),
			};
		};
		const executionWalkthrough = (owner: number, end = events.length) => {
			return buildWalkthrough({
				id: nextId("w"), events: events.slice(currentTurnStart, end),
				...executionMetrics(owner), checkTools: projectToolNames,
				...(project.config.requiredChecks ? { requiredChecks: project.config.requiredChecks } : {}),
				...(owner > 0 ? { checkpoint: `turn ${owner}` } : {}),
			});
		};
		const publishExecution = (owner: number, wt: ReturnType<typeof buildWalkthrough>, running: boolean) => {
			const execution = { ...executionMetrics(owner), ...(wt ? { seconds: wt.seconds } : {}) };
			// Keep cumulative counters at their historical keys. The optional execution
			// snapshot is the same owner/range as the walkthrough, including no evidence.
			trace.updateSummary?.({ sessionId: options.id, agent: traceAgent, ...execution,
				modelCalls, outputTokens, ...totals, running, execution, verification: wt?.evidence ?? null });
		};
		const emit = (event: SessionEvent) => {
			// Acceptance order can advance while an earlier tool is awaiting approval.
			// Persist execution ownership so restore does not discard that earlier work.
			if (!replaying && activeTurn > 0 && event.turn === undefined && !["status", "usage", "stream", "speculative"].includes(event.type)) event = { ...event, turn: activeTurn };
			// Approvals are kept in the trace too, small: no diff.
			if (event.type === "proposal" && !replaying) trace.write({ type: "proposal", id: event.id, kind: event.kind ?? "edit", path: event.path, ...(event.label ? { label: event.label } : {}), ...(event.command ? { command: event.command.slice(0, 500) } : {}), state: event.state, isNew: event.isNew });
			// Live text is not kept: a browser that connects later only needs the results.
			if (event.type !== "stream") {
				// An update replaces the earlier event with the same key and keeps its place,
				// so the kept list is the current picture, not the whole history.
				if (event.type === "user" && replaying) currentTurnStart = events.length;
				keepEvent(events, event, currentTurnStart);
			}
			for (const listener of [...listeners]) {
				try {
					listener(event);
				} catch {
					// A broken listener must not stop the agent.
				}
			}
		};
		const nextId = (prefix: string) => `${prefix}${++counter}`;
		const requestApproval = async (request: Omit<Extract<SessionEvent, { type: "proposal" }>, "state">, ask: boolean): Promise<boolean> => {
			const proposal = { ...request, state: ask && !yolo ? "pending" as const : "accepted" as const };
			proposals.set(proposal.id, proposal);
			if (proposal.state === "accepted") {
				emit(proposal);
				return true;
			}
			const decision = new Promise<boolean>((resolve) => waiting.set(proposal.id, resolve));
			const step = steps.get(proposal.id);
			if (step) emit({ ...step, status: "waiting" });
			emit({ type: "status", state: "waiting" });
			emit(proposal);
			const accepted = await decision;
			waiting.delete(proposal.id);
			emit({ ...proposal, state: accepted ? "accepted" : "rejected" });
			if (busy) emit({ type: "status", state: "working" });
			if (accepted && step) emit({ ...step, status: "running" });
			return accepted;
		};
		const note = (text: string, tone: "info" | "bad" = "info", details?: string) => emit({ type: "note", id: nextId("n"), text, tone, ...(details ? { details } : {}) });
		// A guard's instruction goes to the model verbatim; the feed shows it in the session's language.
		const guardNote = (instruction: string, ja: string) => note(options.responseLanguage === "ja" ? ja : instruction);
		let progressClosed = false;
		let progressTimer: ReturnType<typeof setTimeout> | undefined;
		const buildOwners = new Map<string, number>();
		const showBuildProgress = (job: JobRecord) => {
			if (progressClosed) return;
			const dir = resolveInWorkspace(ctx.workspace, job.dir);
			if (!dir.ok) return;
			const evidence = buildJobEvidence(ctx.workspace, dir.abs, job);
			const origin = events.find(e => e.type === "step" && e.tool === "vivado_build" && e.buildEvidence?.jobId === job.id && e.buildEvidence.attempt === job.attempt);
			const previous = events.find(e => e.type === "note" && e.id === `vivado-job:${job.id}`);
			// Polls and recovered jobs may outlive the chat request. Unknown legacy
			// ownership stays unowned; a later question must not acquire the job.
			const owner = origin?.turn ?? buildOwners.get(job.id) ?? previous?.turn ?? 0;
			emit({ type: "note", id: `vivado-job:${job.id}`, turn: owner, tone: evidence.status === "failed" ? "bad" : "info", text: `Vivado ${job.id}: ${job.state} · ${job.stage || "queued"} · verification ${evidence.status}`, details: evidence.reasons.join("\n") });
		};
		const refreshBuildProgress = async () => {
			if (progressClosed) return;
			if (progressTimer) clearTimeout(progressTimer);
			const jobs = await recoverJobs(ctx.workspace);
			jobs.forEach(showBuildProgress);
			if (!progressClosed && jobs.some(j => j.state === "running" || j.state === "queued")) {
				progressTimer = setTimeout(() => { void refreshBuildProgress().catch(() => undefined); }, 2000);
				progressTimer.unref();
			}
		};
		ctx.onBuildProgress = job => {
			if (!buildOwners.has(job.id)) buildOwners.set(job.id, activeTurn);
			showBuildProgress(job);
		};
		await refreshBuildProgress();
		if (options.continueFrom) {
			note(`Continuing from ${options.continueFrom.title}`, "info", options.continueFrom.summary);
		}
		for (const text of skillNotes) {
			trace.write({ type: "note", text });
			note(text, "bad");
		}
		for (const text of [...mcpResolved.problems, ...(mcp?.problems ?? [])]) {
			trace.write({ type: "note", text });
			note(text, "bad");
		}
		let deadline: ReturnType<typeof createDeadline> | undefined;
		let pendingQuestion: { id: string; event: Extract<SessionEvent, { type: "question" }>; resolve: (text: string | undefined) => void } | undefined;
		const questions = createQuestionHandler({
			maxQuestions: agentFile.maxQuestions, trace,
			onWait: (waiting) => waiting ? deadline?.pause() : deadline?.resume(),
			onQuestion: (question) => new Promise((resolve) => {
				const id = nextId("q");
				const event: Extract<SessionEvent, { type: "question" }> = { type: "question", id, ...question, answer: null, pending: true };
				if (yolo && question.kind === "cloud_preview") {
					emit({ ...event, answer: "Send", pending: false });
					resolve("Send");
					return;
				}
				pendingQuestion = { id, event, resolve };
				emit({ type: "status", state: "waiting" });
				if (pendingQuestion?.id === id) emit(event);
			}),
		});
		ctx.onQuestion = async (question, signal) => {
			try { return await questions.ask(question, signal); }
			finally {
				if (pendingQuestion) finishAnswer(pendingQuestion.id, undefined);
				if (busy) emit({ type: "status", state: "working" });
			}
		};
		function finishAnswer(id: string, text: string | undefined): boolean {
			if (pendingQuestion?.id !== id) return false;
			const pending = pendingQuestion;
			pendingQuestion = undefined;
			emit({ ...pending.event, answer: text ?? null, pending: false });
			pending.resolve(text);
			return true;
		}
		runSubagent = createSubagentRunner({ ...options, task: "", onStep: (line) => note(line) }, trace,
			() => deadline?.remaining());

		const makeStream = (server: ServerConfig, tools: typeof activeSpecs = activeSpecs) => createStreamFn({
			server,
			serverId: !escalated ? options.serverId : undefined,
			speculativeDecoding: options.speculativeDecoding,
			onSpeculativeStatus: (status) => {
				emit({ type: "speculative", ...status });
				if (status.statusLine) note(status.statusLine);
			},
			tools,
			trace: { ...trace, write(event) {
				// Reuse the adapter's measured per-response generation intervals; wall
				// time between tool calls and other requests is not generation time.
				if (event.type === "response") {
					if (event.usageEstimated === true) executionUsageEstimated = true;
					if (event.usageReported === false || event.usageEstimated === true || typeof event.genTokPerSec !== "number" || !Number.isFinite(event.genTokPerSec) || event.genTokPerSec <= 0 || typeof event.outputTokens !== "number") executionGenerationMs = null;
					else if (executionGenerationMs !== null) executionGenerationMs += event.outputTokens / event.genTokPerSec * 1000;
				}
				trace.write(event);
			} },
			fetchFn: options.fetchFn,
			onDelta: (kind, delta) => {
				emit({ type: "stream", kind, delta });
			},
		});
		let currentStreamFn = makeStream(currentServer);
		const escalation = new EscalationTracker({
			enabled: options.escalate === true && Boolean(options.servers),
			candidates: agentFile.escalate ?? [],
			servers: options.servers ?? {},
			currentServerName,
			currentServer,
			projectToolNames,
			fetchFn: options.fetchFn,
			onLog: (line) => {
				trace.write({ type: "note", text: line });
				note(line);
			},
		});

		const agent = new Agent({
			initialState: {
				systemPrompt: activePrompt(),
				model: makeModel(currentServer),
				tools: [...activeSpecs.map((spec) => toAgentTool(spec, ctx)), invalidTool],
			},
			streamFn: (model, context, streamOptions) => {
				// REL3-G: an explicit change, debug or verify request (or REL3-H3: continuing a stopped run) in a Factory session goes to run_workflow without
				// depending on the model choosing it (measured with qwen3:8b). The call carries the user's exact words and
				// passes the same owner, preview, approval and once-per-request gates; the model still writes the reply.
				const owner = activeRequest;
				// REL3-A6 A: the user's reply to "which definition?" names one offered target; the pending task continues with it.
				const choice = options.factory && mode !== "plan" && owner && factoryRoutedFor !== owner.id && context.messages.at(-1)?.role === "user"
					&& pendingProject?.choice === "target" && pendingProject.turn === owner.turn - 1 ? chosenTarget(owner.request, pendingProject.candidates) : undefined;
				if (choice && owner) {
					factoryRoutedFor = owner.id;
					trace.write({ type: "note", text: `Factory request continued with the target the user named: ${choice}.` });
					return scriptedToolCallStream(model, { id: `factory-route-${owner.id}`, name: "run_workflow", arguments: { task: pendingProject!.task, target: choice, ...(pendingProject!.project ? { project: pendingProject!.project } : {}) } });
				}
				if (options.factory && mode !== "plan" && owner && factoryRoutedFor !== owner.id && context.messages.at(-1)?.role === "user"
					&& (["modify", "debug", "verify"].includes(operationOf(owner.request)) || continuationOf(owner.request) || retryOf(owner.request))) {
					factoryRoutedFor = owner.id;
					trace.write({ type: "note", text: "Factory request routed to run_workflow by the harness." });
					return scriptedToolCallStream(model, { id: `factory-route-${owner.id}`, name: "run_workflow", arguments: { task: owner.request } });
				}
				// REL3-A6: a finished factory run ends the turn with its recorded result. A model paraphrase claimed an unapplied
				// change was applied (l-oss10) and recommended a rejected edit (l-oss11).
				const last = context.messages.at(-1) as { role?: string; toolName?: string; details?: { factoryFinal?: import("./types.ts").FactoryFinal } } | undefined;
				if (last?.role === "toolResult" && last.toolName === "run_workflow" && last.details?.factoryFinal) {
					trace.write({ type: "note", text: "Factory result reported by the harness." });
					return scriptedTextStream(model, factoryFinalText(last.details.factoryFinal, options.responseLanguage === "ja"));
				}
				// Project overview: after the one summary call, anything further (it asked for a tool) is the evidence gathered so far.
				if (overview && overview.final !== "none") {
					overview.final = "done";
					settleOverviewReminders();
					trace.write({ type: "note", text: "Project overview: the final summary asked for a tool; the harness reported the evidence gathered." });
					return scriptedTextStream(model, overview.controller.partial());
				}
				// Project overview: the request's first reply is one real repo_map call, through every tool gate.
				if (overview && !overview.routed && !overviewSpent() && context.messages.at(-1)?.role === "user" && activeSpecs.some((spec) => spec.name === "repo_map")
					&& !REPO_MAP_REFUSED.test(activeRequest?.request ?? turnPrompt)) {
					overview.routed = true;
					trace.write({ type: "note", text: "Project overview: repo_map routed by the harness." });
					return scriptedToolCallStream(model, { id: `overview-map-${overview.turn}`, name: "repo_map", arguments: {} });
				}
				// The agent core records a tool-set change (plan mode, K1 turn scope) as an extra empty system message; only the
				// first system message carries the prompt, so the prompt is sent once.
				const firstSystem = context.messages.findIndex((m) => m.role === "system");
				const kept = context.messages.filter((m, i) => !(m.role === "system" && i !== firstSystem && !(typeof m.content === "string" ? m.content : "").trim()));
				// Project overview: when the budget is spent, one real model call with no tools writes the answer from the evidence.
				if (overview && overviewSpent()) {
					overview.final = "asked";
					settleOverviewReminders();
					const reason = overview.noTools ? "tools declined" : overview.controller.finishReason ?? "guard or refusal limit";
					trace.write({ type: "note", text: `Project overview: ${reason} after ${guard.allowed} calls; one final summary call without tools.` });
					const finalPrompt = withProfile(scopedPrompt([], "\n\n" + overview.controller.finalInstruction));
					const messages = kept.map((m) => m.role === "system" ? { ...m, content: finalPrompt } : m);
					return makeStream(currentServer, [])(model, { ...context, messages }, streamOptions);
				}
				const messages = kept.map((m) => m.role === "system" ? { ...m, content: activePrompt() } : m);
				return currentStreamFn(model, { ...context, messages }, streamOptions);
			},
			toolExecution: "sequential",
			transformContext: async (messages) => {
					messages = messages.filter(message => !unreadAnswers.has(message) && !cancelledRequests.has(message));
					if (profileDirty && options.projectContext === true) {
						projectProfile = (await buildProfile()).text;
						profileDirty = false;
					}
					if (agentFile.trimContext === false) {
						if (overview && estimateMessagesTokens(messages, activePrompt()) > (currentServer.contextTokens ?? DEFAULT_CONTEXT_TOKENS) * 0.85) {
							overview.controller.noteContextPressure();
						}
						return messages;
					}
					const promptNow = activePrompt();
					const base = applyCompaction(trimContext(messages));
					const budget = currentServer.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
					// REL3-A6 / C1: the current request survives fitting; the session's first one was the only request kept before.
					const current = base.findLast((message) => requestOwners.has(message));
					const keep = current ? [current] : [];
					if (estimateMessagesTokens(base, promptNow) <= Math.floor(budget * 0.85)) {
						return fitContext(base, { budget, systemPrompt: promptNow, keep });
					}
					overview?.controller.noteContextPressure();
					const result = await compactContext(base, { budget, systemPrompt: promptNow, summarizer, skipSummary: messages.length < summaryPausedUntil, keep });
					if (result.compacted && result.summaryMessage && result.tailStart !== undefined) {
						const keptTail = base.length - result.tailStart;
						compaction = { upToCount: Math.max(0, messages.length - keptTail), summary: result.summaryMessage };
						const text = `Context compacted: ${result.beforeTokens} → ${result.afterTokens} tokens`;
						note(text);
						trace.write({ type: "note", text });
					} else if (result.failed) {
						summaryPausedUntil = messages.length + 10;
						const text = "Context compaction failed; trimmed older messages.";
						note(text, "bad", result.error);
						trace.write({ type: "note", text, ...(result.error ? { error: result.error } : {}) });
					}
					return result.messages;
				},
			afterToolCall: async ({ toolCall, args, result, isError }) => {
				const before = plannedBefore.get(toolCall.id);
				plannedBefore.delete(toolCall.id);
				if (before) actualChanges.set(toolCall.id, await changedSince(ctx, before));
				let text = result.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
				let changed = false;
				// Project overview: the controller sees every result once; a repeated successful read comes back as a short reference.
				if (overview) {
					const revision = (result.details as { revision?: { path: string; sha256: string } } | undefined)?.revision;
					const previous = overview.controller.explorationLimit;
					const repeated = overview.controller.observe(toolCall.name, text, !isError, revision);
					if (overview.controller.explorationLimit > previous) {
						trace.write({ type: "note", text: `Project overview: new source coverage extended exploration from ${previous} to ${overview.controller.explorationLimit} calls.` });
					}
					if (repeated !== undefined) { text = repeated; changed = true; }
				}
				const notRestorable = notRestorableCalls.delete(toolCall.id);
				if (notRestorable) {
					const target = targetOf((args ?? {}) as Record<string, unknown>);
					text = `${text}\nNote: ${target} is over 5 MB and is not restorable by checkpoints.`;
					changed = true;
				}
				if (compileAfterEditEnabled(path.basename(options.agentDir), agentFile.compileAfterEdit, options.compileAfterEdit)) {
					const compiled = await compileAfterEdit(toolCall.name, (args ?? {}) as Record<string, unknown>, isError, ctx);
					if (compiled) {
						text = `${text}\n${compiled.text}`;
						changed = true;
					}
				}
				// D4: fingerprint, waveform window, bench or design verdict and regression for a chat simulation.
				const editedPath = (args as { path?: unknown } | undefined)?.path;
				if (!isError && typeof editedPath === "string" && CODE_EDIT_TOOLS.has(toolCall.name)) failureDebug.noteEdit(editedPath);
				let diagnosed = false;
				if (toolCall.name === "run_sim") {
					const sim = (result.details as { simOutcome?: import("./shared/api.ts").SimOutcome } | undefined)?.simOutcome;
					const files = String((args as { files?: unknown } | undefined)?.files ?? "").split(/\s+/).filter(Boolean);
					const debug = await failureDebug.afterSim({ workspace: ctx.workspace, files, ok: !isError, ...(sim ? { status: sim.status } : {}), ...(sim?.startedAt !== undefined ? { startedAt: sim.startedAt } : {}), text, turn: activeTurn, protectedFiles: ctx.protect ?? [] }).catch(() => undefined);
					if (debug?.text) { text = `${text}\n${debug.text}`; changed = true; }
					diagnosed = debug?.diagnosed === true;
				}
				const hint = guard.noteResult({ name: toolCall.name, args: (args ?? {}) as Record<string, string | number> }, !isError, text);
				if (hint && !diagnosed) {
					text = `${text}\n${hint}`;
					changed = true;
				}
				const move = await escalation.noteToolResult(toolCall.name, !isError);
				if (move.moved) {
					escalated = true;
					currentServer = move.server;
					currentServerName = move.toServer;
					currentStreamFn = makeStream(currentServer);
					agent.state.model = makeModel(currentServer);
					trace.write({ type: "escalate", fromServer: move.fromServer, fromModel: move.fromModel, toServer: move.toServer, toModel: move.toModel, failedChecks: ESCALATE_AFTER_FAILS });
					note(move.message);
					emit({ type: "usage", modelCalls, contextTokens: lastContextTokens, outputTokens, server: currentServerName, model: currentServer.model, ...usageLimits(currentServer) });
				}
				return changed ? { content: [{ type: "text", text }, ...result.content.filter((block) => block.type !== "text")] } : undefined;
			},
			beforeToolCall: async ({ toolCall, args }) => {
				const typed = (args ?? {}) as Record<string, string | number>;
				// Project overview: nothing runs once the budget is spent or the final summary was asked for, including the rest
				// of a multi-call reply and an unreadable call.
				if (overview && (overview.final !== "none" || overviewSpent())) {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: "project overview: tool budget spent" });
					return { block: true, reason: options.responseLanguage === "ja"
						? "概要調査の上限に達したため、実行しませんでした。確認済みの内容から回答してください。"
						: "The tool budget for this overview is spent, so this call did not run. Answer from what you have already read." };
				}
				if (mode === "plan" && toolCall.name !== INVALID_CALL && !READ_ONLY_TOOLS.has(toolCall.name)) {
					refused.set(toolCall.id, "blocked");
					if (overview) overview.refusals++;
					return { block: true, reason: "Plan mode is read-only; switch to Act mode to change files or run commands." };
				}
				if (mode !== "plan" && toolCall.name !== INVALID_CALL && !scopeAllows(toolCall.name)) {
					refused.set(toolCall.id, "blocked");
					if (overview) overview.refusals++;
					trace.write({ type: "guard", tool: toolCall.name, reason: `turn scope ${turnScope}` });
					return { block: true, reason: turnScope === "explain"
						? "The user asked for an explanation, not a change. Nothing was written. Answer from what you have read, cite the file and line, and say what is still unknown. Suggest a change in words only."
						: "The user asked you not to change anything. Nothing was written. Report what you found instead." };
				}
				const verdict = guard.check({ name: toolCall.name, args: typed });
				if (!verdict.allow) {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: verdict.reason });
					return { block: true, reason: verdict.reason, terminate: verdict.stop };
				}
				if (mcpNames.has(toolCall.name)) return undefined;
				const refusal = protectedRefusal(toolCall.name, typed, ctx) ?? await smallFileRefusal(toolCall.name, typed, ctx.workspace, agentFile.smallFileLines);
				if (refusal) {
					refused.set(toolCall.id, "blocked");
					return { block: true, reason: refusal };
				}
				// A report cites path and line only from this turn's reads, search hits or the user's own excerpts, and does not call
				// an existing file missing (live RFSoC board reports). Nothing is written; the model is told what to read or drop.
				if (toolCall.name === "write_file" || toolCall.name === "replace_lines" || toolCall.name === "edit_text") {
					const file = String(typed.path ?? "");
					const body = toolCall.name === "edit_text"
						? String(typed.new_text ?? String(typed.content ?? "").split(/\n={5,}\s*\n/).slice(1).join("\n"))
						: String(typed.content ?? "");
					const latest = new Map<string, Extract<SessionEvent, { type: "step" }>>();
					for (const e of events.slice(currentTurnStart)) if (e.type === "step") latest.set(e.id, e);
					const problems = reportCitationProblems({ path: file, content: body, steps: [...latest.values()], prompt: turnPrompt, workspace: ctx.workspace });
					if (problems.length) {
						refused.set(toolCall.id, "blocked");
						trace.write({ type: "guard", tool: toolCall.name, reason: "report cites unsupported evidence", problems });
						return { block: true, reason: reportCitationRefusal(file, problems, options.responseLanguage === "ja") };
					}
				}
				if (toolCall.name === "host_run" || toolCall.name === "host_start") {
					const hostName = String(typed.host ?? "").trim();
					const cmd = String(typed.cmd ?? "").trim();
					const verdict = classifyHostCommand(cmd, ctx.hosts?.[hostName], { askRemote: ctx.askRemote });
					if (verdict.decision === "deny") {
						refused.set(toolCall.id, "blocked");
						return { block: true, reason: verdict.reason ?? "Command is refused." };
					}
					if (verdict.decision === "ask") {
						const accepted = await requestApproval({
							type: "proposal",
							id: toolCall.id,
							path: `${toolCall.name} (${hostName}): ${cmd}`,
							kind: "command",
							label: `Run on ${hostName || "host"}`,
							command: cmd,
							isNew: true,
							diff: lineDiff("", cmd),
						}, true);
						if (!accepted) {
							refused.set(toolCall.id, "rejected");
							return { block: true, reason: "The user rejected this command. Do not repeat it. Ask what they want, or make a different change." };
						}
						ctx.hostCallApproved = true;
					}
					return undefined;
				}
				if (NET_REMOTE_TOOLS.has(toolCall.name) && (ctx.askRemote || yolo)) {
					const hostLabel = String(typed.host ?? typed.hosts ?? typed.from ?? typed.client ?? "").trim();
					const summary = `${toolCall.name}${hostLabel ? ` (${hostLabel})` : ""}`;
					const accepted = await requestApproval({
						type: "proposal",
						id: toolCall.id,
						path: summary,
						kind: "command",
						label: hostLabel ? `Run on ${hostLabel}` : "Run network tool",
						command: `${toolCall.name} ${JSON.stringify(typed)}`,
						isNew: true,
						diff: lineDiff("", JSON.stringify(typed)),
					}, true);
					if (!accepted) {
						refused.set(toolCall.id, "rejected");
						return { block: true, reason: "The user rejected this command. Do not repeat it. Ask what they want, or make a different change." };
					}
					ctx.hostCallApproved = true;
					return undefined;
				}
				// ask_agent and run_shell have no file diff: they are shown as a one-line card and, with
				// "Ask me before edits" on, wait for the user like an edit does.
				let factoryOwner: { id: string; continuing: boolean } | undefined;
				if (toolCall.name === "run_workflow" && options.factory) {
					// REL3-F/G1: only the request being executed, in the user's own words, prepared from the open project, once.
					const block = (reason: string) => { refused.set(toolCall.id, "blocked"); return { block: true, reason }; };
					if (String(typed.workflow ?? "").trim()) return block("In FPGA Factory, tasks are prepared from the open project. Call run_workflow without workflow.");
					const owner = activeRequest;
					if (!owner) return block("No user request is running, so no factory task can start.");
					// A copy that differs only in final punctuation is the same request (measured with qwen3:8b); the user's exact words run.
					const ending = (text: string) => text.replace(/[\s.!?。！？]+$/u, "");
					const copied = String(typed.task ?? "").replace(/\r\n/g, "\n").trim();
					const task = ending(copied) === ending(owner.request) ? owner.request : copied;
					if (task !== copied) typed.task = task;
					const project = typeof typed.project === "string" ? typed.project.trim() : "";
					let continuing = false;
					if (task !== owner.request) {
						const pending = pendingProject;
						if (!pending || pending.turn !== owner.turn - 1 || ending(task) !== ending(pending.task)) {
							return block("Pass the user's current request verbatim as task: copy their latest message exactly as they wrote it. An earlier request cannot be started again from a later one.");
						}
						if (pending.choice === "target") {
							// REL3-A6 A: the scope is the user's choice: the chosen target must be one offered and named in their reply.
							const target = typeof typed.target === "string" ? typed.target.trim() : "";
							if (!pending.candidates.includes(target)) return block(`${target || "That"} is not one of the targets offered: ${pending.candidates.join(", ")}. Ask the user which one to change.`);
							const said = (word: string) => new RegExp(`(?:^|[^A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^A-Za-z0-9_])`, "i").test(owner.request);
							if (!said(target) && !said(target.split(".").pop()!)) return block(`The user's reply does not name ${target}. Ask the user which to change: ${pending.candidates.join(" or ")}.`);
							if ((pending.project ?? "") !== project) return block(`Keep the project chosen earlier: ${pending.project ?? "none"}.`);
						} else if (!pending.candidates.includes(project)) return block(`${project || "That"} is not one of the Vivado projects offered: ${pending.candidates.join(", ")}. Ask the user which one to use.`);
						continuing = true;
						typed.task = pending.task;
						carriedFindings = { owner: owner.id, task: pending.task, ...(pending.findings ? { findings: pending.findings } : {}) };
					}
					if (factoryDispatchedFor === owner.id) return block("A factory task already started for this message. Report its result instead of starting it again.");
					factoryOwner = { id: owner.id, continuing };
				}
				if (toolCall.name === "run_workflow") workflowCalls.set(planKey(typed), toolCall.id);
				if (toolCall.name === "run_workflow" && !String(typed.workflow ?? "").trim() && options.previewWorkflow) {
					// REL3-H1: the approved plan carries the stopping point from the user's words; a call cannot narrow or widen it.
					if (typed.fromStep !== undefined || typed.toStep !== undefined) {
						return { block: true, reason: "A prepared factory task's stopping point comes from the user's own words and is shown on the plan card. Call run_workflow without fromStep or toStep." };
					}
					// REL3-A3: show the prepared factory plan before any worker starts. Approval follows the user's edit setting.
					const preview = await options.previewWorkflow({ task: String(typed.task ?? ""), ...(typeof typed.project === "string" && typed.project.trim() ? { project: typed.project } : {}), ...(typeof typed.target === "string" && typed.target.trim() ? { target: typed.target.trim() } : {}), ...requestFindings(typed) });
					if (!preview.ok) {
						// The run reports why nothing can start. A list of projects is remembered for the user's answer.
						if (factoryOwner && preview.candidates?.length && activeRequest) pendingProject = { turn: activeRequest.turn, task: String(typed.task ?? "").replace(/\r\n/g, "\n").trim(), candidates: preview.candidates, choice: preview.choice ?? "project", ...(typeof typed.project === "string" && typed.project.trim() ? { project: typed.project.trim() } : {}), ...structuredClone(requestFindings(typed)) };
						return undefined;
					}
					// The card is in the session language; the model and the run record keep the English plan.
					const shownPlan = options.responseLanguage === "ja" ? factoryTextJa(preview.text) : preview.text;
					const accepted = await requestApproval({
						type: "proposal", id: toolCall.id, path: "run_workflow: factory task", kind: "command", label: "Run factory task",
						command: shownPlan, isNew: true, diff: lineDiff("", shownPlan),
					// A run the harness routed (not chosen by the model) always waits for the user's approval of its plan.
					}, askFirst || toolCall.id.startsWith("factory-route-"));
					if (!accepted) {
						refused.set(toolCall.id, "rejected");
						return { block: true, reason: "The user did not approve the factory plan, so nothing ran. Ask what they want to change." };
					}
					if (factoryOwner) {
						// The approval belongs to the request that asked for it; if another request took over meanwhile, nothing starts.
						if (activeRequest?.id !== factoryOwner.id || factoryDispatchedFor === factoryOwner.id) {
							refused.set(toolCall.id, "blocked");
							return { block: true, reason: "This factory plan belongs to a request that is no longer running, so nothing started." };
						}
						factoryDispatchedFor = factoryOwner.id;
						if (factoryOwner.continuing) pendingProject = undefined;
					}
					approvedPlans.set(planKey(typed), preview.fingerprint);
					return undefined;
				}
				const shell = toolCall.name === "run_shell";
				const delegation = toolCall.name === "ask_agent" || shell;
				const isEdit = EDIT_TOOLS.has(toolCall.name);
				if (!delegation && !isEdit) return undefined;
				let plannedFiles: Awaited<ReturnType<typeof planFileChanges>> = null;
				const preview = shell
					? { path: `run_shell: ${shellCommandText(typed).split("\n")[0]}`, before: "", after: shellCommandText(typed), isNew: true }
					: delegation
					? { path: `ask_agent: ${String(typed.agent ?? "")}`, before: "", after: String(typed.content ?? ""), isNew: true }
					: (plannedFiles = await planFileChanges(toolCall.name, typed, ctx, notesLimit))?.[0];
				if (preview && (!delegation || askFirst || yolo)) {
					const accepted = await requestApproval({
						type: "proposal",
						id: toolCall.id,
						path: preview.path,
						...(delegation ? {
							kind: "command" as const,
							label: shell ? "Run command" : `Ask agent ${String(typed.agent ?? "").trim()}`.trim(),
							command: preview.after,
						} : { kind: "edit" as const }),
						isNew: preview.isNew,
						diff: lineDiff(preview.before, preview.after),
					}, askFirst);
					if (!accepted) {
						refused.set(toolCall.id, "rejected");
						return { block: true, reason: "The user rejected this change. Do not repeat it. Ask what they want, or make a different change." };
					}
				}
				if (isEdit) {
					// Every file the call will write, resolved the same way as for the approval card.
					const relPath = toolCall.name === "update_notes" ? NOTES_PATH : String(typed.path ?? "");
					const resolved = resolveInWorkspace(ctx.workspace, relPath);
					// A tb_* call the planner rejects writes nothing, so it gets no checkpoint entry.
					const targets = plannedFiles ? plannedFiles.map((file) => file.path) : resolved.ok && toolCall.name !== "tb_checks" && toolCall.name !== "tb_skeleton" ? [resolved.rel] : [];
					await pendingCheckpointInit;
					for (const rel of targets) {
						const cp = await recordFileBeforeWrite(cpDir, activeTurn, ctx.workspace, rel);
						if (cp.notRestorable) notRestorableCalls.add(toolCall.id);
					}
					const snapshot = await snapshotFiles(ctx, targets);
					// REL2-QA12: the approved diff was computed from this source. If the file changed while the
					// approval waited (or since the preview), writing now would apply an edit nobody approved.
					const approved = plannedFiles?.[0];
					const now = approved ? snapshot.get(approved.path) : undefined;
					if (approved && (approved.isNew ? now !== null : now == null || now.replace(/\r\n?/g, "\n") !== approved.before)) {
						refused.set(toolCall.id, "blocked");
						const card = proposals.get(toolCall.id);
						if (card) emit({ ...card, state: "rejected" });
						return { block: true, reason: `${approved.path} changed while this edit waited for approval, so nothing was written. Read the file again and propose the edit against its current text.` };
					}
					plannedBefore.set(toolCall.id, snapshot);
				}
				return undefined;
			},
		});

		// A user message is visible before the agent drains its prompt or steering queue.
		const queued: AgentMessage[] = [];
		agent.subscribe(async (event) => {
			if (event.type === "message_end" && event.message.role === "user") {
				if (cancelledRequests.has(event.message)) {
					agent.state.messages = agent.state.messages.filter(m => m !== event.message);
					session.onHistoryChange?.();
					return;
				}
				const index = queued.indexOf(event.message);
				const owner = requestOwners.get(event.message);
				if (index >= 0 && owner) {
					queued.splice(index, 1);
					if (activeTurn > 0 && activeTurn !== owner.turn) {
						await finalizeTurnCheckpoint(cpDir, activeTurn, ctx.workspace);
						// Steering advances only after the previous tool and evidence settle.
						const previous = executionWalkthrough(activeTurn);
						publishExecution(activeTurn, previous, true);
						if (previous) emit({ ...previous, turn: activeTurn });
						if (overview || isOverviewTurn(owner.request ?? owner.text)) guard = new LoopGuard({ maxCalls: overviewMaxCalls });
					}
					activeTurn = owner.turn;
					turnPrompt = owner.text;
					activeRequest = { id: owner.userEventId, turn: owner.turn, request: owner.request ?? owner.text };
					turnScope = scopeFor(owner.turn, owner.request ?? owner.text);
					applyMode(mode);
					await pendingCheckpointInit;
					// The agent has just appended this exact request. Capture its real
					// history boundary, not the shorter history at acceptance time.
					await initTurnCheckpoint(cpDir, { turn: owner.turn, time: owner.time, userEventId: owner.userEventId, eventIndex: owner.eventIndex, message: owner.text, messageIndex: agent.state.messages.length - 1 });
					currentTurnStart = events.length;
					executionModelStart = modelCalls;
					executionOutputStart = outputTokens;
					executionStartMs = Date.now();
					executionGenerationMs = 0;
					executionUsageEstimated = false;
					publishExecution(activeTurn, null, true);
					saved = reminded = verificationReminded = readReminded = benchReminded = false;
				}
			}
			if (event.type === "message_end" && event.message.role !== "assistant") session.onHistoryChange?.();
			if (event.type === "message_end" && event.message.role === "assistant") {
				const message = event.message as AssistantMessage;
				// A reply the harness wrote itself is not a model call.
				if (message.provider !== HARNESS_PROVIDER) {
					modelCalls++;
					outputTokens += message.usage.output;
					lastContextTokens = message.usage.input;
					emit({ type: "usage", modelCalls, contextTokens: message.usage.input, outputTokens, server: currentServerName, model: currentServer.model, ...usageLimits(currentServer) });
				}
				const reasoning = message.content.filter((b) => b.type === "thinking").map((b) => (b as { thinking: string }).thinking);
				const text = message.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text);
				const hasCall = message.content.some((b) => b.type === "toolCall");
				// Project overview: the final summary is the answer. An empty or failed one is replaced by the evidence gathered,
				// never invented; a cancelled one stays cancelled. A summary that asks for a tool is blocked and answered next.
				if (overview?.final === "asked" && !hasCall && message.stopReason !== "aborted") {
					overview.final = "done";
					if (message.stopReason === "error" || !text.join("").trim()) {
						if (message.stopReason === "error") note(message.errorMessage ?? "The model server reported an error.", "bad");
						const partial = overview.controller.partial();
						message.content = [{ type: "text", text: partial }, ...message.content.filter((b) => b.type !== "text")] as typeof message.content;
						trace.write({ type: "note", text: "Project overview: the final summary was empty or failed; the harness reported the evidence gathered." });
						emit({ type: "agent", id: nextId("a"), text: partial } as SessionEvent);
						return;
					}
				}
				if (hasCall) {
					thinking = [...reasoning, ...text].join("\n\n").trim();
				} else if (message.stopReason === "error") {
					note(message.errorMessage ?? "The model server reported an error.", "bad");
				} else if (message.stopReason !== "aborted") {
					// REL3-A6: a request that rules out edits ("do not edit anything", 何も変更しないで) is answered, not saved: quoting
					// the faulty line is the finding (l-oss10/11/12).
					if (mode !== "plan" && canWrite && !saved && !reminded && hasUnsavedCode(message) && turnScope === "any" && operationOf(turnPrompt) !== "verify") {
						reminded = true;
						trace.write({ type: "guard", reason: SAVE_REMINDER, stop: false });
						guardNote(SAVE_REMINDER, "返信にコードがありますが保存されていないため、保存してテストするようモデルに求めました。");
						agent.followUp({ role: "user", content: SAVE_REMINDER, timestamp: Date.now() });
						return;
					}
					if (!readReminded && specs.some((spec) => spec.name === "read_file") && (PROJECT_FILE_RE.test(turnPrompt) || namesExistingFile(text.join("\n"), folderPath)) && !events.slice(currentTurnStart).some((e) => e.type === "step")) {
						readReminded = true;
						// The guard rejected this answer as ungrounded. Keeping it in the next
						// request anchors the model on a guess even after it reads the actual RTL.
						unreadAnswers.add(message);
						agent.state.messages = agent.state.messages.filter(item => item !== message);
						trace.write({ type: "guard", reason: READ_BEFORE_ANSWER_REMINDER, stop: false });
						guardNote(READ_BEFORE_ANSWER_REMINDER, "回答がプロジェクトのファイルを読まずに書かれていたため、ファイルを読んでから答えるようモデルに求めました。");
						agent.followUp({ role: "user", content: READ_BEFORE_ANSWER_REMINDER, timestamp: Date.now() });
						return;
					}
					// REL3-A6 K2: an answer that says what a bench expects needs that bench read in this turn, and one that says what a
					// bench run gave needs that run. One bounded reminder; then the unsupported sentences are withheld from the
					// answer, the history and so the handoff, with a localized note and no further model call.
					let withheld: string | undefined;
					// A harness-written reply (a Factory run's recorded result) states recorded evidence, not a model claim.
					if (!options.factory && message.provider !== HARNESS_PROVIDER && specs.some((spec) => spec.name === "read_file")) {
						const latest = new Map<string, Extract<SessionEvent, { type: "step" }>>();
						for (const e of events.slice(currentTurnStart)) if (e.type === "step") latest.set(e.id, e);
						const claims = checkBenchClaims(text.join("\n"), [...latest.values()]);
						const vivado = checkVivadoClaims(text.join("\n"), [...latest.values()]);
						const benchOut = claims.some((c) => c.verdict !== "supported"), vivadoOut = vivado.some((c) => !c.supported);
						if (benchOut || vivadoOut) {
							{
								if (!benchReminded) {
									benchReminded = true;
									unreadAnswers.add(message);
									agent.state.messages = agent.state.messages.filter(item => item !== message);
									const reminder = [benchOut ? BENCH_EVIDENCE_REMINDER : "", vivadoOut ? VIVADO_EVIDENCE_REMINDER : ""].filter(Boolean).join("\n\n");
									trace.write({ type: "guard", reason: reminder, stop: false });
									guardNote(reminder, [
										benchOut ? "回答がテストベンチの期待や結果に触れていましたが、このターンでベンチを読んでも実行してもいなかったため、該当するベンチを読んでから答えるようモデルに求めました。" : "",
										vivadoOut ? "回答が Vivado での検証・保存・ビルドの結果に触れていましたが、このターンで Vivado は実行されていなかったため、書いた内容と未実行であることを答えるようモデルに求めました。" : "",
									].filter(Boolean).join("\n"));
									agent.followUp({ role: "user", content: reminder, timestamp: Date.now() });
									return;
								}
								withheld = withholdVivadoClaims(benchOut ? withholdBenchClaims(text.join("\n").trim(), claims, options.responseLanguage === "ja") : text.join("\n").trim(), vivado, options.responseLanguage === "ja");
								trace.write({ type: "guard", reason: "unsupported claim withheld", stop: false, withheld: [...claims.filter((c) => c.verdict !== "supported"), ...vivado.filter((c) => !c.supported)] });
								const blocks = message.content.filter((b) => b.type !== "text");
								message.content = [{ type: "text", text: withheld }, ...blocks] as typeof message.content;
							}
						}
					}
					if (mode !== "plan" && options.verifyAfterEdit === true && !verificationReminded) {
						// Same function as the walkthrough card, over this turn's events so far.
						const verdict = buildWalkthrough({ id: "verdict", events: events.slice(currentTurnStart), modelCalls: 0, seconds: 0, checkTools: projectToolNames, ...(project.config.requiredChecks ? { requiredChecks: project.config.requiredChecks } : {}) })?.verdict;
						if (verdict && (verdict.state === "not-run" || verdict.state === "stale" || verdict.state === "incomplete" && verdict.remaining.length > 0)) {
							verificationReminded = true;
							const reminder = verificationReminder(verdict);
							trace.write({ type: "guard", reason: reminder, stop: false });
							guardNote(reminder, "最後の編集の後に必要な検証がまだ実行されていないため、実行するようモデルに求めました。");
							agent.followUp({ role: "user", content: reminder, timestamp: Date.now() });
							return;
						}
					}
					const answer = withheld ?? text.join("\n").trim();
					const thought = reasoning.join("\n\n").trim();
					if (answer) emit({ type: "agent", id: nextId("a"), text: answer, ...(thought ? { thinking: thought } : {}), ...(mode === "plan" ? { plan: true } : {}) } as SessionEvent);
					// A reply that hit the reply-token limit looks finished but is not: say so.
					const raw = (message as { rawStopReason?: string }).rawStopReason;
					if (raw && /^(?:length|max_tokens)$/i.test(raw)) note("The answer was cut off at the reply-token limit (max_tokens for this model server). Ask it to continue, or raise the limit.", "bad");
				}
			} else if (event.type === "tool_execution_start") {
				const args = (event.args ?? {}) as Record<string, unknown>;
				const invalid = event.toolName === INVALID_CALL;
				const { content, ...plain } = args;
				const call = invalid
					? String(args.raw ?? "")
					: renderCall({
							name: event.toolName,
							args: Object.fromEntries(Object.entries(plain).map(([key, value]) => [key, String(value)])),
							...(typeof content === "string" ? { body: content } : {}),
						});
				const step: Extract<SessionEvent, { type: "step" }> = {
					type: "step",
					id: event.toolCallId,
					tool: invalid ? "unreadable call" : event.toolName,
					target: invalid ? "" : targetOf(args),
					status: "running",
					thinking,
					call,
					result: "",
				};
				steps.set(event.toolCallId, step);
				emit(step);
			} else if (event.type === "tool_execution_end") {
				ctx.hostCallApproved = false;
				const result: string = event.result?.content?.[0]?.text ?? "";
				const netResult = (event.result?.details as { netResult?: import("./shared/net.ts").NetResult } | undefined)?.netResult;
				const inputs = (event.result?.details as { inputs?: string[] } | undefined)?.inputs;
				const revision = (event.result?.details as { revision?: { path: string; sha256: string } } | undefined)?.revision;
				const buildEvidence = (event.result?.details as { buildEvidence?: import("./shared/api.ts").BuildEvidence } | undefined)?.buildEvidence;
				const plotData = (event.result?.details as { plotData?: import("./shared/api.ts").CsvPlotData } | undefined)?.plotData;
				const simOutcome = (event.result?.details as { simOutcome?: import("./shared/api.ts").SimOutcome } | undefined)?.simOutcome;
				const workflowDraft = event.toolName === "propose_workflow" && !event.isError ? pendingWorkflowDrafts.shift() : undefined;
				const step = steps.get(event.toolCallId);
				const proposal = proposals.get(event.toolCallId);
				const status: StepStatus = refused.get(event.toolCallId) ?? (event.isError ? "error" : "ok");
				if (status === "ok" && CODE_EDIT_TOOLS.has(event.toolName)) saved = true;
				if (status === "ok" && (event.toolName === "read_file" || EDIT_TOOLS.has(event.toolName)) && step?.target) {
					noteRecentFile(step.target);
				}
				trace.write({ type: "tool_result", tool: event.toolName, ok: !event.isError, ms: event.durationMs ?? 0, text: result, ...(netResult ? { netResult } : {}), ...(plotData ? { plotData } : {}) });
				if (step) emit({ ...step, status, result, ...(buildEvidence ? { buildEvidence } : {}), ...(event.durationMs !== undefined ? { ms: Math.round(event.durationMs) } : {}), ...(netResult ? { netResult } : {}), ...(inputs ? { inputs } : {}), ...(revision ? { revision } : {}), ...(simOutcome ? { simOutcome } : {}), ...(plotData ? { plotData } : {}), ...(workflowDraft ? { workflowDraft } : {}) });
				const changedPaths = actualChanges.get(event.toolCallId);
				actualChanges.delete(event.toolCallId);
				if (changedPaths) {
					if (changedPaths.length) { profileDirty = true; void refreshBuildProgress().catch(() => undefined); }
					// What the call really did: a refused-after-approval or no-op write invalidates nothing; a partial write followed by an error still does.
					if (proposal) emit({ ...proposal, state: "accepted", changed: changedPaths.includes(proposal.path) });
					for (const rel of changedPaths) emit({ type: "file", path: rel });
				}
			}
		});

		const run = async (text: string, acceptedTurn = turn, eventStart = Math.max(0, events.length - 1)) => {
			const requestMessage = queued.find(m => requestOwners.get(m)?.turn === acceptedTurn);
			busy = true;
			activeTurn = acceptedTurn;
			// Each accepted turn is a fresh task for per-task warning deduplication; specTexts and approvals stay.
			ctx.warningScope = {};
			finalizing = false;
			let finishedTurn = acceptedTurn;
			let turnEventEnd: number | undefined;
			saved = false;
			reminded = false;
			verificationReminded = false;
			readReminded = false;
			benchReminded = false;
			turnPrompt = text;
			questions.reset();
			guard = new LoopGuard({ maxCalls: agentFile.maxTurns ?? 40 });
			const turnEventStart = eventStart;
			currentTurnStart = turnEventStart;

			emit({ type: "status", state: "working" });
			deadline = createDeadline(agentFile.maxSeconds, () => {
				for (const resolve of waiting.values()) resolve(false);
				agent.abort();
				note(`Ended: time (limit ${agentFile.maxSeconds} s)`);
			});
			deadline.resume();
			try {
				await pendingCheckpointInit;
				if (!requestMessage || !cancelledRequests.has(requestMessage)) {
					profileDirty = true;
					await refreshBuildProgress();
					const useIpPins = acceptedTurn === 1 && options.ipPins !== false && ipPinsEnabled(path.basename(options.agentDir), agentFile.ipPins);
					const promptText = useIpPins ? await withIpReference(text, ctx.workspace, options.vivadoRoot) : text;
					if (!requestMessage || !cancelledRequests.has(requestMessage)) {
						// REL3-A6 K1: the agent loop takes its tool list when it starts, so the scope is set before it starts.
						const starting = requestMessage ? requestOwners.get(requestMessage) : undefined;
						turnScope = scopeFor(starting?.turn ?? acceptedTurn, starting?.request ?? starting?.text ?? text);
						applyMode(mode);
						if (requestMessage) { requestMessage.content = promptText; await agent.prompt(requestMessage); }
						else await agent.prompt(promptText);
					}
				}
			} catch (error) {
				note((error as Error).message, "bad");
			} finally {
				finalizing = true;
				finishedTurn = activeTurn;
				turnEventEnd = events.length;
				deadline?.close();
				if (finishedTurn > 0) await finalizeTurnCheckpoint(cpDir, finishedTurn, ctx.workspace).catch(() => {});
				trace.write({ type: "run_end", ...questions.counts() });
				totals.questions += questions.counts().questions;
				totals.unanswered += questions.counts().unanswered;
			}
			if (guard.blocked > 0 && guard.allowed >= (agentFile.maxTurns ?? 40)) note(`Stopped after ${guard.allowed} tool calls. Tell the agent how to continue.`, "bad");
			// A request stopped before dispatch has no new execution to summarize.
			const dispatched = !requestMessage || !cancelledRequests.has(requestMessage);
			const wt = dispatched ? executionWalkthrough(finishedTurn, turnEventEnd) : null;
			if (dispatched) publishExecution(finishedTurn, wt, false);
			if (sessionBranch) {
				if (wt) wt.branch = sessionBranch;
				const dirty = await changedFiles(ctx.workspace);
				if (dirty.length > 0) {
					const fileCount = wt ? wt.files.length || dirty.length : dirty.length;
					const subject = wt
						? `${fileCount} ${fileCount === 1 ? "file" : "files"} changed (${wt.modelCalls} model, ${wt.toolCalls} tools, ${wt.seconds} s)`
						: `${fileCount} ${fileCount === 1 ? "file" : "files"} changed`;
					const checkLines = wt?.checks.length
						? wt.checks.map(checkLine)
						: ["No checks run."];
					try {
						await commitAll(ctx.workspace, `${subject}\n\n${checkLines.join("\n")}`);
					} catch (error) {
						note(`Git commit failed: ${error instanceof Error ? error.message : String(error)}`, "bad");
					}
				}
			}
			if (wt) emit(wt as unknown as SessionEvent);
			const next = afterFinalization.shift();
			if (next !== undefined && !progressClosed) void run(next.text, next.turn, next.start);
			else { busy = false; finalizing = false; emit({ type: "status", state: "idle" }); }
		};

		emit({ type: "status", state: "idle" });

		/** REL3-A6 K1: an explanation turn gets inspection tools only; a no-edit turn keeps checks but no writes or workflows. */
		const scopeAllows = (name: string) => turnScope === "any" ? true
			: turnScope === "explain" ? READ_ONLY_TOOLS.has(name)
			: !EDIT_TOOLS.has(name) && name !== "run_workflow";
		const applyMode = (next: SessionMode) => {
			mode = next;
			const nextSpecs = mode === "plan" ? planSpecs : actSpecs.filter((spec) => scopeAllows(spec.name));
			activeSpecs.splice(0, activeSpecs.length, ...nextSpecs);
			agent.state.tools = [...activeSpecs.map((spec) => toAgentTool(spec, ctx)), invalidTool];
		};

		const session: ResumableSession = {
			id: options.id,
			snapshot() { return { events, messages: [...agent.state.messages, ...queued].filter(m => !cancelledRequests.has(m)), counter, mode, turn }; },
			restore(snapshot) {
				agent.state.messages = snapshot.messages;
				counter = snapshot.counter;
				if (snapshot.mode) applyMode(snapshot.mode);
				if (snapshot.turn !== undefined) turn = snapshot.turn;
				activeTurn = turn;
				activeRequest = undefined;
				pendingProject = undefined;
				carriedFindings = undefined;
				events.length = 0;
				replaying = true;
				for (const event of snapshot.events) {
					if (event.type === "status") emit({ ...event, state: "idle" });
					else if (event.type === "question" && event.pending) emit({ ...event, pending: false });
					else if (event.type === "proposal" && event.state === "pending") emit({ ...event, state: "rejected" });
					else if (event.type === "step" && ["running", "waiting"].includes(event.status)) emit({ ...event, status: "error", result: "Session interrupted." });
					else emit(event);
					if (event.type === "usage") {
						modelCalls = event.modelCalls;
						outputTokens = event.outputTokens;
					}
				}
				replaying = false;
				void refreshBuildProgress().catch(() => undefined);
			},
			close() { progressClosed = true; if (progressTimer) clearTimeout(progressTimer); void mcp?.close(); void hostManager.stopAll(ctx); },
			setMode(next) { applyMode(next); },
			setEffort(next) {
				effort = next;
				if (escalated) return;
				currentServer = withEffort(options.server);
				currentStreamFn = makeStream(currentServer);
				agent.state.model = makeModel(currentServer);
			},
			getMode() { return mode; },
			async listCheckpoints() {
				await pendingCheckpointInit;
				return listCheckpoints(cpDir);
			},
			async previewRestore(targetTurn) {
				await pendingCheckpointInit;
				const manifest = await readCheckpoint(cpDir, targetTurn);
				if (!manifest) throw new Error(`No checkpoint for turn ${targetTurn}.`);
				return previewRestoreToTurn(cpDir, ctx.workspace, targetTurn);
			},
			async restoreCheckpoint(targetTurn, target, overwriteConflicts) {
				if (busy || pendingQuestion || waiting.size > 0) throw new Error("Stop this session before restoring.");
				await pendingCheckpointInit;
				const manifest = await readCheckpoint(cpDir, targetTurn);
				if (!manifest) throw new Error(`No checkpoint for turn ${targetTurn}.`);
				let restored: string[] = [];
				let skipped: string[] = [];
				let notRestorable: string[] = [];
				if (target === "files" || target === "both") {
					const res = await restoreFilesToTurn(cpDir, ctx.workspace, targetTurn, { overwriteConflicts });
					restored = res.restored;
					skipped = res.skipped;
					notRestorable = res.notRestorable;
					for (const p of restored) emit({ type: "file", path: p });
				}
				if (target === "chat" || target === "both") {
					const idx = events.findIndex((e) => e.type === "user" && e.id === manifest.userEventId);
					const kept = events.filter((e, i) => {
						const owner = e.turn;
						return owner === undefined ? idx < 0 || i < idx : owner < targetTurn;
					});
					events.splice(0, events.length, ...kept);
					agent.state.messages = agent.state.messages.slice(0, manifest.messageIndex);
					queued.length = 0;
					turn = targetTurn - 1;
					activeTurn = turn;
					activeRequest = undefined;
					pendingProject = undefined;
					carriedFindings = undefined;
					currentTurnStart = events.length;
					await removeCheckpointsFrom(cpDir, targetTurn);
				}
				if (target === "files" || target === "both") {
					const skippedNote = skipped.length > 0 ? ` (kept ${skipped.length} conflicted)` : "";
					note(`Restored files to turn ${targetTurn}: ${restored.length} ${restored.length === 1 ? "file" : "files"}${skippedNote}`);
				} else {
					note(`Restored chat to turn ${targetTurn}`);
				}
				session.onHistoryChange?.();
				return { restored, skipped, notRestorable };
			},
			async compact() {
				if (busy) return;
				const base = applyCompaction(trimContext([...agent.state.messages]));
				const budget = options.server.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
				const result = await compactContext(base, { budget, systemPrompt, summarizer, force: true });
				if (result.compacted && result.summaryMessage && result.tailStart !== undefined) {
					const keptTail = base.length - result.tailStart;
					compaction = { upToCount: Math.max(0, agent.state.messages.length - keptTail), summary: result.summaryMessage };
					const text = `Context compacted: ${result.beforeTokens} → ${result.afterTokens} tokens`;
					note(text);
					trace.write({ type: "note", text });
					emit({ type: "usage", modelCalls, contextTokens: result.afterTokens, outputTokens, ...usageLimits(options.server) });
				} else if (result.failed) {
					const text = "Context compaction failed.";
					note(text, "bad", result.error);
					trace.write({ type: "note", text, ...(result.error ? { error: result.error } : {}) });
				} else {
					note("Nothing to compact yet.");
				}
			},
			get events() {
				return events;
			},
			subscribe(listener) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			send(text, request) {
				const trimmed = text.trim();
				if (!trimmed) return;
				// REL3-H3: a whole-message "Status", "Pause" or "Cancel" acts on the working factory run now, not after it ends.
				// "Stop after simulation" and other sentences are ordinary messages.
				const live = options.factory && busy && liveFactoryRun && ["running", "waiting"].includes(liveFactoryRun.run.state.status) ? liveFactoryRun : undefined;
				const control = live && (/^\s*(?:status|progress)\s*[?.!]?\s*$/i.test(trimmed) || /^(?:進捗|状況|ステータス)(?:は|を教えて(?:ください)?)?[?？。]?$/.test(trimmed) ? "status"
					: /^\s*pause(?:\s+(?:the\s+)?(?:run|task|it))?(?:\s+now)?\s*[.!]?\s*$/i.test(trimmed) || /^一時停止(?:して(?:ください)?)?[。！!]?$/.test(trimmed) ? "pause"
					: /^\s*(?:cancel|abort|stop)(?:\s+(?:the\s+)?(?:run|task|it))?(?:\s+now)?\s*[.!]?\s*$/i.test(trimmed) || /^(?:キャンセル|中止|停止)(?:して(?:ください)?)?[。！!]?$/.test(trimmed) ? "cancel" : undefined);
				if (live && control) {
					const ja = options.responseLanguage === "ja";
					const state = live.run.state;
					const name = (id: string | null) => live.steps.find((s) => s.id === id)?.name ?? id ?? "";
					emit({ type: "user", id: nextId("u"), text: trimmed } as unknown as SessionEvent);
					if (control === "status") {
						const done = state.steps.filter((s) => s.status === "passed" || s.status === "kept").map((s) => name(s.stepId));
						emit({ type: "note", id: nextId("n"), tone: "info", text: ja
							? `ファクトリー実行 ${live.run.id}: ${state.status} · ${name(state.current)}。完了: ${done.join(", ") || "なし"}`
							: `Factory run ${live.run.id}: ${state.status} · ${name(state.current)}. Done: ${done.join(", ") || "none"}.` } as unknown as SessionEvent);
					} else if (control === "pause") {
						// Pausing waits for the working step to finish; it never interrupts a step or a process.
						const accepted = live.run.requestPause?.() ?? false;
						emit({ type: "note", id: nextId("n"), tone: accepted ? "info" : "bad", text: ja
							? (accepted ? `一時停止を受け付けました。ファクトリー実行 ${live.run.id} は実行中のステップ（${name(state.current)}）の完了後に一時停止します。再開するには「続けて」と送ってください。` : `ファクトリー実行 ${live.run.id} は一時停止できません。`)
							: (accepted ? `Pause requested. Factory run ${live.run.id} pauses after the step that is working now (${name(state.current)}). Say "continue" to resume it.` : `Factory run ${live.run.id} cannot pause.`) } as unknown as SessionEvent);
					} else {
						live.run.stop();
						emit({ type: "note", id: nextId("n"), tone: "info", text: ja
							? `ファクトリー実行 ${live.run.id} を停止しました。以降のステップは実行されません。開いているプロジェクトは変更されていません。`
							: `Factory run ${live.run.id} cancelled. No further steps will run. The open project is unchanged.` } as unknown as SessionEvent);
					}
					return;
				}
				// What the user typed, when Work sends its context block with it. Only an exact ending of the message counts.
				const typed = request?.replace(/\r\n/g, "\n").trim();
				const ownRequest = typed && (trimmed.replace(/\r\n/g, "\n") === typed || trimmed.replace(/\r\n/g, "\n").endsWith("\n\n" + typed)) ? typed : undefined;
				if (!pendingQuestion) {
					const userEventId = nextId("u");
					turn += 1;
					const currentTurn = turn;
					const eventIndex = events.length;
					const messageIndex = agent.state.messages.length + queued.length;
					pendingCheckpointInit = pendingCheckpointInit.then(() => initTurnCheckpoint(cpDir, {
						turn: currentTurn,
						time: new Date().toISOString(),
						message: trimmed,
						userEventId,
						eventIndex,
						messageIndex,
					}));
					const message: AgentMessage = { role: "user", content: trimmed, timestamp: Date.now() };
					requestOwners.set(message, { turn: currentTurn, text: trimmed, userEventId, eventIndex, time: new Date().toISOString(), ...(ownRequest ? { request: ownRequest } : {}) });
					queued.push(message);
					emit({ type: "user", id: userEventId, text: trimmed, turn: currentTurn } as unknown as SessionEvent);
					if (busy && (finalizing || afterFinalization.length > 0)) afterFinalization.push({ text: trimmed, turn: currentTurn, start: eventIndex });
					else if (busy) agent.steer(message);
					else void run(trimmed, currentTurn, eventIndex);
					return;
				}
				emit({ type: "user", id: nextId("u"), text: trimmed });
				finishAnswer(pendingQuestion.id, trimmed);
			},
			answer(id: string, text: string) {
				return !!text.trim() && finishAnswer(id, text.trim());
			},
			stop() {
				pendingProject = undefined;
				carriedFindings = undefined;
				afterFinalization.length = 0;
				agent.clearAllQueues();
				const undispatched = queued.splice(0);
				let firstCancelled = Infinity;
				for (const message of undispatched) {
					cancelledRequests.add(message);
					const owner = requestOwners.get(message);
					if (!owner) continue;
					firstCancelled = Math.min(firstCancelled, owner.turn);
					const visible = events.find(e => e.type === "user" && e.id === owner.userEventId);
					if (visible?.type === "user") emit({ ...visible, cancelled: true });
					emit({ type: "note", id: `cancelled:${owner.userEventId}`, turn: owner.turn, text: `Queued request ${owner.turn} cancelled before dispatch.`, details: owner.text, tone: "info" });
				}
				if (Number.isFinite(firstCancelled)) pendingCheckpointInit = pendingCheckpointInit.then(() => removeCheckpointsFrom(cpDir, firstCancelled));
				session.onHistoryChange?.();
				void hostManager.stopAll(ctx);
				if (!busy) return;
				if (pendingQuestion) finishAnswer(pendingQuestion.id, undefined);
				for (const resolve of [...waiting.values()]) resolve(false);
				agent.abort();
				note("Stopped by you.");
			},
			resolve(proposalId, accept) {
				const decide = waiting.get(proposalId);
				if (decide) { decide(accept); return true; }
				// Nothing waits on it: a card still shown as pending is stale. Close it so it cannot look stuck.
				const stale = [...events].reverse().find((e): e is Extract<SessionEvent, { type: "proposal" }> => e.type === "proposal" && e.id === proposalId && e.state === "pending");
				if (stale) {
					emit({ ...stale, state: "rejected" });
					note(`That approval for ${stale.path} was no longer waiting, so nothing was changed. Ask the agent again if you still want it.`, "bad");
				}
				return false;
			},
			setAskFirst(value) {
				askFirst = value;
			},
			setYolo(value: boolean) {
				yolo = value;
				if (yolo) {
					for (const resolve of waiting.values()) resolve(true);
					if (pendingQuestion?.event.kind === "cloud_preview") finishAnswer(pendingQuestion.id, "Send");
				}
			},
			proposeSkill(walkthroughId: string, targetTurn: number) {
				return proposeSkillFromTurn({
					events,
					walkthroughId,
					sessionId: options.id,
					turn: targetTurn,
					server: options.server,
					fetchFn: options.fetchFn,
				});
			},
		};
		return session;
	} catch (error) {
		await mcp?.close();
		throw error;
	}
}

/** REL3-A6 A: the one offered target a reply names (its path or instance name); a child path wins over its wrapper. */
export function chosenTarget(reply: string, candidates: readonly string[]): string | undefined {
	const said = (word: string) => new RegExp(`(?:^|[^A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^A-Za-z0-9_.]|\\.(?![A-Za-z0-9_]))`, "i").test(reply);
	const named = candidates.filter((c) => said(c) || (c.includes(".") && said(c.split(".").pop()!)));
	const children = named.filter((c) => c.includes("."));
	const picked = children.length ? children : named;
	return picked.length === 1 ? picked[0] : undefined;
}
