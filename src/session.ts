/**
 * One interactive chat with one agent: the Work screen's engine. The agent
 * keeps its conversation between messages, every tool call becomes an event
 * the screen can show, and edits can wait for the user's yes or no.
 */
import { licenceNote, licenceStop, missingLicence } from "./tools/xilinx_digest.ts";
import { createQuestionHandler } from "./tools/ask_user.ts";
import { factoryTextJa } from "./factory/text-ja.ts";
import { handoffFindingsOf } from "./shared/handoff.ts";
import { checkBenchClaims, withholdBenchClaims } from "./bench-evidence.ts";
import { reportCitationProblems, reportCitationRefusal } from "./report-citations.ts";
import { checkFixClaims, FIX_EVIDENCE_REMINDER, successSentences, withholdFixClaims, withholdSuccessClaims } from "./fix-claims.ts";
import { asksForBuild, asksForChange, caseCoverage, isBuildCommand, caseDesign, openRequirements, limitsToNamedFiles, casesReminder, casesStatus, changeReminder, changeStatus, uncheckedStatus, missingRequestedChange, requestedParameterCases, type ParameterCase } from "./completion.ts";
import { checkVivadoClaims, VIVADO_EVIDENCE_REMINDER, withholdVivadoClaims } from "./vivado-claims.ts";
import { choicesReminder, choicesUnanswered } from "./choice-defaults.ts";
import { blockDesignTclRefusal, isBlockDesignTcl, shellCommandText } from "./tools/run_shell.ts";
import { createDeadline } from "./deadline.ts";
import { existsSync, readdirSync, statSync } from "node:fs";
import { GENERATED_DIR, SKIP_DIRS } from "./tools/paths.ts";
import { readFile } from "node:fs/promises";
import { benchHeaders } from "./tbgen.ts";
import path from "node:path";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { makeLibraryContext } from "./error-library/index.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { extractToolName, hasUnsavedCode, loadAgent, makeInvalidTool, SAVE_REMINDER, toAgentTool } from "./agent.ts";
import { FILE_EDIT_TOOLS, planFileChanges, changedSince, snapshotFiles } from "./tools/file_changes.ts";
import { scaffoldRefusal } from "./tools/tb_checks.ts";
import { sectionCompileRegression } from "./tools/tb_compile_guard.ts";
import { pythonStructureRefusal } from "./tools/python_structure.ts";
import { lineDiff } from "./diff.ts";
import { LoopGuard } from "./guard.ts";
import { compactContext, ContextMeter, createSummarizer, DEFAULT_CONTEXT_TOKENS, estimateMessagesTokens, fitToLimit, serverPromptLimit, trimContext, type Summarizer } from "./context.ts";
import type { ProtectedContext } from "./tools/edit_policy.ts";
import { FailureDebugger } from "./debug-failure.ts";
import { RepairProgress } from "./repair-progress.ts";
import { asksOnlyForTestbench, asksToChangeTestbench, designUnderTestRefusal, givenBenchRefusal, looksLikeTestbench, protectedRefusal, smallFileRefusal } from "./tools/edit_policy.ts";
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
import { tclCheck, withTclCheck } from "./tools/tcl_check.ts";
import { withBlockDesignTools } from "./tools/block_design.ts";
import { BdVivado } from "./tools/bd_vivado.ts";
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
	/** RV6: the user turned on the safe Tcl check in Settings: tcl_check is offered and a .tcl edit counts as checkable. Off by default. */
	tclCheck?: boolean;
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
/** Looking something up online changes no file, so a question may do it. A project overview and plan mode stay on local files. */
const WEB_TOOLS = new Set(["web_search", "web_fetch"]);
/** RV1c: files a built-in tool can check (compile, run_sim, rtl_lint for HDL; vivado_build for HDL and constraints). */
const BUILTIN_CHECKED_RE = /\.(?:v|sv|vh|svh|vhd|vhdl|xdc|sdc)$/i;
/** RV1c: true when files changed and none of them can be checked here: no built-in check for its type, no project check. */
export function noAvailableCheck(changed: readonly string[], projectChecks: number, requiredChecks?: readonly unknown[], tclCheck = false): boolean {
	return changed.length > 0 && projectChecks === 0 && !requiredChecks && changed.every((rel) => !BUILTIN_CHECKED_RE.test(rel) && !(tclCheck && /\.tcl$/i.test(rel)));
}
const NET_REMOTE_TOOLS = new Set(["net_iperf", "net_counters", "net_capture", "net_latency"]);
/** Names what the turn verdict still lacks; the generic text when it names nothing. */
export function verificationReminder(verdict: import("./shared/api.ts").TurnVerdict, bench?: { design: string; path: string }): string {
	// RFSoC board t04 c7880aa4-s1: with simulation missing and no bench for the edited design, a ready bench to start from.
	const start = bench ? ` No bench in this turn simulates ${bench.design}. Create one for the change and check the requested behaviour:\n@tool tb_skeleton\ndesign: ${bench.design}\npath: ${bench.path}\n@end\nThen add checks with tb_checks and run run_sim with both files.` : "";
	if (verdict.state === "not-run" || verdict.remaining.length === 0) return `${VERIFY_AFTER_EDIT_REMINDER}${start}`;
	const need = verdict.remaining.join(" and ");
	const lead = verdict.state === "stale" ? `Files changed after the last check. Required ${need} has not run after the last edit.` : `Required ${need} has not run after the last edit.`;
	return `${lead}${start} Run it now and fix failures if possible; if it cannot run, say exactly why instead of claiming verification.`;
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

/** A Verilog design file changed this turn (not a testbench) and a free path beside it for a new bench of its module. */
async function benchForEditedDesign(changed: readonly string[], workspace: string): Promise<{ design: string; path: string } | undefined> {
	for (const rel of changed) {
		if (!/\.(?:v|sv)$/i.test(rel) || looksLikeTestbench(rel)) continue;
		const headers = benchHeaders(await readFile(path.join(workspace, rel), "utf8").catch(() => "")) ?? [];
		if (headers.length !== 1) continue;
		const dir = path.posix.dirname(rel.replace(/\\/g, "/"));
		for (let n = 1; n < 10; n++) {
			const candidate = path.posix.join(dir, `tb_${headers[0]!.name}_check${n > 1 ? `_${n}` : ""}.sv`);
			if (!existsSync(path.join(workspace, candidate))) return { design: rel.replace(/\\/g, "/"), path: candidate };
		}
	}
	return undefined;
}

const PROJECT_FILE_RE = /[\w./\\-]+\.(?:v|sv|vh|svh|vhd|vhdl|xdc|tcl|py|ts|json|md)\b/i;
/** A question or answer that names a project file, with no tool call yet in the turn: the answer would come from memory. */
/** True when the text names a file that exists in the folder; a plan that proposes a new file names none. */
/** Project files named in the text that exist, as project-relative paths (Daily t09). */
function existingFilesNamed(text: string, folder: string): string[] {
	const found: string[] = [];
	for (const match of text.matchAll(new RegExp(PROJECT_FILE_RE.source, "gi"))) {
		const resolved = path.resolve(folder, match[0]);
		const rel = path.relative(folder, resolved).replace(/\\/g, "/");
		if (resolved.startsWith(folder + path.sep) && existsSync(resolved) && statSync(resolved).isFile() && !found.includes(rel)) found.push(rel);
	}
	return found;
}

/**
 * Daily t09, Codex review 8 (CR-15): the first files (at most `limit`) the text names that resolve inside the workspace,
 * links included, and are small enough to read whole (8 KB). Judged from size metadata only: the contents are left to the
 * guarded read_file call, and nothing outside the workspace is touched.
 */
function smallFilesNamed(text: string, workspace: string, limit: number): string[] {
	const found: string[] = [];
	for (const match of text.matchAll(new RegExp(PROJECT_FILE_RE.source, "gi"))) {
		if (found.length >= limit) break;
		const resolved = resolveInWorkspace(workspace, match[0]);
		if (!resolved.ok || found.includes(resolved.rel)) continue;
		const stat = statSync(resolved.abs, { throwIfNoEntry: false });
		if (stat?.isFile() && stat.size <= 8_192) found.push(resolved.rel);
	}
	return found;
}

function namesExistingFile(text: string, folder: string): boolean {
	for (const match of text.matchAll(new RegExp(PROJECT_FILE_RE.source, "gi"))) {
		const resolved = path.resolve(folder, match[0]);
		if (resolved.startsWith(folder) && existsSync(resolved)) return true;
	}
	// RFSoC board t01: a relative path under one of the project's own folders ("boards/.../base.bd") is about this project, even
	// when that file does not exist: an answer that read nothing would have invented it.
	for (const match of text.matchAll(/(?:^|[\s`'"(\[])((?:[\w-][\w.-]*\/)+[\w.-]+)/g)) {
		const top = path.join(folder, match[1]!.split("/")[0]!);
		if (top.startsWith(folder + path.sep) && existsSync(top) && statSync(top).isDirectory()) return true;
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
	/** Stops the working turn and resolves once nothing more is written. */
	close(): Promise<void>;
	setMode?(mode: SessionMode): void;
	setEffort?(effort: ReasoningEffort | undefined): void;
	getMode?(): SessionMode;
	listCheckpoints?(): Promise<CheckpointSummary[]>;
	previewRestore?(turn: number): Promise<RestorePreview>;
	restoreCheckpoint?(turn: number, target: "files" | "chat" | "both", overwriteConflicts?: string[]): Promise<{ restored: string[]; skipped: string[]; notRestorable: string[] }>;
	proposeSkill?(walkthroughId: string, turn: number): Promise<LearnedSkillDraft>;
	onHistoryChange?: () => void;
}


/** Daily H5: sent, without tools, after the loop guard stops a turn. The model sees English instructions in both editions. */
const STOP_FINAL_INSTRUCTION = "Your tool calls were stopped because the same steps repeated. Write your final answer now, without tools, from what the tool results above show: cite the file and line for each fact, and say plainly what you could not find or check.";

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
		// RV6: the safe Tcl check, only when the user turned it on and the agent can edit files.
		const withTcl = specs.some((spec) => EDIT_TOOLS.has(spec.name)) ? withTclCheck(specs, options.tclCheck) : specs;
		if (withTcl !== specs) {
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp(withTcl));
			specs = withTcl;
		}
		// IL4: block design commands for the FPGA agent, only when the folder has a Vivado project with a block design.
		if (path.basename(options.agentDir) === "fpga") {
			const withBd = await withBlockDesignTools(specs, options.workspace);
			if (withBd !== specs) {
				systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp(withBd));
				specs = withBd;
			}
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
		const explainNote = "\n\n## This turn: explanation only\nThe user asked a question, not for a change. Writing, command and workflow tools are off for this turn. Read what you need, answer with the file and line you saw, and say what is still unknown. Do not say what a testbench expects or shows unless you read or ran it in this turn. Suggest any change in words only.";
		const overviewSystemPrompt = scopedPrompt(planSpecs, explainNote);
		const explainSpecs = actSpecs.filter((spec) => READ_ONLY_TOOLS.has(spec.name) || WEB_TOOLS.has(spec.name));
		const explainSystemPrompt = scopedPrompt(explainSpecs, explainNote + (explainSpecs.some((spec) => WEB_TOOLS.has(spec.name)) ? " For something you looked up online, give the page address." : ""));
		const noEditSystemPrompt = scopedPrompt(actSpecs.filter((spec) => !EDIT_TOOLS.has(spec.name) && spec.name !== "run_workflow"), "\n\n## This turn: no changes\nThe user asked you not to change anything. File-writing and workflow tools are off for this turn. Run checks if they help, then report what you found.");
		let mode: SessionMode = options.mode ?? "act";
		const activeSpecs = [...(mode === "plan" ? planSpecs : actSpecs)];
		/** The agent's own tool that a reply tried to call while plan mode or the turn's scope has it switched off. */
		const switchedOff = (raw: unknown): string | undefined => {
			const name = extractToolName(String(raw ?? ""));
			return name && actSpecs.some((spec) => spec.name === name) && !activeSpecs.some((spec) => spec.name === name) ? name : undefined;
		};
		const offReason = (): string => {
			const ja = options.responseLanguage === "ja";
			if (mode === "plan") return ja
				? "計画モードは読み取り専用です。ファイルの変更やコマンドの実行には実行モードに切り替えてください。"
				: "Plan mode is read-only; switch to Act mode to change files or run commands.";
			if (turnScope === "explain") return ja
				? "ユーザーは変更ではなく説明を求めています。何も書き込んでいません。読んだ内容から回答し、ファイルと行を示し、まだ不明な点を述べてください。変更案は言葉だけで示してください。"
				: "The user asked for an explanation, not a change. Nothing was written. Answer from what you have read, cite the file and line, and say what is still unknown. Suggest a change in words only.";
			return ja
				? "ユーザーは何も変更しないように指示しています。何も書き込んでいません。分かったことを報告してください。"
				: "The user asked you not to change anything. Nothing was written. Report what you found instead.";
		};
		const activePrompt = () => {
			const prompt = mode === "plan" ? planSystemPrompt : turnScope === "explain" ? (overview ? overviewSystemPrompt : explainSystemPrompt) : turnScope === "no-edit" ? noEditSystemPrompt : actSystemPrompt;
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
			ctx.widenSearch = !limitsToNamedFiles(request);
			ctx.request = request;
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
			ja: options.responseLanguage === "ja",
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
			tclCheck: specs.some((spec) => spec.name === tclCheck.name),
			// Started on the first bd_info or bd_apply only; closed with the session.
			bdVivado: new BdVivado(),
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
		// close() waits for the working turn: nothing is written to the workspace or the runs folder after it resolves.
		const idleWaiters: (() => void)[] = [];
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
		/** The request whose named small files the harness reads first, and those still to read. */
		let namedReads: { id: string; files: string[] } | undefined;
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
		let verificationReminderKey: string | undefined;
		let readReminded = false;
		let benchReminded = false;
		let choicesReminded = false;
		let changeReminded = false;
		let casesReminded = false;
		// What the last answer of the turn reports as not done; the turn's card carries it (never "passed").
		let turnOpen: string[] = [];
		// Daily H5 (RFSoC board t02): after the loop guard stops a turn, one model call without tools answers from the evidence;
		// "pending" until that call, "asked" once it is made. No reminders follow it.
		// answer: the final reply, written by the harness from a tool result instead of asked of the model (GP2a).
		let stopFinal: { state: "none" | "pending" | "asked"; reason: string; answer?: string } = { state: "none", reason: "" };
		// IL3b: failed results carrying Vivado's missing-licence error in this turn.
		let licenceFailures = 0;
		const unreadAnswers = new WeakSet<AgentMessage>();
		let turnPrompt = "";
		/** Files this session created (folded on Windows); everything else that exists was there before it. */
		const sessionCreated = new Set<string>();
		const foldPath = (rel: string) => process.platform === "win32" ? rel.toLowerCase() : rel;
		/**
		 * Codex CR-12 (c6d8-s2 t05): on a request that does not ask to change a testbench, a testbench that was in the project
		 * before this session is the judge, so no edit tool changes it. Files the session creates stay editable.
		 */
		const givenBench = (tool: string, args: Record<string, unknown>): string | undefined => {
			const target = args.path;
			if (!["write_file", "edit_text", "replace_lines", "tb_checks", "tb_skeleton"].includes(tool) || typeof target !== "string") return undefined;
			const resolved = resolveInWorkspace(ctx.workspace, target);
			if (!resolved.ok) return undefined;
			const key = foldPath(resolved.rel);
			if (!existsSync(resolved.abs)) {
				if (tool === "write_file" || tool === "tb_skeleton") sessionCreated.add(key);
				return undefined;
			}
			if (tool === "tb_skeleton" || sessionCreated.has(key)) return undefined;
			const request = activeRequest?.request ?? turnPrompt;
			// RFSoC board c6d8-s2 t03: asked only for a testbench, the model rewrote the design it was testing. The design is kept.
			if (!looksLikeTestbench(resolved.rel)) {
				return tool !== "tb_checks" && /\.(?:v|sv|vh|svh|vhd|vhdl)$/i.test(resolved.rel) && asksOnlyForTestbench(request) ? designUnderTestRefusal(resolved.rel, options.responseLanguage === "ja") : undefined;
			}
			if (asksToChangeTestbench(request, [resolved.rel.split("/").at(-1) ?? ""])) return undefined;
			return givenBenchRefusal(resolved.rel, options.responseLanguage === "ja");
		};
		const summarizer: Summarizer = options.summarizer ?? ((prompt) => createSummarizer(currentServer, options.fetchFn)(prompt));
		let compaction: { upToCount: number; summary: AgentMessage } | undefined;
		/** After a failed summary, trim only until the conversation has grown this far, instead of failing again every turn. */
		let summaryPausedUntil = 0;
		// RV3: the session's token estimate, calibrated by each request's reported prompt tokens.
		const contextMeter = new ContextMeter();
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
		// Codex CR-04: each simulation that ran, with its inputs' text read when it finished, so a later edit does not change
		// what it is said to have run.
		const simRuns = new Map<string, Promise<import("./completion.ts").CaseRun>>();
		// TB-R4: the files each bench was last compiled or simulated with, to compile a proposed edit the same way.
		const benchInputs = new Map<string, string[]>();
		// TB-R5: repairs without progress, per simulated file set; an applied edit since the last simulation makes a repair.
		const repairs = new RepairProgress();
		let editedSinceSim = false;
		const inputKey = (rel: string) => path.posix.normalize(rel.replace(/\\/g, "/")).replace(/^\.\//, "");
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
		const executionWalkthrough = (owner: number, end = events.length, open: readonly string[] = []) => {
			return buildWalkthrough({
				...(open.length ? { open } : {}),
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
		// GP2b: requests the user declined, until their next message. The same request again is refused without a card;
		// a remembered "no" is never turned into an approval.
		const declined = new Set<string>();
		// GP3b: block design changes bd_apply saved in this turn. They are the requested change, and the answer lists them.
		let bdSaves: import("./types.ts").BdSaved[] = [];
		// `always` (IL4 bd_apply) asks even when the user chose to allow everything.
		const requestApproval = async (request: Omit<Extract<SessionEvent, { type: "proposal" }>, "state">, ask: boolean, always = false): Promise<boolean> => {
			const key = JSON.stringify([request.kind, request.path, request.command ?? "", request.diff ?? ""]);
			if (declined.has(key)) {
				note(options.responseLanguage === "ja" ? `このターンで断られたものと同じ依頼のため、確認せずに断りました: ${request.path}` : `Declined without asking, as you declined the same request in this turn: ${request.path}`);
				return false;
			}
			const proposal = { ...request, state: ask && (always || !yolo) ? "pending" as const : "accepted" as const };
			proposals.set(proposal.id, proposal);
			if (request.isNew && request.kind !== "command") {
				const created = resolveInWorkspace(ctx.workspace, request.path);
				if (created.ok) sessionCreated.add(foldPath(created.rel));
			}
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
			if (!accepted) declined.add(key);
			if (busy) emit({ type: "status", state: "working" });
			if (accepted && step) emit({ ...step, status: "running" });
			return accepted;
		};
		// IL4: bd_apply always asks before it touches the project, on its own step's card, with the difference seen on a
		// copy and the Tcl.
		let bdApplyCall: string | undefined;
		// SE4: bd_edit's card is the same, with the model's list in place of the app's Tcl.
		ctx.approveBlockDesign = ({ bd, xpr, tcl, difference, list, tool }) => {
			const ja = options.responseLanguage === "ja";
			const body = list !== undefined ? `${ja ? "リスト" : "List"}:\n${list}` : `Tcl:\n${tcl}`;
			return requestApproval({
				type: "proposal", id: bdApplyCall ?? nextId("bd"), path: `${tool ?? "bd_apply"}: ${bd}`, kind: "command",
				label: ja ? `ブロックデザインに適用 (${xpr})` : `Apply to block design (${xpr})`,
				command: `${ja ? "コピーで確認した差分" : "Difference seen on a copy"}:\n${difference}\n\n${body}`, isNew: false, diff: lineDiff("", difference),
			}, true, true);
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
				tools: [...activeSpecs.map((spec) => toAgentTool(spec, ctx)), makeInvalidTool(activeSpecs)],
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
				// Daily (RFSoC board t09, 0/6 rounds): a change request names a small project file, and the model ran Vivado or asked the
				// user for the file instead of opening it. The request's first replies read the named files (at most two, each
				// small enough to read whole), as real read_file calls through every tool gate; no model call is spent on them.
				if (!options.factory && !overview && mode !== "plan" && owner && activeSpecs.some((spec) => spec.name === "read_file")) {
					const prior = context.messages.at(-1) as { role?: string; toolCallId?: string } | undefined;
					if (prior?.role === "user" && namedReads?.id !== owner.id) {
						namedReads = { id: owner.id, files: turnScope === "any" && asksForChange(owner.request) ? smallFilesNamed(owner.request, folderPath, 2) : [] };
					}
					const routed = prior?.role === "user" || prior?.role === "toolResult" && String(prior.toolCallId ?? "").startsWith(`named-read-${owner.id}-`);
					if (namedReads?.id === owner.id && namedReads.files.length && routed) {
						const file = namedReads.files.shift()!;
						trace.write({ type: "note", text: `The request names ${file}: read by the harness before the first model call.` });
						return scriptedToolCallStream(model, { id: `named-read-${owner.id}-${file}`, name: "read_file", arguments: { path: file } });
					}
				}
				// The agent core records a tool-set change (plan mode, K1 turn scope) as an extra empty system message; only the
				// first system message carries the prompt, so the prompt is sent once.
				const firstSystem = context.messages.findIndex((m) => m.role === "system");
				const kept = context.messages.filter((m, i) => !(m.role === "system" && i !== firstSystem && !(typeof m.content === "string" ? m.content : "").trim()));
				// GP2a: a stop whose answer the harness wrote from a tool result ends the turn with that answer, not a model call.
				if (stopFinal.state === "pending" && stopFinal.answer !== undefined) {
					stopFinal.state = "asked";
					trace.write({ type: "note", text: `Loop guard: ${stopFinal.reason} The harness wrote the final answer.` });
					return scriptedTextStream(model, stopFinal.answer);
				}
				// Project overview: when the budget is spent, one real model call with no tools writes the answer from the evidence.
				if (stopFinal.state === "pending") {
					stopFinal.state = "asked";
					trace.write({ type: "note", text: `Loop guard: ${stopFinal.reason} One final answer call without tools.` });
					const finalPrompt = withProfile(scopedPrompt([], `\n\n${STOP_FINAL_INSTRUCTION} (${stopFinal.reason})`));
					const messages = kept.map((m) => m.role === "system" ? { ...m, content: finalPrompt } : m);
					return makeStream(currentServer, [])(model, { ...context, messages }, streamOptions);
				}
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
					// RV3: nothing is trimmed by age. A request that fits is sent whole; one that does not loses old output first,
					// then whole old steps, and is compacted only if that still cannot fit.
					const base = applyCompaction(messages);
					const budget = currentServer.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
					const limit = serverPromptLimit(currentServer);
					// REL3-A6 / C1: the current request survives fitting; the session's first one was the only request kept before.
					const current = base.findLast((message) => requestOwners.has(message));
					const keep = current ? [current] : [];
					const ja = options.responseLanguage === "ja";
					const fitted = fitToLimit(base, { limit, systemPrompt: promptNow, keep, meter: contextMeter, ja });
					// Recorded for the trace only; the model is not told.
					if (!fitted.whole) trace.write({ type: "context", shortened: fitted.shortened, dropped: fitted.dropped, estimate: fitted.estimate, limit });
					if (fitted.dropped > 0) overview?.controller.noteContextPressure();
					if (fitted.estimate <= limit) {
						contextMeter.noteSent(fitted.messages, promptNow);
						return fitted.messages;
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
					const sent = fitToLimit(result.messages, { limit, systemPrompt: promptNow, keep, meter: contextMeter, ja }).messages;
					contextMeter.noteSent(sent, promptNow);
					return sent;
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
				// IL3b: a missing licence is the machine's; the first time says so, the second ends the turn's tool calls.
				if (missingLicence(text, isError)) {
					const ja = options.responseLanguage === "ja";
					licenceFailures++;
					if (licenceFailures === 1) text = `${text}\n${licenceNote(ja)}`;
					else if (stopFinal.state === "none") {
						stopFinal = { state: "pending", reason: licenceStop(ja) };
						reminded = verificationReminded = readReminded = benchReminded = changeReminded = casesReminded = true;
						trace.write({ type: "guard", tool: toolCall.name, reason: "missing Vivado licence" });
						text = `${text}\n${licenceStop(ja)}`;
					}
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
				if (!isError && (CODE_EDIT_TOOLS.has(toolCall.name) || toolCall.name === "tb_checks")) editedSinceSim = true;
				let diagnosed = false;
				if (toolCall.name === "run_sim") {
					const sim = (result.details as { simOutcome?: import("./shared/api.ts").SimOutcome } | undefined)?.simOutcome;
					const files = String((args as { files?: unknown } | undefined)?.files ?? "").split(/\s+/).filter(Boolean);
					const debug = await failureDebug.afterSim({ workspace: ctx.workspace, files, ok: !isError, ...(sim ? { status: sim.status } : {}), ...(sim?.startedAt !== undefined ? { startedAt: sim.startedAt } : {}), text, turn: activeTurn, protectedFiles: ctx.protect ?? [], ...(options.responseLanguage === "ja" ? { ja: true } : {}) }).catch(() => undefined);
					if (debug?.text) { text = `${text}\n${debug.text}`; changed = true; }
					diagnosed = debug?.diagnosed === true;
					const stalled = repairs.note(files, sim, editedSinceSim, text.split("\n").slice(1).join("\n"), options.responseLanguage === "ja");
					editedSinceSim = false;
					if (stalled && stopFinal.state === "none") {
						// The next model call answers without tools; reminders would only ask for more calls.
						stopFinal = { state: "pending", reason: stalled };
						reminded = verificationReminded = readReminded = benchReminded = changeReminded = casesReminded = true;
						trace.write({ type: "guard", tool: toolCall.name, reason: "repairs without progress" });
						text = `${text}\n${stalled}`;
						changed = true;
					}
				}
				const hint = guard.noteResult({ name: toolCall.name, args: (args ?? {}) as Record<string, string | number> }, !isError, text);
				if (hint && !diagnosed) {
					text = `${text}\n${hint}`;
					changed = true;
				}
				// GP2a: bd_apply failures of one kind are counted over the turn; the sixth ends bd_apply with an answer from the result.
				const bdTrial = toolCall.name === "bd_apply" || toolCall.name === "bd_edit" ? (result.details as { bdTrial?: import("./types.ts").BdTrial } | undefined)?.bdTrial : undefined;
				if (bdTrial) {
					const counted = guard.noteBdTrial(bdTrial, options.responseLanguage === "ja", toolCall.name);
					if (counted.stop && stopFinal.state === "none") {
						stopFinal = { state: "pending", reason: counted.text!, answer: counted.text! };
						reminded = verificationReminded = readReminded = benchReminded = changeReminded = casesReminded = true;
						trace.write({ type: "guard", tool: toolCall.name, reason: `${toolCall.name} stopped: repeated failures of one kind (${bdTrial.kind})` });
					} else if (counted.text) {
						text = `${text}\n${counted.text}`;
						changed = true;
					}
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
				if (toolCall.name === "bd_apply" || toolCall.name === "bd_edit") bdApplyCall = toolCall.id;
				const typed = (args ?? {}) as Record<string, string | number>;
				// Daily H5: after the loop guard stopped the turn, nothing runs, an unreadable call included; once the final
				// answer call was made, any call ends the turn.
				if (stopFinal.state !== "none") {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: stopFinal.reason, stop: stopFinal.state === "asked" });
					return { block: true, reason: stopFinal.reason, ...(stopFinal.state === "asked" ? { terminate: true } : {}) };
				}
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
					return { block: true, reason: offReason() };
				}
				if (mode !== "plan" && toolCall.name !== INVALID_CALL && !scopeAllows(toolCall.name)) {
					refused.set(toolCall.id, "blocked");
					if (overview) overview.refusals++;
					trace.write({ type: "guard", tool: toolCall.name, reason: `turn scope ${turnScope}` });
					return { block: true, reason: offReason() };
				}
				const verdict = guard.check({ name: toolCall.name, args: typed });
				if (!verdict.allow) {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: verdict.reason });
					if (verdict.stop && !overview) {
						// The next model call answers without tools; reminders would only ask for more calls.
						stopFinal = { state: "pending", reason: verdict.reason };
						reminded = verificationReminded = readReminded = benchReminded = changeReminded = casesReminded = true;
						return { block: true, reason: verdict.reason };
					}
					return { block: true, reason: verdict.reason, terminate: verdict.stop };
				}
				// A tool that is off for this turn is not in the list, so its call arrives as unreadable: give the real reason.
				const off = toolCall.name === INVALID_CALL ? switchedOff(typed.raw) : undefined;
				if (off) {
					refused.set(toolCall.id, "blocked");
					if (overview) overview.refusals++;
					trace.write({ type: "guard", tool: off, reason: mode === "plan" ? "plan mode" : `turn scope ${turnScope}` });
					return { block: true, reason: offReason() };
				}
				if (mcpNames.has(toolCall.name)) return undefined;
				const benchRefusal = givenBench(toolCall.name, typed);
				if (benchRefusal) {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: looksLikeTestbench(String(typed.path ?? "")) ? "existing testbench kept" : "design under test kept" });
					return { block: true, reason: benchRefusal };
				}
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
				// SE5: a build only when the request asks for one. vivado_build has no card, so it is turned back here.
				const buildRequest = activeRequest?.request ?? turnPrompt;
				if (toolCall.name === "vivado_build" && !options.factory && !asksForBuild(buildRequest)) {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: "no build was asked for" });
					return { block: true, reason: options.responseLanguage === "ja"
						? "ユーザーはビルド (合成、インプリメンテーション、タイミング、ビットストリーム) を依頼していないため、vivado_build は実行しませんでした。依頼されたことを終え、ビルドが役立つ場合は回答でそう伝えてください。"
						: "The user did not ask for a build (synthesis, implementation, timing or a bitstream), so vivado_build was not run. Finish what was asked; if a build would help, say so in your answer." };
				}
				const shell = toolCall.name === "run_shell";
				// Block-design Tcl sent to the shell would only fail; it is turned back before the user is asked.
				if (shell && isBlockDesignTcl(shellCommandText(typed))) {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: "block-design Tcl is not a shell command" });
					return { block: true, reason: blockDesignTclRefusal(options.responseLanguage === "ja") };
				}
				const delegation = toolCall.name === "ask_agent" || shell;
				const isEdit = EDIT_TOOLS.has(toolCall.name);
				if (!delegation && !isEdit) return undefined;
				let plannedFiles: Awaited<ReturnType<typeof planFileChanges>> = null;
				const preview = shell
					? { path: `run_shell: ${shellCommandText(typed).split("\n")[0]}`, before: "", after: shellCommandText(typed), isNew: true }
					: delegation
					? { path: `ask_agent: ${String(typed.agent ?? "")}`, before: "", after: String(typed.content ?? ""), isNew: true }
					: (plannedFiles = await planFileChanges(toolCall.name, typed, ctx, notesLimit))?.[0];
				// Review TB-R1: a raw edit to a generated bench may change only its CHECKS section; refused before any preview.
				const scaffoldBlock = plannedFiles?.[0] && scaffoldRefusal(toolCall.name, plannedFiles[0], activeRequest?.request ?? turnPrompt, options.responseLanguage === "ja");
				if (scaffoldBlock) {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: "generated bench structure kept" });
					return { block: true, reason: scaffoldBlock };
				}
				// t08 493466b-s1: an edit that leaves a Python block broken (orphan decorator or else) is refused before preview.
				const pythonBlock = plannedFiles?.[0] && pythonStructureRefusal(plannedFiles[0], options.responseLanguage === "ja");
				if (pythonBlock) {
					refused.set(toolCall.id, "blocked");
					trace.write({ type: "guard", tool: toolCall.name, reason: "python block structure kept" });
					return { block: true, reason: pythonBlock };
				}
				if (preview && (!delegation || askFirst || yolo)) {
					const accepted = await requestApproval({
						type: "proposal",
						id: toolCall.id,
						path: preview.path,
						...(delegation ? {
							kind: "command" as const,
							label: shell ? "Run command" : `Ask agent ${String(typed.agent ?? "").trim()}`.trim(),
							// SE5: a build the user did not ask for says so on its card.
							command: shell && !options.factory && isBuildCommand(preview.after) && !asksForBuild(buildRequest)
								? `${options.responseLanguage === "ja" ? "ユーザーはビルドを依頼していません。" : "The user did not ask for a build."}\n\n${preview.after}`
								: preview.after,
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
					// TB-R4: after approval (a rejected edit runs no compiler) and before the bytes are rechecked below, an edit
					// that would stop a compiling generated bench from compiling is refused; the file stays as it is. The compiler
					// runs only for a bench this session already compiled or simulated with its own tools.
					const compileBlock = plannedFiles?.[0] && await sectionCompileRegression(ctx, plannedFiles[0], benchInputs.get(inputKey(plannedFiles[0].path)), options.responseLanguage === "ja", specs.some((spec) => spec.name === "compile" || spec.name === "run_sim"));
					if (compileBlock) {
						refused.set(toolCall.id, "blocked");
						const card = proposals.get(toolCall.id);
						if (card) emit({ ...card, state: "rejected" });
						trace.write({ type: "guard", tool: toolCall.name, reason: "generated bench would stop compiling" });
						return { block: true, reason: compileBlock };
					}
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
					saved = reminded = verificationReminded = readReminded = benchReminded = changeReminded = casesReminded = false;
					verificationReminderKey = undefined;
					turnOpen = [];
					stopFinal = { state: "none", reason: "" };
					declined.clear();
					bdSaves = [];
					licenceFailures = 0;
					simRuns.clear();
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
					contextMeter.noteReported(message.usage.input);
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
					// RFSoC board t01: an answer to "which values can I choose" that states values but nothing about choosing. One reminder.
					if (!choicesReminded && !options.factory && message.provider !== HARNESS_PROVIDER) {
						const found = choicesUnanswered(turnPrompt, text.join("\n"));
						if (found) {
							choicesReminded = true;
							unreadAnswers.add(message);
							agent.state.messages = agent.state.messages.filter(item => item !== message);
							trace.write({ type: "guard", reason: choicesReminder(found, false), stop: false });
							guardNote(choicesReminder(found, false), "選べる値を尋ねる依頼に、使われている値だけを答えていたため、値の渡り先をたどって選択肢を探すようモデルに求めました。");
							agent.followUp({ role: "user", content: choicesReminder(found, options.responseLanguage === "ja"), timestamp: Date.now() });
							return;
						}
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
						// A fix claim is supported by a file change anywhere in the session, not only this turn.
						const sessionSteps = new Map<string, Extract<SessionEvent, { type: "step" }>>();
						for (const e of events) if (e.type === "step") sessionSteps.set(e.id, e);
						const fixes = checkFixClaims(text.join("\n"), [...sessionSteps.values()]);
						const benchOut = claims.some((c) => c.verdict !== "supported"), vivadoOut = vivado.some((c) => !c.supported), fixOut = fixes.some((c) => !c.supported);
						if (benchOut || vivadoOut || fixOut) {
							{
								if (!benchReminded) {
									benchReminded = true;
									// The fix-claim reminder already asks for the change: one such reminder per turn.
									if (fixOut) changeReminded = true;
									unreadAnswers.add(message);
									agent.state.messages = agent.state.messages.filter(item => item !== message);
									const reminder = [benchOut ? BENCH_EVIDENCE_REMINDER : "", vivadoOut ? VIVADO_EVIDENCE_REMINDER : "", fixOut ? FIX_EVIDENCE_REMINDER : ""].filter(Boolean).join("\n\n");
									trace.write({ type: "guard", reason: reminder, stop: false });
									guardNote(reminder, [
										benchOut ? "回答がテストベンチの期待や結果に触れていましたが、このターンでベンチを読んでも実行してもいなかったため、該当するベンチを読んでから答えるようモデルに求めました。" : "",
										vivadoOut ? "回答が Vivado での検証・保存・ビルドの結果に触れていましたが、このターンで成功した Vivado の実行がなかったため、書いた内容と未実行であることを答えるようモデルに求めました。" : "",
										fixOut ? "回答は修正済みと述べていましたが、ファイルは変更されていなかったため、修正するか、何も変更していないことを明記するようモデルに求めました。" : "",
									].filter(Boolean).join("\n"));
									agent.followUp({ role: "user", content: reminder, timestamp: Date.now() });
									return;
								}
								const ja = options.responseLanguage === "ja";
								withheld = withholdFixClaims(withholdVivadoClaims(benchOut ? withholdBenchClaims(text.join("\n").trim(), claims, ja) : text.join("\n").trim(), vivado, ja), fixes, ja);
								trace.write({ type: "guard", reason: "unsupported claim withheld", stop: false, withheld: [...claims.filter((c) => c.verdict !== "supported"), ...vivado.filter((c) => !c.supported), ...fixes.filter((c) => !c.supported)] });
								const blocks = message.content.filter((b) => b.type !== "text");
								message.content = [{ type: "text", text: withheld }, ...blocks] as typeof message.content;
							}
						}
					}
					// Daily H8: a change or repair request with no changed project file in this turn. One bounded reminder, then the
					// answer carries a status line. Judged from the request and real file events, not the answer's wording.
					// SE5: a request that instructs a change ("could you widen …", "I want …") is a change even when its operation is unclear.
					const operation = operationOf(turnPrompt);
					const requested = operation === "unclear" && asksForChange(turnPrompt) ? "modify" : operation;
					const changedNow = events.slice(currentTurnStart).flatMap((e) => e.type === "file" ? [e.path] : []);
					const changeMissing = mode !== "plan" && canWrite && turnScope === "any" && !options.factory && message.provider !== HARNESS_PROVIDER && asksForChange(turnPrompt) && missingRequestedChange(requested, [...changedNow, ...bdSaves.map((saved) => saved.bd)], turnPrompt);
					if (changeMissing && !changeReminded) {
						changeReminded = true;
						unreadAnswers.add(message);
						agent.state.messages = agent.state.messages.filter(item => item !== message);
						const unchanged = existingFilesNamed(turnPrompt, folderPath).filter((rel) => !changedNow.includes(rel));
						const reminder = changeReminder(requested, false, unchanged);
						trace.write({ type: "guard", reason: reminder, stop: false });
						guardNote(reminder, changeReminder(requested, true, unchanged));
						agent.followUp({ role: "user", content: reminder, timestamp: Date.now() });
						return;
					}
					// Daily H4: parameter values the request reports ("fails when LIMIT is 8") must be set by a simulation in this
					// turn. A passing default run does not cover them. One reminder when a simulator is available, then a status.
					// Also when nothing was changed: "already fixed, the simulation passed" is exactly that claim (c6d8-s1 t05).
					let casesOpen: ParameterCase[] = [];
					let casesFailing: ParameterCase[] = [];
					if (mode !== "plan" && !options.factory && message.provider !== HARNESS_PROVIDER && ["debug", "modify", "verify"].includes(requested)) {
						const turnSteps = new Map<string, Extract<SessionEvent, { type: "step" }>>();
						for (const e of events.slice(currentTurnStart)) if (e.type === "step") turnSteps.set(e.id, e);
						const hdl = (rel: string) => /\.(?:v|sv|vh|svh|vhd|vhdl)$/i.test(rel);
						const touched = new Set([...changedNow, ...[...turnSteps.values()].flatMap((st) => st.status === "ok" && st.target && (st.tool === "read_file" || EDIT_TOOLS.has(st.tool)) ? [st.target] : [])].filter(hdl));
						const readText = (rel: string) => readFile(path.join(folderPath, rel), "utf8").catch(() => "");
						const touchedFiles = await Promise.all([...touched].map(async (rel) => ({ rel, text: await readText(rel) })));
						const cases = requestedParameterCases(turnPrompt, touchedFiles.map((file) => file.text));
						if (cases.length) {
							// Only simulations that ran count, as their inputs were then; one that failed exercised a case, not passed it.
							// A run before the turn's last design change says nothing about the design as it is now (Codex CR-04).
							const lastDesign = events.findLastIndex((e, i) => i >= currentTurnStart && e.type === "file" && hdl(e.path) && !looksLikeTestbench(e.path));
							const runs = (await Promise.all([...turnSteps.keys()].flatMap((id) => simRuns.get(id) ?? []))).filter((run) => run.at > lastDesign);
							({ open: casesOpen, failing: casesFailing } = caseCoverage(cases, runs));
							if (casesOpen.length && !casesReminded && specs.some((spec) => spec.name === "run_sim")) {
								casesReminded = true;
								unreadAnswers.add(message);
								agent.state.messages = agent.state.messages.filter(item => item !== message);
								const design = caseDesign(casesOpen, touchedFiles);
								const reminder = casesReminder(casesOpen, false, design);
								trace.write({ type: "guard", reason: reminder, stop: false });
								guardNote(reminder, casesReminder(casesOpen, true, design));
								agent.followUp({ role: "user", content: reminder, timestamp: Date.now() });
								return;
							}
						}
					}
					// RV1c: every file changed this turn is of a type no built-in tool checks (compile, run_sim and vivado_build cover
					// HDL and constraints) and the project lists no check, so a reminder can only buy a pointless call (t08, t09). The
					// answer then says the change was not checked instead.
					const changedSet = [...new Set(changedNow)];
					const uncheckable = noAvailableCheck(changedSet, projectToolNames.size, project.config.requiredChecks, ctx.tclCheck);
					let uncheckedFiles: string[] = [];
					if (mode !== "plan" && options.verifyAfterEdit === true && (uncheckable || !verificationReminded)) {
						// Same function as the walkthrough card, over this turn's events so far.
						const verdict = buildWalkthrough({ id: "verdict", events: events.slice(currentTurnStart), modelCalls: 0, seconds: 0, checkTools: projectToolNames, ...(project.config.requiredChecks ? { requiredChecks: project.config.requiredChecks } : {}) })?.verdict;
						const unverified = !!verdict && (verdict.state === "not-run" || verdict.state === "stale" || verdict.state === "incomplete" && verdict.remaining.length > 0);
						if (uncheckable) {
							if (unverified) {
								uncheckedFiles = changedSet;
								trace.write({ type: "guard", reason: "verification reminder skipped: no available check covers the changed files", stop: false, files: changedSet });
							}
						} else {
							const bench = verdict?.remaining.includes("simulation") && specs.some((spec) => spec.name === "run_sim") && specs.some((spec) => spec.name === "tb_skeleton") ? await benchForEditedDesign(changedNow, folderPath) : undefined;
							const key = verdict ? `${verdict.state}:${verdict.remaining.join(",")}` : "";
							// One reminder; a second only when a check ran since (the verdict changed) and a bench can be named.
							if (verdict && unverified && (verificationReminderKey === undefined || bench && key !== verificationReminderKey)) {
								verificationReminded = verificationReminderKey !== undefined;
								verificationReminderKey = key;
								const reminder = verificationReminder(verdict, bench);
								trace.write({ type: "guard", reason: reminder, stop: false });
								guardNote(reminder, "最後の編集の後に必要な検証がまだ実行されていないため、実行するようモデルに求めました。");
								agent.followUp({ role: "user", content: reminder, timestamp: Date.now() });
								return;
							}
						}
					}
					// Codex CR-09: when this turn's evidence says the request is not done (no requested change, or reported cases no
					// passing simulation set), a sentence saying the result works leaves the answer and the history; the rest stays.
					if ((changeMissing || casesOpen.length || casesFailing.length) && !options.factory && message.provider !== HARNESS_PROVIDER) {
						const base = withheld ?? text.join("\n").trim();
						const success = successSentences(base);
						if (success.length) {
							withheld = withholdSuccessClaims(base, success, options.responseLanguage === "ja");
							trace.write({ type: "guard", reason: "success claim contradicted by this turn's evidence withheld", stop: false, withheld: success });
							const blocks = message.content.filter((b) => b.type !== "text");
							message.content = [{ type: "text", text: withheld }, ...blocks] as typeof message.content;
						}
					}
					turnOpen = openRequirements(casesOpen, casesFailing, changeMissing, options.responseLanguage === "ja");
					const answer = [withheld ?? text.join("\n").trim(), ...bdSaves.map((saved) => saved.text), changeMissing ? changeStatus(options.responseLanguage === "ja") : "", casesOpen.length || casesFailing.length ? casesStatus(casesOpen, options.responseLanguage === "ja", casesFailing) : "", uncheckedFiles.length ? uncheckedStatus(uncheckedFiles, options.responseLanguage === "ja") : ""].filter(Boolean).join("\n\n");
					if (changeMissing) trace.write({ type: "guard", reason: "requested change missing at the final answer", stop: false });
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
					tool: invalid ? switchedOff(args.raw) ?? "unreadable call" : event.toolName,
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
				const bdSaved = (event.toolName === "bd_apply" || event.toolName === "bd_edit") && !event.isError ? (event.result?.details as { bdSaved?: import("./types.ts").BdSaved } | undefined)?.bdSaved : undefined;
				if (bdSaved) bdSaves.push(bdSaved);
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
				if (event.toolName === "run_sim" && inputs?.length && (simOutcome?.status === "passed" || simOutcome?.status === "failed")) {
					const passed = simOutcome.status === "passed" && status === "ok";
					const at = events.length;
					simRuns.set(event.toolCallId, Promise.all(inputs.map((rel) => readFile(path.join(folderPath, rel), "utf8").catch(() => ""))).then((texts) => ({ passed, texts, at })));
				}
				if ((event.toolName === "run_sim" || event.toolName === "compile") && inputs?.length) for (const rel of inputs) benchInputs.set(inputKey(rel), inputs);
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
			verificationReminderKey = undefined;
			readReminded = false;
			benchReminded = false;
			choicesReminded = false;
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
			const wt = dispatched ? executionWalkthrough(finishedTurn, turnEventEnd, turnOpen) : null;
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
			else { busy = false; finalizing = false; emit({ type: "status", state: "idle" }); for (const resolve of idleWaiters.splice(0)) resolve(); }
		};

		emit({ type: "status", state: "idle" });

		/** REL3-A6 K1: an explanation turn gets inspection and web lookup tools only; a no-edit turn keeps checks but no writes or workflows. */
		const scopeAllows = (name: string) => turnScope === "any" ? true
			: turnScope === "explain" ? READ_ONLY_TOOLS.has(name) || (!overview && WEB_TOOLS.has(name))
			: !EDIT_TOOLS.has(name) && name !== "run_workflow";
		const applyMode = (next: SessionMode) => {
			mode = next;
			const nextSpecs = mode === "plan" ? planSpecs : actSpecs.filter((spec) => scopeAllows(spec.name));
			activeSpecs.splice(0, activeSpecs.length, ...nextSpecs);
			agent.state.tools = [...activeSpecs.map((spec) => toAgentTool(spec, ctx)), makeInvalidTool(activeSpecs)];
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
			async close() {
				progressClosed = true;
				if (progressTimer) clearTimeout(progressTimer);
				// A closed session stops its working turn (pending approvals are declined) and returns once it has ended.
				if (busy) {
					const ended = new Promise<void>((resolve) => idleWaiters.push(resolve));
					for (const resolve of waiting.values()) resolve(false);
					agent.abort();
					await ended;
				}
				await Promise.allSettled([mcp?.close(), hostManager.stopAll(ctx), ctx.bdVivado?.close()]);
			},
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
