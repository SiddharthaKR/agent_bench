/**
 * Runs one agent on one task: loads the agent folder, builds the prompt,
 * wires tools, loop guard and trace into pi-agent-core, and reports how it ended.
 */
import { createQuestionHandler } from "./tools/ask_user.ts";
import { compileFiles } from "./tools/compile.ts";
import { makeLibraryContext, PROVENANCE } from "./error-library/index.ts";
import { createHash, randomUUID } from "node:crypto";
import { createDeadline } from "./deadline.ts";
import type { Question } from "./types.ts";
import type { NetResult } from "./shared/net.ts";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolveInWorkspace } from "./tools/paths.ts";
import path from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Agent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { LoopGuard } from "./guard.ts";
import { ContextMeter, fitToLimit, serverPromptLimit } from "./context.ts";
import { agentSkillEnabled, loadAgentSkillCatalog, skillTool, validateSkillNames } from "./skills.ts";
import { createSubagentRunner, subagentTool } from "./subagent.ts";
import type { SubagentRunner } from "./subagent.ts";
import type { ProtectedContext } from "./tools/edit_policy.ts";
import { NO_TESTBENCH, looksLikeTestbench, taskWantsTestbench, protectedRefusal, smallFileRefusal } from "./tools/edit_policy.ts";
import type { HostConfig } from "./config.ts";
import type { HostManager, HostToolContext } from "./tools/hosts/index.ts";
import type { ServerConfig } from "./model.ts";
import { createStreamFn, isModelServerFailure, makeModel } from "./model.ts";
import { CUT_OFF_SUFFIX, EMPTY_AT_LIMIT_RAW, EMPTY_REPLY_PROBLEM, INVALID_CALL, renderToolHelp } from "./protocol.ts";
import { createCloudTool } from "./cloud/tool.ts";
import type { CloudConfig } from "./shared/cloud.ts";
import type { sendCloud } from "./cloud/providers.ts";
import { pickTools, realExec } from "./tools/index.ts";
import { buildResearchTools, RESEARCH_TOOL_LIST } from "./tools/research/index.ts";
import { createTrace } from "./trace.ts";
import type { AgentMcpEntry, ConnectorsConfig, McpLibraryServer } from "./config.ts";
import { loadMcpLibrary, resolveAgentMcpEntries, resolveMcpServersEnv } from "./config.ts";
import { connectMcp } from "./mcp.ts";
import type { CommandConfig, Exec, ToolContext, ToolHelp, ToolSpec } from "./types.ts";
import { withIpReference } from "./tools/ip/bd.ts";
import { ipPinsEnabled } from "./tools/ip/settings.ts";
import { compileAfterEditEnabled } from "./tools/compile_settings.ts";
import { compileAfterEdit } from "./tools/edit_compile.ts";
import { editIntegrity } from "./tools/edit_integrity.ts";
import { editLintFindings } from "./tools/edit_lint.ts";
import { RepairStall, taskIsJapanese } from "./repair-stall.ts";
import { ESCALATE_AFTER_FAILS, EscalationTracker } from "./escalate.ts";
import { createRepoMapTool } from "./repo-map.ts";
import type { AgentContextEvidence, WorkflowRepairEdit } from "./shared/api.ts";
import { trackRepairEdits } from "./workflow-evidence.ts";
import { type EditPolicy, type EditSummary, resolveEditPolicy, summarizeEdit } from "./tools/edit_policy.ts";

export interface AgentFile {
	ipPins?: boolean;
	compileAfterEdit?: boolean;
	escalate?: string[];
	maxQuestions?: number;
	name: string;
	tools: string[];
	maxTurns?: number;
	skills?: string[];
	smallFileLines?: number;
	trimContext?: boolean;
	maxSeconds?: number;
	subagents?: string[];
	/** Tools added only in chat sessions, never in workflow steps. */
	chatTools?: string[];
	/** Subagents added only in chat sessions, never in workflow steps. */
	chatSubagents?: string[];
	mcp?: AgentMcpEntry[];
}

export interface RunOptions {
	/** REL3-A6 D3b: after an RTL edit, report lost drivers, lost operational updates, removed assignments and interface changes. */
	editIntegrity?: boolean;
	/** REL3-A6 D3a: after an RTL edit, report Verilator warnings the edit introduced (new relative to the pre-edit text). */
	editLint?: boolean;
	/** Called with the trace folder as soon as it exists, before the first request is sent. */
	onTrace?: (traceDir: string) => void;
	captureEdits?: boolean;
	cloud?: CloudConfig;
	ipPins?: boolean;
	compileAfterEdit?: boolean;
	vivadoLogDigest?: boolean;
	errorLibraryHints?: boolean;
	collectErrorCandidates?: boolean;
	askRemote?: boolean;
	hosts?: Record<string, HostConfig>;
	hostManager?: HostManager;
	vivadoRoot?: string;
	/** Shared across the fresh agent contexts in a workflow run. */
	questionBudget?: { used: number };
	onQuestion?: (question: Question) => Promise<string | undefined>;
	protect?: string[];
	/** Restrict factory writes to exact output ports and disable auxiliary execution paths. */
	factoryOutputs?: string[];
	/** Names of this agent's skills to include in the system prompt. */
	skills?: string[];
	excludedSkills?: string[];
	excludedMcpServers?: string[];
	globalSkillDirs?: readonly string[];
	/** Agents folders to search for subagents after the parent agent's own folder. */
	agentsDirs?: readonly string[];
	/** Folder holding agent.json and prompt.md. */
	agentDir: string;
	/** Project folder the agent works in. */
	workspace: string;
	task: string;
	server: ServerConfig;
	/** Config key of the server, recorded in traces. */
	serverName?: string;
	/** Configured servers for escalation, keyed by server name. */
	servers?: Record<string, ServerConfig>;
	/** Whether the "Escalate to a bigger model" switch is on. */
	escalate?: boolean;
	/** Optional per-step fallback server list, overriding agent.json. */
	escalateList?: string[];
	commands: CommandConfig;
	/** Folder where run traces are written. */
	runsDir: string;
	exec?: Exec;
	fetchFn?: typeof fetch;
	/** Called with one short line per step, for the console. */
	onStep?: (line: string) => void;
	signal?: AbortSignal;
	maxSeconds?: number;
	depth?: number;
	overrides?: { maxTurns?: number; tools?: string[] };
	/** How this run edits existing files. Unset is "rewrite", the long-standing behaviour. */
	editPolicy?: EditPolicy;
	configLocalPath?: string;
	mcpServers?: McpLibraryServer[];
	connectors?: ConnectorsConfig;
}

export interface LoadAgentOptions {
	cloud?: CloudConfig;
	hosts?: Record<string, HostConfig>;
	sendCloud?: typeof sendCloud;
	vivadoRoot?: string;
	skills?: string[];
	excludedSkills?: string[];
	onSkillLoad?: (name: string) => void;
	globalSkillDirs?: readonly string[];
	/** Agents folders to search for subagents after the parent agent's own folder. */
	agentsDirs?: readonly string[];
	depth?: number;
	overrides?: RunOptions["overrides"];
	editPolicy?: EditPolicy;
	runSubagent?: SubagentRunner;
	connectors?: ConnectorsConfig;
	fetchFn?: typeof fetch;
	projectToolNames?: readonly string[];
	/** Chat sessions set this to add the agent file's chatTools. */
	chat?: boolean;
}

/** reply_limit: two replies in a row ran out of output tokens before a usable answer or complete call (REL3-A6). */
export type EndReason = "done" | "loop" | "limit" | "error" | "aborted" | "time" | "reply_limit";

/** The diagnostic for a reply_limit stop. */
export const REPLY_LIMIT_STOP = "Stopped: 2 replies in a row reached the output limit before a usable answer or a complete tool call, so nothing more was run. Likely causes: long reasoning (set think: false on this model profile), a reply cap too small for the call (maxTokens), or a task too large for one reply.";

/** A reply that ran out of output tokens: empty at the limit, or a tool call cut off by it. */
function atOutputLimit(raw: unknown): boolean {
	return raw === EMPTY_AT_LIMIT_RAW || String(raw ?? "").endsWith(CUT_OFF_SUFFIX);
}

export interface RunResult {
	repairEdits?: WorkflowRepairEdit[];
	questions?: number;
	unanswered?: number;
	reason: EndReason;
	/** REL3-A6: the run ended because the model server failed, not because of the worker. */
	serverFailure?: true;
	/** Server key and model that finished the run. */
	server?: string;
	model?: string;
	/** Last thing the model said. */
	finalText: string;
	error?: string;
	modelCalls: number;
	/** What the switches actually delivered during this run. */
	features?: { errorHints: { enabled: boolean; delivered: number }; compileAfterEdit: { enabled: boolean; checks: number }; editIntegrity?: { enabled: boolean; findings: number }; editLint?: { enabled: boolean; findings: number } };
	/** Engineering tools that ran; the synthetic invalid_call for an unusable reply is not one. */
	toolCalls: number;
	toolErrors: number;
	/** Unusable replies, sent back to the model as invalid_call; split by kind in replyFailures. */
	invalidCalls: number;
	/** emptyAtLimit: no visible text and the reply stopped at the output limit (typically all reasoning). */
	replyFailures: { emptyAtLimit: number; empty: number; cutOff: number; malformed: number };
	invalidRetries: number;
	invalidRetriesParsed: number;
	blocked: number;
	/** Characters in the system prompt including the tool instructions. */
	promptChars: number;
	/** Prompt tokens of the first and of the last request, as reported by the server. */
	firstPromptTokens: number;
	lastPromptTokens: number;
	/** REL3-LM1: the context budget this run used (configured or read from the server), when known. */
	contextTokens?: number;
	outputTokens: number;
	ms: number;
	traceDir: string;
	skillEvidence?: AgentContextEvidence["skills"];
	mcpEvidence?: AgentContextEvidence["mcp"];
	netResults?: NetResult[];
}

const INVALID_HELP = "Write the call again in exactly this form:\n@tool name\nkey: value\n---\ntext (only if the tool takes it)\n@end";

export const SAVE_REMINDER = "You put code in your reply, but nothing is saved. Save it with write_file, then test it. Reply with only a tool block: the line @tool write_file, a path: line, a --- line, the whole file, and @end.";

/** Sent when a run wants to end but the Verilog it changed does not compile. */
export const FINAL_CHECK_FAILED = "You finished, but the changed Verilog failed its compile or RTL checks. Fix every reported error, then run compile again before you finish.";

export function hasUnsavedCode(message: AssistantMessage): boolean {
	if (message.stopReason === "error" || message.stopReason === "aborted" || message.content.some((block) => block.type === "toolCall")) return false;
	const text = message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
	const fence = /(```|~~~)([^\r\n]*)\r?\n([\s\S]*?)\1/g;
	const codeLanguage = /^(?:systemverilog|sv|verilog|vhdl|c|cpp|c\+\+|python|py|tcl|bash|sh|powershell|javascript|js|typescript|ts)\b/i;
	let match: RegExpExecArray | null;
	while ((match = fence.exec(text))) {
		if (codeLanguage.test(match[2]!.trim()) || /^\s*module\b[\s\S]*?\bendmodule\b/m.test(match[3]!)) return true;
	}
	const prose = text.replace(fence, "");
	return /^module\b[\s\S]*?\bendmodule\b/m.test(prose);
}

export function toAgentTool(spec: ToolSpec, ctx: ToolContext): AgentTool {
	ctx.specTexts ??= new Map();
	ctx.editViews ??= new Map();
	ctx.writtenFiles ??= new Set();
	const props: Record<string, any> = {};
	for (const arg of spec.args) {
		const base = arg.type === "number" ? Type.Number() : Type.String();
		props[arg.name] = arg.required ? base : Type.Optional(base);
	}
	if (spec.body) props.content = Type.Optional(Type.String());
	return {
		name: spec.name,
		label: spec.name,
		description: spec.summary,
		parameters: Type.Object(props),
		execute: async (_id, params, signal) => {
			try {
				let inputs: string[] | undefined;
				const out = await spec.run(params as Record<string, string | number>, { ...ctx, signal, recordInputs: (files) => { inputs = [...files]; } });
				return {
					content: [{ type: "text", text: out.text }],
					details: { ok: out.ok, ...(out.buildEvidence ? { buildEvidence: out.buildEvidence } : {}), ...(inputs ? { inputs } : {}), ...(out.revision ? { revision: out.revision } : {}), ...(out.netResult ? { netResult: out.netResult } : {}), ...(out.plotData ? { plotData: out.plotData } : {}), ...(out.simOutcome ? { simOutcome: out.simOutcome } : {}), ...(out.factoryFinal ? { factoryFinal: out.factoryFinal } : {}), ...(out.bdTrial ? { bdTrial: out.bdTrial } : {}), ...(out.bdSaved ? { bdSaved: out.bdSaved } : {}) },
					isError: !out.ok,
				};
			} catch (error) {
				return { content: [{ type: "text", text: `${spec.name} crashed: ${(error as Error).message}` }], details: { ok: false }, isError: true };
			}
		},
	};
}

/** Formats the exact `@tool` call skeleton for a tool definition. */
export function formatToolSkeleton(tool: ToolHelp): string {
	const lines = [`@tool ${tool.name}`];
	for (const arg of tool.args) {
		if (!arg.required) continue;
		lines.push(`${arg.name}: <${arg.type === "number" ? "number" : "value"}>`);
	}
	if (tool.body) {
		lines.push("---");
		lines.push(`<${tool.body.help}>`);
	}
	lines.push("@end");
	return lines.join("\n");
}

/** The tool a reply tried to call, also when the call itself could not be used. */
export function extractToolName(raw: string): string | undefined {
	for (const line of raw.replace(/\r\n/g, "\n").split("\n")) {
		const t = line.trim();
		if (!t.startsWith("@tool")) continue;
		const next = t.charAt(5);
		if (next !== "" && next !== " " && next !== "\t" && next !== ":") continue;
		let name = t.slice("@tool".length).trim();
		if (name.startsWith(":")) name = name.slice(1).trim();
		if (/^[A-Za-z0-9_]+$/.test(name)) return name;
		return undefined;
	}
	return undefined;
}

/** Stands in for a tool call the model wrote wrongly, so it gets a clear error and tries again. */
export function makeInvalidTool(tools: readonly ToolHelp[]): AgentTool {
	const byName = new Map(tools.map((t) => [t.name, t]));
	return {
		name: INVALID_CALL,
		label: INVALID_CALL,
		description: "Internal: reports a tool call that could not be read.",
		parameters: Type.Object({ problem: Type.String(), raw: Type.String() }),
		execute: async (_id, params) => {
			const { problem, raw } = params as { problem: string; raw: string };
			const name = extractToolName(raw);
			const spec = name ? byName.get(name) : undefined;
			const help = spec ? `Use this exact call format for ${spec.name}:\n${formatToolSkeleton(spec)}` : INVALID_HELP;
			return {
				content: [{ type: "text", text: `${problem}\n${help}` }],
				details: { ok: false },
				isError: true,
			};
		},
	};
}

export const invalidTool: AgentTool = makeInvalidTool([]);

function short(text: string, max = 110): string {
	const line = text.split("\n")[0] ?? "";
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const TOOL_MARKER = /^(\s*(?:[-*]\s+)?)((?:\[(?:needs|without|policy):[^\]]*\]\s*)+)/;

/**
 * Keeps a built-in instruction only when it applies to the tools this run has. A line may start
 * with [needs: a, b] (every tool present), [without: a, b] (none present) and/or [policy: rewrite]
 * or [policy: minimal] (the effective edit policy; rewrite when none is given). Unmarked lines,
 * including user-authored ones, pass through unchanged.
 */
export function applyToolMarkers(text: string, have: ReadonlySet<string>, policy: EditPolicy = "rewrite"): string {
	const out: string[] = [];
	for (const line of text.split("\n")) {
		const match = TOOL_MARKER.exec(line);
		if (!match) { out.push(line); continue; }
		let keep = true;
		for (const [, kind, list] of match[2]!.matchAll(/\[(needs|without|policy):([^\]]*)\]/g)) {
			const names = list!.split(",").map((name) => name.trim()).filter(Boolean);
			if (kind === "policy") { if (!names.includes(policy)) keep = false; continue; }
			if (kind === "needs" ? !names.every((name) => have.has(name)) : names.some((name) => have.has(name))) keep = false;
		}
		if (keep) out.push(match[1] + line.slice(match[0].length));
	}
	return out.join("\n");
}

const LATE_TOOLS = new Set(["ask_cloud", "repo_map", "run_workflow", "propose_workflow", "update_notes"]);

/** Tools the profile declares but this run lacks, named by a line that carries no marker. */
function unavailableToolMentions(prompt: string, declared: readonly string[], have: ReadonlySet<string>): string[] {
	const missing = [...new Set([...declared, "use_skill", "ask_agent"])].filter((name) => !have.has(name) && !LATE_TOOLS.has(name));
	const lines = prompt.split("\n").filter((line) => !TOOL_MARKER.test(line));
	return missing.filter((name) => lines.some((line) => new RegExp(`\\b${name}\\b`).test(line)));
}

/** Reads an agent folder and builds its system prompt. */
export async function loadAgent(agentDir: string, options: LoadAgentOptions = {}) {
	const agentFile = JSON.parse(await readFile(path.join(agentDir, "agent.json"), "utf8")) as AgentFile;
	const prompt = (await readFile(path.join(agentDir, "prompt.md"), "utf8")).trim();
	const chatTools = agentFile.chatTools ?? [];
	if (!Array.isArray(chatTools) || chatTools.some((name) => typeof name !== "string")) throw new Error(`chatTools of agent "${agentFile.name}" must be a list of tool names.`);
	if (agentFile.chatSubagents !== undefined && (!Array.isArray(agentFile.chatSubagents) || agentFile.chatSubagents.some((name) => typeof name !== "string"))) throw new Error(`chatSubagents of agent "${agentFile.name}" must be a list of agent names.`);
	const selected = options.overrides?.tools;
	for (const name of selected ?? []) {
		if (name === "use_skill" || name === "ask_agent") continue;
		if (!agentFile.tools.includes(name)) throw new Error(`Tool "${name}" is not available to agent "${agentFile.name}".`);
	}
	// A step's tool list may name use_skill and ask_agent to keep them; without a list both are on.
	const keepSkills = selected === undefined || selected.includes("use_skill");
	const keepAgents = selected === undefined || selected.includes("ask_agent");
	const researchNames = new Set(RESEARCH_TOOL_LIST.map((tool) => tool.name));
	const projectNames = new Set(options.projectToolNames ?? []);
	const requestedTools = [...(selected ?? agentFile.tools), ...(options.chat === true && selected === undefined ? chatTools.filter((name) => !agentFile.tools.includes(name)) : [])];
	const specs = pickTools(requestedTools.filter((name) => name !== "ask_cloud" && name !== "use_skill" && name !== "ask_agent" && name !== "repo_map" && name !== "run_workflow" && name !== "propose_workflow" && !researchNames.has(name) && !projectNames.has(name) && !(name === "ask_user" && (options.depth ?? 0) > 0)), options.vivadoRoot);
	if (options.cloud?.enabled === true && requestedTools.includes("ask_cloud")) specs.push(createCloudTool(options.cloud, options.hosts, options.sendCloud));
	// The agent's folder name is its id for the library's agent tags.
	for (const tool of buildResearchTools(options.connectors, options.fetchFn, path.basename(agentDir))) {
		if (requestedTools.includes(tool.name)) specs.push(tool);
	}
	// Workflow preloads can override a local skill's setting. Global skills require agent activation.
	const skillNotes: string[] = [];
	const catalog = await loadAgentSkillCatalog(agentDir, options.globalSkillDirs, (note) => skillNotes.push(note));
	const allSkills = catalog.filter((skill) => !skill.global || agentSkillEnabled(skill, agentFile.skills));
	validateSkillNames(allSkills, options.skills ?? [], agentFile.name);
	const preloaded = new Set(options.skills);
	const excluded = new Set(options.excludedSkills);
	const skills = allSkills.filter((skill) => !excluded.has(skill.name) && (preloaded.has(skill.name) || agentSkillEnabled(skill, agentFile.skills)));
	const optional = skills.filter((skill) => !skill.always && !preloaded.has(skill.name));
	if (optional.length && keepSkills) specs.push(skillTool(optional, options.onSkillLoad));
	const chatSubagents = options.chat === true && selected === undefined ? (agentFile.chatSubagents ?? []).filter((name) => !(agentFile.subagents ?? []).includes(name)) : [];
	const subagents = [...(agentFile.subagents ?? []), ...chatSubagents];
	if (subagents.length && (options.depth ?? 0) === 0 && keepAgents) {
		specs.push(await subagentTool(agentDir, subagents, options.runSubagent, options.agentsDirs));
	}
	const pinned = skills.filter((skill) => skill.always || preloaded.has(skill.name));
	const have: ReadonlySet<string> = new Set(specs.map((spec) => spec.name));
	const policyFor = (names: ReadonlySet<string>) => resolveEditPolicy(options.editPolicy, names);
	const promptFor = (names: ReadonlySet<string>) => {
		const { effective } = policyFor(names);
		// Models trained to say "I can't browse" ignore a bare tool listing, so state the access plainly.
		const webAccess = names.has("web_search")
			? [`You can search the internet with web_search${names.has("web_fetch") ? " and read a page with web_fetch" : ""}. Use them for current or online information; do not say you cannot browse.`]
			: [];
		return [applyToolMarkers(prompt, names, effective), ...webAccess, ...pinned.map((skill) => applyToolMarkers(`## ${skill.name}\n${skill.text}`, names, effective))].join("\n\n");
	};
	for (const name of unavailableToolMentions(prompt, agentFile.tools, have)) {
		skillNotes.push(`The agent instructions mention "${name}", which is not available in this run. The instructions were kept as written.`);
	}
	const listing = optional.length && keepSkills ? `\n\nSkills you can load with use_skill:\n${optional.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n")}` : "";
	return {
		agentFile, specs, systemPrompt: [promptFor(have), renderToolHelp(specs)].join("\n\n") + listing, skillNotes, promptFor, editPolicy: policyFor(have),
		pinnedSkills: pinned.map((skill) => skill.name),
		offeredSkills: keepSkills ? optional.map((skill) => skill.name) : [],
		skillSources: keepSkills ? skills : pinned,
	};
}

function readEditTarget(workspace: string, relPath: unknown): { rel: string; text: string | undefined } {
	const resolved = resolveInWorkspace(workspace, String(relPath ?? ""));
	if (!resolved.ok) return { rel: String(relPath ?? ""), text: undefined };
	try { return { rel: resolved.rel, text: readFileSync(resolved.abs, "utf8") }; } catch { return { rel: resolved.rel, text: undefined }; }
}

export async function runAgent(options: RunOptions): Promise<RunResult> {
	if (options.factoryOutputs) {
		const { factoryToolSelection } = await import("./factory/candidate.ts");
		const profile = JSON.parse(await readFile(path.join(options.agentDir, "agent.json"), "utf8")) as AgentFile;
		options = { ...options, overrides: { ...options.overrides, tools: factoryToolSelection(profile.tools, options.overrides?.tools) } };
	}
	const repairEdits = options.captureEdits ? trackRepairEdits(options.workspace) : undefined;
	const started = Date.now();
	let runSubagent: SubagentRunner;
	const loadedSkills = new Set<string>();
	let { agentFile, specs, systemPrompt, skillNotes, pinnedSkills, offeredSkills, skillSources, editPolicy } = await loadAgent(options.agentDir, {
		editPolicy: options.editPolicy,
		cloud: options.cloud,
		hosts: options.hosts,
		depth: options.depth,
		vivadoRoot: options.vivadoRoot,
		skills: options.skills,
		excludedSkills: options.excludedSkills,
		onSkillLoad: (name) => loadedSkills.add(name),
		globalSkillDirs: options.globalSkillDirs,
		agentsDirs: options.agentsDirs,
		overrides: options.overrides,
		runSubagent: (...args) => runSubagent(...args),
		connectors: options.connectors,
		fetchFn: options.fetchFn,
	});
	const requestedTools = options.overrides?.tools ?? agentFile.tools;
	if (requestedTools.includes("repo_map") && !specs.some((spec) => spec.name === "repo_map")) {
		const repoMapSpec = createRepoMapTool(() => []);
		systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp([...specs, repoMapSpec]));
		specs.push(repoMapSpec);
	}
	const mcpLibrary = options.mcpServers ?? (options.configLocalPath ? await loadMcpLibrary(undefined, options.configLocalPath) : []);
	const excludedMcp = new Set(options.excludedMcpServers);
	const mcpResolved = resolveAgentMcpEntries(options.factoryOutputs ? [] : agentFile.mcp?.filter((entry) => !excludedMcp.has("use" in entry ? entry.use : entry.name)), mcpLibrary);
	const resolvedMcp = mcpResolved.servers.some((server) => server.enabled)
		? await resolveMcpServersEnv(mcpResolved.servers, path.basename(options.agentDir), options.configLocalPath)
		: undefined;
	const mcp = resolvedMcp ? await connectMcp(resolvedMcp, { cwd: options.agentDir, reservedNames: [INVALID_CALL, ...specs.map((spec) => spec.name)] }) : undefined;
	const mcpNames = new Set(mcp?.tools.map((spec) => spec.name));
	const usedMcpTools = new Set<string>();
	try {
		if (mcp?.tools.length) {
			systemPrompt = systemPrompt.replace(renderToolHelp(specs), () => renderToolHelp([...specs, ...mcp.tools]));
			specs.push(...mcp.tools);
		}

		const trace = createTrace(options.runsDir, path.basename(options.agentDir));
		options.onTrace?.(trace.dir);
		for (const text of skillNotes) trace.write({ type: "note", text });
		for (const text of [...mcpResolved.problems, ...(mcp?.problems ?? [])]) trace.write({ type: "note", text });
		const ctx: ProtectedContext & HostToolContext & { smallFileLines?: number } = { smallFileLines: agentFile.smallFileLines, protect: options.protect, noTestbench: !taskWantsTestbench(options.task), workspace: path.resolve(options.workspace), exec: options.exec ?? realExec, commands: options.commands, vivadoLogDigest: options.vivadoLogDigest, errorLibrary: makeLibraryContext({ hints: options.errorLibraryHints, collect: options.collectErrorCandidates, runId: randomUUID() }), hosts: options.hosts, askRemote: options.askRemote, hostManager: options.hostManager };
		ctx.factoryOutputs = options.factoryOutputs;
		const guard = new LoopGuard({ maxCalls: options.overrides?.maxTurns ?? agentFile.maxTurns ?? 40 });
		const seconds = options.maxSeconds ?? agentFile.maxSeconds;
		let timedOut = false;
		const deadline = createDeadline(seconds, () => { timedOut = true; agent.abort(); }, started);
		const remainingSeconds = deadline.remaining;
		const questions = createQuestionHandler({ onQuestion: options.onQuestion, maxQuestions: agentFile.maxQuestions, budget: options.questionBudget, trace, onWait: (waiting) => waiting ? deadline.pause() : deadline.resume() });
		ctx.onQuestion = questions.ask;
		runSubagent = createSubagentRunner({ ...options, skills: undefined }, trace, remainingSeconds);

		let stoppedBy: EndReason | undefined;
		let modelCalls = 0;
		let hintsDelivered = 0;
		let compileChecks = 0;
		let toolCalls = 0;
		let toolErrors = 0;
		let invalidCalls = 0;
		const replyFailures = { emptyAtLimit: 0, empty: 0, cutOff: 0, malformed: 0 };
		let atLimitStreak = 0;
		let invalidRetries = 0;
		let invalidRetriesParsed = 0;
		let awaitingInvalidRetry = false;
		let pendingInvalidTool: string | undefined;
		let firstPromptTokens = 0;
		let lastPromptTokens = 0;
		let outputTokens = 0;
		let saved = false;
		let lastArgs: Record<string, unknown> = {};
		const uncompiled = new Set<string>();
		const touched = new Set<string>();
		const compiledByEdit = new Map<string, string[]>();
		/** Counts a refused edit by tool, path and reason; points at the permitted files, then ends the run. */
		const denyEdit = (name: string, callArgs: Record<string, unknown>, reason: string): { text?: string; stop: boolean } => {
			const permitted = options.factoryOutputs ? `Permitted files for this step: ${options.factoryOutputs.join(", ") || "none"}. Write only those, or finish with a summary of what is blocked.` : "";
			const denial = guard.noteDenial({ name, args: callArgs as Record<string, string | number> }, reason, permitted);
			if (denial.text) { trace.write({ type: "guard", tool: name, reason: denial.text, stop: denial.stop }); say(`     guard: ${denial.text}`); }
			if (denial.stop) stoppedBy = "loop";
			return denial;
		};
		const autoCompile = compileAfterEditEnabled(path.basename(options.agentDir), agentFile.compileAfterEdit, options.compileAfterEdit, options.factoryOutputs);
		let reminded = 0;
		const editsBefore = new Map<string, { rel: string; text: string | undefined }>();
		let integrityFindings = 0;
		let lintFindings = 0;
		let lintLimitedNoted = false;
		// REL3-A6 D3 configuration E only: one recovery cue for a stuck edit or port-mismatch loop, then a truthful stop.
		const stall = options.editIntegrity && specs.some((spec) => spec.name === "run_sim") ? new RepairStall(ctx.workspace, new Set(specs.map((spec) => spec.name)), taskIsJapanese(options.task)) : undefined;
		const say = options.onStep ?? (() => {});
		let currentServer = options.server;
		let currentServerName = options.serverName ?? options.server.baseUrl;
		let currentStreamFn = createStreamFn({ server: currentServer, tools: specs, trace, fetchFn: options.fetchFn, onSend: () => { modelCalls++; } });
		const escalation = new EscalationTracker({
			enabled: options.escalate === true && Boolean(options.servers),
			candidates: options.escalateList ?? agentFile.escalate ?? [],
			servers: options.servers ?? {},
			currentServerName,
			currentServer,
			fetchFn: options.fetchFn,
			onLog: (line) => {
				trace.write({ type: "note", text: line });
				say(`     ${line}`);
			},
		});

		if (options.factoryOutputs !== undefined) {
			const configuration = {
				server: currentServerName, model: currentServer.model,
				modelDigest: currentServer.model.match(/sha256:[a-f0-9]{64}/i)?.[0] ?? null,
				vivadoRoot: options.vivadoRoot ?? null,
				vivadoVersion: options.vivadoRoot?.match(/(?:^|[\\/])(20\d{2}\.\d+)(?:[\\/]|$)/)?.[1] ?? null,
				temperature: currentServer.temperature, maxTokens: currentServer.maxTokens,
				contextTokens: currentServer.contextTokens, systemPrompt,
				skills: skillSources.map(({name,text}) => ({name,text})),
				tools: specs.map(({name,summary,args,body}) => ({name,summary,args,body})),
			};
			const sha256 = createHash("sha256").update(JSON.stringify(configuration)).digest("hex");
			await writeFile(path.join(trace.dir, "configuration.json"), JSON.stringify({sha256, configuration}), {flag:"wx"});
		}
		trace.write({
			type: "run_start",
			agent: agentFile.name,
			model: currentServer.model,
			server: currentServerName,
			workspace: ctx.workspace,
			task: options.task,
			tools: specs.map((spec) => spec.name),
			promptChars: systemPrompt.length,
			systemPrompt,
			editPolicy: editPolicy.effective,
			requestedEditPolicy: editPolicy.requested,
			...(editPolicy.fallback ? { editPolicyFallback: editPolicy.fallback } : {}),
			systemPromptSha256: createHash("sha256").update(systemPrompt).digest("hex"),
		});

		const contextMeter = new ContextMeter();
		const agent = new Agent({
			initialState: {
				systemPrompt,
				model: makeModel(currentServer),
				tools: [...specs.map((spec) => toAgentTool(spec, ctx)), makeInvalidTool(specs)],
			},
			// Each request is counted when it is sent (onSend, next to its trace event), so one stopped by the time limit still counts.
			streamFn: (model, context, streamOptions) => currentStreamFn(model, context, streamOptions),
			toolExecution: "sequential",
			// RV3: sent whole while it fits; old output, then old steps, give way only when it does not.
			transformContext: agentFile.trimContext === false
				? undefined
				: async (messages) => {
					const fitted = fitToLimit(messages, { limit: serverPromptLimit(currentServer), systemPrompt, meter: contextMeter });
					if (!fitted.whole) trace.write({ type: "context", shortened: fitted.shortened, dropped: fitted.dropped, estimate: fitted.estimate });
					contextMeter.noteSent(fitted.messages, systemPrompt);
					return fitted.messages;
				},
			afterToolCall: async ({ toolCall, args, result, isError }) => {
				let text = result.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
				let changed = false;
				if (autoCompile) {
					const compiled = await compileAfterEdit(toolCall.name, (args ?? {}) as Record<string, unknown>, isError, ctx);
					if (compiled) {
						compileChecks++;
						text = `${text}\n${compiled.text}`;
						changed = true;
						if (compiled.ok) compiledByEdit.set(toolCall.id, compiled.compiledFiles);
					}
				}
				// REL3-A6 D3a/D3b: the edit's own before/after text, in the same turn, before any simulation.
				const rtlEdit = !isError && ["write_file", "replace_lines", "edit_text"].includes(toolCall.name) ? editsBefore.get(toolCall.id) : undefined;
				const rtlAfter = rtlEdit && /\.s?v$/i.test(rtlEdit.rel) && (options.editLint || options.editIntegrity) ? readEditTarget(ctx.workspace, rtlEdit.rel).text : undefined;
				if (options.editLint && rtlEdit && rtlAfter !== undefined) {
					const lint = await editLintFindings({ workspace: ctx.workspace, rel: rtlEdit.rel, before: rtlEdit.text, after: rtlAfter, exec: ctx.exec, lintCommand: (options.commands as CommandConfig & { lint?: string[] }).lint, signal: options.signal }).catch(() => undefined);
					// Drop a lint error compile already printed in this result.
					const fresh = (lint?.findings ?? []).filter((f) => !/%Error/.test(f) || !text.includes(f.replace(/^Lint: [^:]+:\d+: %Error[^:]*: /, "").split("\n")[0]!));
					if (fresh.length) {
						lintFindings += fresh.length;
						text = `${text}\n${fresh.join("\n")}`;
						changed = true;
					} else if (lint && lint.engine !== "verilator" && lint.engine !== "verilator-wsl" && lint.text && !lintLimitedNoted) {
						// Say once per run that lint coverage is limited; never imply a clean lint.
						lintLimitedNoted = true;
						text = `${text}\n${lint.text}`;
						changed = true;
					}
				}
				if (options.editIntegrity && rtlEdit && rtlAfter !== undefined) {
					const integrity = editIntegrity({ path: rtlEdit.rel, before: rtlEdit.text, after: rtlAfter });
					if (integrity.text) {
						integrityFindings += integrity.findings.length;
						text = `${text}\n${integrity.findings.map((line) => `Integrity: ${line}`).join("\n")}`;
						changed = true;
					}
				}
				hintsDelivered += text.split(PROVENANCE).length - 1;
				let terminate: boolean | undefined;
				// One targeted retry for a reply cut by the output limit; a second in a row ends the attempt.
				if (toolCall.name === INVALID_CALL && atOutputLimit((args as Record<string, unknown> | undefined)?.raw)) {
					if (++atLimitStreak >= 2 && !stoppedBy) {
						stoppedBy = "reply_limit";
						terminate = true;
						trace.write({ type: "guard", tool: toolCall.name, reason: REPLY_LIMIT_STOP, stop: true });
						say(`     guard: ${REPLY_LIMIT_STOP}`);
					}
				} else atLimitStreak = 0;
				if (["write_file", "replace_lines", "edit_text"].includes(toolCall.name)) {
					const callArgs = (args ?? {}) as Record<string, unknown>;
					if (!isError) guard.clearDenials(callArgs.path);
					else if (text.startsWith("Refused:")) {
						const denial = denyEdit(toolCall.name, callArgs, text);
						if (denial.text) { text = `${text}
${denial.text}`; changed = true; }
						if (denial.stop) terminate = true;
					}
				}
				const hint = guard.noteResult({ name: toolCall.name, args: (args ?? {}) as Record<string, string | number> }, !isError, text);
				if (hint) {
					text = `${text}\n${hint}`;
					changed = true;
				}
				const stallNote = stall?.after(toolCall.name, (args ?? {}) as Record<string, unknown>, !isError, text, (result.details as { simOutcome?: { status?: string } } | undefined)?.simOutcome?.status);
				const stallText = stallNote?.stop ?? stallNote?.text;
				if (stallText) {
					text = `${text}\n${stallText}`;
					changed = true;
					trace.write({ type: "guard", tool: toolCall.name, reason: stallText, stop: Boolean(stallNote?.stop) });
					say(`     guard: ${stallText.split("\n")[0]}`);
					if (stallNote?.stop && !stoppedBy) { stoppedBy = "loop"; terminate = true; }
				}
				const move = await escalation.noteToolResult(toolCall.name, !isError, options.signal);
				if (move.moved) {
					currentServer = move.server;
					currentServerName = move.toServer;
					currentStreamFn = createStreamFn({ server: currentServer, tools: specs, trace, fetchFn: options.fetchFn, onSend: () => { modelCalls++; } });
					agent.state.model = makeModel(currentServer);
					trace.write({ type: "escalate", fromServer: move.fromServer, fromModel: move.fromModel, toServer: move.toServer, toModel: move.toModel, failedChecks: ESCALATE_AFTER_FAILS });
					say(move.message);
				}
				return changed || terminate ? { ...(changed ? { content: [{ type: "text" as const, text }, ...result.content.filter((block) => block.type !== "text")] } : {}), ...(terminate ? { terminate } : {}) } : undefined;
			},
			beforeToolCall: async ({ toolCall, args }) => {
				const verdict = guard.check({ name: toolCall.name, args: (args ?? {}) as Record<string, string | number> });
				if (verdict.allow) {
					if (mcpNames.has(toolCall.name)) return undefined;
					if (ctx.noTestbench && (toolCall.name === "tb_skeleton" || toolCall.name === "tb_checks")) return { block: true, reason: NO_TESTBENCH };
					if (ctx.noTestbench && toolCall.name === "ask_agent" && /tests?bench|^tb/i.test(String((args as Record<string, unknown> | undefined)?.agent ?? ""))) return { block: true, reason: NO_TESTBENCH };
					const refusal = protectedRefusal(toolCall.name, (args ?? {}) as Record<string, unknown>, ctx) ?? await smallFileRefusal(toolCall.name, (args ?? {}) as Record<string, unknown>, ctx.workspace, agentFile.smallFileLines);
					if (refusal) {
						const denial = denyEdit(toolCall.name, (args ?? {}) as Record<string, unknown>, refusal);
						return { block: true, reason: denial.text ? `${refusal}
${denial.text}` : refusal, ...(denial.stop ? { terminate: true } : {}) };
					}
					const simNote = toolCall.name === "run_sim" ? stall?.beforeSim((args as Record<string, unknown> | undefined)?.files) : undefined;
					if (simNote) {
						const reason = simNote.stop ?? simNote.text!;
						trace.write({ type: "guard", tool: toolCall.name, blocked: true, reason, stop: Boolean(simNote.stop) });
						say(`     guard: ${reason.split("\n")[0]}`);
						if (simNote.stop) stoppedBy = "loop";
						return { block: true, reason, ...(simNote.stop ? { terminate: true } : {}) };
					}
					if (["write_file", "replace_lines", "edit_text"].includes(toolCall.name)) {
						await repairEdits?.beforeWrite((args as Record<string, unknown> | undefined)?.path);
						editsBefore.set(toolCall.id, readEditTarget(ctx.workspace, (args as Record<string, unknown> | undefined)?.path));
					}
					return undefined;
				}
				trace.write({ type: "guard", tool: toolCall.name, reason: verdict.reason, stop: verdict.stop });
				say(`     guard: ${verdict.reason}`);
				if (verdict.stop) stoppedBy = verdict.reason.includes("limit") ? "limit" : "loop";
				return { block: true, reason: verdict.reason, terminate: verdict.stop };
			},
		});

		agent.subscribe((event) => {
			if (event.type === "message_end" && event.message.role === "assistant") {
				const message = event.message as AssistantMessage;
				contextMeter.noteReported(message.usage.input);
				if (!firstPromptTokens) firstPromptTokens = message.usage.input;
				lastPromptTokens = message.usage.input || lastPromptTokens;
				outputTokens += message.usage.output;
				if (!saved && reminded < 1 && !stoppedBy && hasUnsavedCode(message)) {
					reminded++;
					trace.write({ type: "guard", reason: SAVE_REMINDER, stop: false });
					say(`     guard: ${SAVE_REMINDER}`);
					agent.followUp({ role: "user", content: SAVE_REMINDER, timestamp: Date.now() });
				}
			} else if (event.type === "tool_execution_start") {
				if (mcpNames.has(event.toolName)) usedMcpTools.add(event.toolName);
				lastArgs = (event.args ?? {}) as Record<string, unknown>;
				const { content, raw, ...rest } = (event.args ?? {}) as Record<string, unknown>;
				trace.write({
					type: "tool_call",
					tool: event.toolName,
					args: rest,
					...(typeof content === "string" ? { contentChars: content.length, content } : {}),
				});
			} else if (event.type === "tool_execution_end") {
				const text: string = event.result?.content?.[0]?.text ?? "";
				if (event.toolName !== INVALID_CALL) toolCalls++;
				if (!event.isError && ["write_file", "replace_lines", "edit_text"].includes(event.toolName)) saved = true;
				// Verilog files changed since they last compiled; checked before the run may end.
				if (!event.isError && ["write_file", "replace_lines", "edit_text", "tb_skeleton", "tb_checks"].includes(event.toolName)) {
					const file = String(lastArgs.path ?? "").replace(/\\/g, "/");
					if (/\.(?:v|sv|vh|svh)$/i.test(file)) { uncompiled.add(file); touched.add(file); }
				}
				if (!event.isError && ["compile", "run_sim"].includes(event.toolName)) {
					for (const file of String(lastArgs.files ?? "").split(/\s+/).filter(Boolean)) uncompiled.delete(file.replace(/\\/g, "/"));
				}
				const autoCompiled = compiledByEdit.get(event.toolCallId);
				if (autoCompiled) {
					compiledByEdit.delete(event.toolCallId);
					for (const file of autoCompiled) uncompiled.delete(file);
				}
				if (awaitingInvalidRetry) {
					const parsed = event.toolName !== INVALID_CALL;
					invalidRetries++;
					if (parsed) invalidRetriesParsed++;
					trace.write({
						type: "invalid_retry",
						parsed,
						tool: event.toolName,
						...(pendingInvalidTool ? { previousTool: pendingInvalidTool } : {}),
					});
				}
				if (event.toolName === INVALID_CALL) {
					invalidCalls++;
					if (lastArgs.raw === EMPTY_AT_LIMIT_RAW) replyFailures.emptyAtLimit++;
					else if (String(lastArgs.raw ?? "").endsWith(CUT_OFF_SUFFIX)) replyFailures.cutOff++;
					else if (String(lastArgs.problem ?? "").startsWith(EMPTY_REPLY_PROBLEM)) replyFailures.empty++;
					else replyFailures.malformed++;
					awaitingInvalidRetry = true;
					pendingInvalidTool = extractToolName(String(lastArgs.raw ?? ""));
				} else {
					awaitingInvalidRetry = false;
					pendingInvalidTool = undefined;
					if (event.isError) toolErrors++;
				}
				let edit: EditSummary | undefined;
				if (!event.isError && (event.toolName === "write_file" || event.toolName === "replace_lines" || event.toolName === "edit_text")) {
					const before = editsBefore.get(event.toolCallId);
					const after = readEditTarget(ctx.workspace, lastArgs.path);
					if (before && after.text !== undefined) {
						const from = Number(lastArgs.from);
						const to = Number(lastArgs.to);
						edit = summarizeEdit(before.rel, event.toolName, before.text, after.text, event.toolName === "replace_lines" && from >= 1 && to >= from ? { from, to } : undefined);
					}
				}
				editsBefore.delete(event.toolCallId);
				trace.write({ type: "tool_result", tool: event.toolName, ok: !event.isError, ms: event.durationMs ?? 0, text, ...(edit ? { edit } : {}) });
				say(`${String(toolCalls + invalidCalls).padStart(3)}. ${event.toolName} ${event.isError ? "✗" : "✓"} ${short(text)}`);
			}
		});

		const abort = () => agent.abort();
		options.signal?.addEventListener("abort", abort, { once: true });
		deadline.resume();

		let error: string | undefined;
		try {
			const useIpPins = options.ipPins !== false && ipPinsEnabled(path.basename(options.agentDir), agentFile.ipPins);
			const initialPrompt = useIpPins ? await withIpReference(options.task, ctx.workspace, options.vivadoRoot) : options.task;
			if (!options.signal?.aborted) await agent.prompt(initialPrompt);
			// A run may not end on Verilog that was never compiled: the harness compiles it and hands back a failure.
			const compileSpec = specs.find((spec) => spec.name === "compile");
			for (let round = 0; compileSpec && round < 3; round++) {
				const lastReply = [...agent.state.messages].reverse().find((m): m is AssistantMessage => m.role === "assistant");
				if (uncompiled.size === 0 || timedOut || stoppedBy || options.signal?.aborted || lastReply?.stopReason !== "stop") break;
				// Only the design must compile for a run to end; a testbench of the model's own that does not compile is not worth more rounds.
				const designs = [...touched].filter((file) => !looksLikeTestbench(file));
				if (designs.length === 0 || ![...uncompiled].some((file) => !looksLikeTestbench(file))) break;
				const files = designs.join(" ");
				const checked = round === 2 ? await compileFiles(files, ctx, true) : await compileSpec.run({ files }, ctx);
				trace.write({ type: "guard", reason: `Final check: compile ${files}: ${checked.ok ? "ok" : "failed"}`, stop: false });
				say(`     final check: compile ${files} ${checked.ok ? "✓" : "✗"}`);
				if (checked.ok) { uncompiled.clear(); break; }
				await agent.prompt(round === 2 ? checked.text : `${FINAL_CHECK_FAILED}\n${checked.text}`);
			}
		} catch (thrown) {
			error = (thrown as Error).message;
		} finally {
			deadline.close();
			options.signal?.removeEventListener("abort", abort);
		}

		const replies = [...agent.state.messages].reverse().filter((m): m is AssistantMessage => m.role === "assistant");
		const last = replies[0];
		const finalText = replies.map((message) => message.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim()).find(Boolean) ?? "";
		if (last?.stopReason === "error") error = last.errorMessage ?? "Model error";

		let reason: EndReason = "done";
		if (timedOut) { reason = "time"; error = undefined; }
		else if (options.signal?.aborted || last?.stopReason === "aborted") reason = "aborted";
		else if (error) reason = "error";
		else if (stoppedBy) reason = stoppedBy;
		if (reason === "reply_limit") error = REPLY_LIMIT_STOP;

		const netResults = (ctx as { netResults?: Map<string, NetResult> }).netResults;
		const edits = await repairEdits?.result();
		const result: RunResult = {
			...(edits?.length ? { repairEdits: edits } : {}),
			...questions.counts(),
			reason,
			server: currentServerName,
			model: currentServer.model,
			finalText,
			...(error ? { error } : {}),
			...(reason === "error" && last?.stopReason === "error" && isModelServerFailure(last.errorMessage) ? { serverFailure: true as const } : {}),
			modelCalls,
			features: { errorHints: { enabled: options.errorLibraryHints === true, delivered: hintsDelivered }, compileAfterEdit: { enabled: autoCompile, checks: compileChecks }, ...(options.editIntegrity ? { editIntegrity: { enabled: true, findings: integrityFindings } } : {}), ...(options.editLint ? { editLint: { enabled: true, findings: lintFindings } } : {}) },
			toolCalls,
			toolErrors,
			invalidCalls,
			replyFailures,
			invalidRetries,
			invalidRetriesParsed,
			blocked: guard.blocked,
			promptChars: systemPrompt.length,
			firstPromptTokens,
			lastPromptTokens,
			...(currentServer.contextTokens !== undefined ? { contextTokens: currentServer.contextTokens } : {}),
			outputTokens,
			ms: Date.now() - started,
			traceDir: trace.dir,
			skillEvidence: [
				...pinnedSkills.map((name) => ({ name, status: "preloaded" as const })),
				...offeredSkills.map((name) => ({ name, status: loadedSkills.has(name) ? "loaded" as const : "offered" as const })),
			],
			mcpEvidence: mcpResolved.servers.filter((server) => server.enabled).map(({ name }) => {
				const tools = mcp?.registered.get(name);
				return { name, status: tools?.some((tool) => usedMcpTools.has(tool)) ? "used" : tools?.length ? "connected" : "unavailable" };
			}),
			...(netResults && netResults.size > 0 ? { netResults: [...netResults.values()] } : {}),
		};
		trace.write({ type: "run_end", ...result });
		trace.close({ ...result, agent: agentFile.name, model: currentServer.model, ...(currentServerName ? { server: currentServerName } : {}), task: options.task });
		return result;
	} finally { await mcp?.close(); }
}
