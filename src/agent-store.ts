import { cp, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { cloudToolInfo } from "./cloud/tool.ts";
import { loadAgent } from "./agent.ts";
import { saveMcpEnv, type ConnectorsConfig, type McpLibraryServer } from "./config.ts";
import { isHttpMcpUrl, type McpServer } from "./mcp.ts";
import { isValidSkillName } from "./skill-import.ts";
import { agentSkillEnabled, globalSkillDirsForAgents, loadAgentSkillCatalog, loadSkills } from "./skills.ts";
import { ALL_TOOLS } from "./tools/index.ts";
import { netTools } from "./tools/net/index.ts";
import { isResearchToolEnabled, RESEARCH_TOOL_LIST } from "./tools/research/index.ts";

const NET_TOOL_NAMES = new Set(netTools.map((tool) => tool.name));

/** Tools the session builds itself (not in ALL_TOOLS) that an agent can still switch on. */
const SESSION_TOOLS: { name: string; summary: string }[] = [
	cloudToolInfo,
	{ name: "repo_map", summary: "Show a compact map of project files, modules, ports, and functions." },
	{ name: "run_workflow", summary: "Run a saved workflow on this project and wait for its result." },
	{ name: "propose_workflow", summary: "Draft a workflow for the user to review and save in Workflows." },
];
const LISTED_TOOLS = [...ALL_TOOLS, ...SESSION_TOOLS, ...RESEARCH_TOOL_LIST];
import { ipPinsEnabled } from "./tools/ip/settings.ts";
import { compileAfterEditEnabled } from "./tools/compile_settings.ts";
import type { AgentDetail, AgentUpdate, McpServerInfo } from "./shared/agents.ts";

export interface McpServerUpdate extends McpServerInfo {
	tools?: string[];
	envKeys?: string[];
	env?: Record<string, string>;
}

export class AgentStoreError extends Error {
	constructor(readonly status: number, message: string) { super(message); }
}
function invalid(message: string): never { throw new AgentStoreError(400, message); }
function agentPath(dir: string, id: string): string {
	if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) invalid("Agent id must be 1 to 32 lowercase letters, digits, dashes or underscores, starting with a letter or digit.");
	return path.join(dir, id);
}
export type AgentDirs = string | string[];

function toDirs(dirs: AgentDirs): string[] {
	return Array.isArray(dirs) ? dirs : [dirs];
}

async function existing(dirs: AgentDirs, id: string): Promise<string> {
	for (const dir of toDirs(dirs)) {
		const folder = agentPath(dir, id);
		try {
			const stat = await lstat(folder);
			if (!stat.isDirectory() || stat.isSymbolicLink()) throw new AgentStoreError(404, "No such agent.");
			await readFile(path.join(folder, "agent.json"), "utf8");
			return folder;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	throw new AgentStoreError(404, "No such agent.");
}
async function entries(dirs: AgentDirs): Promise<{ id: string; file: Record<string, unknown> }[]> {
	const seen = new Map<string, Record<string, unknown>>();
	for (const dir of toDirs(dirs)) {
		let names;
		try { names = await readdir(dir, { withFileTypes: true }); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
		for (const entry of names) {
			if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(entry.name) || seen.has(entry.name)) continue;
			try { seen.set(entry.name, JSON.parse(await readFile(path.join(dir, entry.name, "agent.json"), "utf8")) as Record<string, unknown>); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
		}
	}
	return [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([id, file]) => ({ id, file }));
}
export interface AgentStoreOptions {
	mcpLibrary?: readonly McpLibraryServer[];
	connectors?: ConnectorsConfig;
	projectTools?: readonly { name: string; summary: string }[];
	extraToolNames?: readonly string[];
}

export async function listAgentDetails(agentsDirs: AgentDirs, options?: AgentStoreOptions): Promise<AgentDetail[]> {
	return Promise.all((await entries(agentsDirs)).map((entry) => readAgentDetail(agentsDirs, entry.id, options)));
}
export async function readAgentDetail(agentsDirs: AgentDirs, id: string, options?: AgentStoreOptions): Promise<AgentDetail> {
	const folder = await existing(agentsDirs, id);
	const globalSkillDirs = globalSkillDirsForAgents(toDirs(agentsDirs));
	const projectToolNames = [...(options?.projectTools?.map((tool) => tool.name) ?? []), ...(options?.extraToolNames ?? [])];
	const { agentFile: file, systemPrompt } = await loadAgent(folder, { projectToolNames, globalSkillDirs, agentsDirs: toDirs(agentsDirs) });
	const raw = JSON.parse(await readFile(path.join(folder, "agent.json"), "utf8")) as Record<string, unknown>;
	const library = options?.mcpLibrary ?? [];
	const mcp: McpServerInfo[] = (file.mcp ?? []).map((entry) => {
		if ("use" in entry && typeof entry.use === "string") {
			const lib = library.find((item) => item.name === entry.use);
			const envKeys = lib ? [...new Set([...(lib.envKeys ?? []), ...Object.keys(lib.env ?? {})])] : [];
			return {
				name: entry.use,
				use: entry.use,
				command: lib?.command ?? "",
				args: lib?.args ?? [],
				...(lib?.url ? { url: lib.url } : {}),
				enabled: entry.enabled ?? true,
				...(entry.tools !== undefined ? { tools: entry.tools } : {}),
				...(envKeys.length > 0 ? { envKeys } : {}),
				...(!lib ? { missing: true } : {}),
			};
		}
		const { name, command, args, url, enabled, tools, envKeys } = entry as McpServer;
		return {
			name, command: command ?? "", args: args ?? [], enabled,
			...(url ? { url } : {}),
			...(tools !== undefined ? { tools } : {}),
			...(envKeys !== undefined ? { envKeys } : {}),
		};
	});
	const listedNames = new Set(LISTED_TOOLS.map((tool) => tool.name));
	const tools: import("./shared/agents.ts").ToolInfo[] = [
		...[...ALL_TOOLS, ...SESSION_TOOLS].map((tool) => ({
			name: tool.name,
			summary: tool.summary,
			enabled: file.tools.includes(tool.name),
			group: "built-in" as const,
			...(NET_TOOL_NAMES.has(tool.name) ? { subgroup: "network" } : {}),
		})),
		...RESEARCH_TOOL_LIST.map((tool) => ({
			name: tool.name,
			summary: tool.summary,
			enabled: file.tools.includes(tool.name),
			group: "research" as const,
			connectorEnabled: isResearchToolEnabled(tool.name, options?.connectors),
		})),
		...(options?.projectTools ?? [])
			.filter((tool) => !listedNames.has(tool.name))
			.map((tool) => ({
				name: tool.name,
				summary: tool.summary,
				enabled: file.tools.includes(tool.name),
				group: "project" as const,
			})),
	];
	return {
		id, ipPins: ipPinsEnabled(id, file.ipPins), compileAfterEdit: compileAfterEditEnabled(id, file.compileAfterEdit), ...(Array.isArray(file.escalate) ? { escalate: file.escalate.filter((item): item is string => typeof item === "string") } : {}), name: file.name, prompt: await readFile(path.join(folder, "prompt.md"), "utf8"),
		tools,
		skills: (await loadAgentSkillCatalog(folder, globalSkillDirs)).map((skill) => ({
			name: skill.name, description: skill.description, always: skill.always,
			enabled: agentSkillEnabled(skill, file.skills), ...(skill.global ? { global: true as const } : {}),
		})),
		subagents: (await entries(agentsDirs)).filter((entry) => entry.id !== id).map((entry) => ({ id: entry.id, name: String(entry.file.name), enabled: Array.isArray(raw.subagents) && raw.subagents.includes(entry.id) })),
		mcp,
		maxTurns: file.maxTurns ?? 40, maxSeconds: file.maxSeconds ?? null, smallFileLines: file.smallFileLines ?? 0, trimContext: file.trimContext !== false,
		promptChars: systemPrompt.length,
	};
}
function strings(value: unknown, label: string): asserts value is string[] {
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) invalid(`${label} must be a list of names.`);
}
function integer(value: unknown, min: number, max: number, label: string): void {
	if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) invalid(`${label} must be a whole number from ${min} to ${max}.`);
}
function validName(name: unknown): asserts name is string {
	if (typeof name !== "string" || !name.trim()) invalid("Name must be a non-empty string.");
}
export async function saveAgent(agentsDirs: AgentDirs, id: string, update: AgentUpdate, configLocalPath?: string, options?: AgentStoreOptions): Promise<AgentDetail> {
	const source = await existing(agentsDirs, id);
	if (!update || typeof update !== "object") invalid("Expected an agent update.");
	validName(update.name);
	if (typeof update.prompt !== "string") invalid("Prompt must be text.");
	strings(update.tools, "Tools"); strings(update.skills, "Skills"); strings(update.subagents, "Sub-agents");
	if (update.mcp !== undefined) {
		if (!Array.isArray(update.mcp)) invalid("MCP servers must be a list.");
		const names = new Set<string>();
		for (const server of update.mcp as McpServerUpdate[]) {
			const refName = server && typeof server.use === "string" ? server.use : server?.name;
			if (!server || typeof refName !== "string" || !/^[a-z0-9][a-z0-9_]{0,23}$/.test(refName)) invalid("MCP server names must be 1 to 24 lowercase letters, digits or underscores, starting with a letter or digit.");
			if (names.has(refName)) invalid("MCP server names must be unique.");
			names.add(refName);
			if (server.use === undefined) {
				if (server.url !== undefined && typeof server.url !== "string") invalid("MCP server address must start with http:// or https://.");
				const url = typeof server.url === "string" ? server.url.trim() : "";
				if (url) {
					if (!isHttpMcpUrl(url)) invalid("MCP server address must start with http:// or https://.");
					if (server.command !== undefined && typeof server.command !== "string") invalid("MCP server command must be text.");
					if (server.args !== undefined) strings(server.args, "MCP server arguments");
				} else {
					if (typeof server.command !== "string" || !server.command.trim()) invalid("MCP server command must not be empty.");
					strings(server.args, "MCP server arguments");
				}
			}
			if (server.tools !== undefined) strings(server.tools, "MCP server tools");
			if (server.envKeys !== undefined) strings(server.envKeys, "MCP server env keys");
			if (typeof server.enabled !== "boolean") invalid("MCP server enabled must be a boolean.");
		}
	}
	for (const name of update.tools) {
		const isListed = LISTED_TOOLS.some((tool) => tool.name === name);
		const isExtra = options?.extraToolNames?.includes(name) || options?.projectTools?.some((tool) => tool.name === name);
		if (!isListed && !isExtra) invalid(`No such tool: ${name}.`);
	}
	const skills = await loadAgentSkillCatalog(source, globalSkillDirsForAgents(toDirs(agentsDirs)));
	for (const name of update.skills) if (!skills.some((skill) => skill.name === name)) invalid(`No such skill: ${name}.`);
	const agents = await entries(agentsDirs);
	for (const name of update.subagents) {
		if (name === id) invalid("An agent cannot be its own sub-agent.");
		if (!agents.some((agent) => agent.id === name)) invalid(`No such sub-agent: ${name}.`);
	}
	integer(update.maxTurns, 1, 200, "Most tool calls");
	if (update.maxSeconds !== null) integer(update.maxSeconds, 30, 7200, "Time limit");
	integer(update.smallFileLines, 0, 2000, "Whole file line limit");
	if (update.ipPins !== undefined && typeof update.ipPins !== "boolean") invalid("IP pins up front must be a boolean.");
	if (update.compileAfterEdit !== undefined && typeof update.compileAfterEdit !== "boolean") invalid("Compile after every edit must be a boolean.");
	if (update.escalate !== undefined) {
		strings(update.escalate, "Escalate servers");
		if (update.escalate.some((s) => !s.trim())) invalid("Escalate server names must not be blank.");
	}
	if (typeof update.trimContext !== "boolean") invalid("Trim context must be a boolean.");
	const file = JSON.parse(await readFile(path.join(source, "agent.json"), "utf8")) as Record<string, unknown>;
	if (update.mcp !== undefined) {
		const previous = Array.isArray(file.mcp) ? file.mcp as { name?: string; use?: string; env?: unknown; envKeys?: string[]; tools?: string[] }[] : [];
		const nextMcp: Record<string, unknown>[] = [];
		for (const server of update.mcp as McpServerUpdate[]) {
			if (typeof server.use === "string") {
				nextMcp.push({
					use: server.use,
					enabled: server.enabled,
					...(server.tools !== undefined ? { tools: server.tools } : {}),
				});
				continue;
			}
			const prev = previous.find((item) => item.name === server.name);
			let envKeys = server.envKeys ?? prev?.envKeys;
			if (server.env && Object.keys(server.env).length > 0 && configLocalPath) {
				await saveMcpEnv(configLocalPath, id, server.name, server.env);
				envKeys = Object.keys(server.env);
			}
			const url = typeof server.url === "string" && server.url.trim() ? server.url.trim() : undefined;
			const entry: Record<string, unknown> = {
				name: server.name,
				command: url ? (server.command ?? "") : server.command,
				args: server.args ?? [],
				...(url ? { url } : {}),
				enabled: server.enabled,
				...(server.tools !== undefined ? { tools: server.tools } : {}),
				...(envKeys?.length ? { envKeys } : {}),
				...(prev?.env !== undefined ? { env: prev.env } : {}),
			};
			nextMcp.push(entry);
		}
		file.mcp = nextMcp;
	}
	Object.assign(file, {
		...(update.ipPins !== undefined ? { ipPins: update.ipPins } : {}),
		...(update.compileAfterEdit !== undefined ? { compileAfterEdit: update.compileAfterEdit } : {}),
		...(update.escalate !== undefined ? { escalate: update.escalate } : {}),
		name: update.name, tools: update.tools, skills: [...new Set(update.skills)], subagents: update.subagents,
		maxTurns: update.maxTurns, maxSeconds: update.maxSeconds, smallFileLines: update.smallFileLines, trimContext: update.trimContext,
	});
	if (update.maxSeconds === null) delete file.maxSeconds;
	const targetDir = toDirs(agentsDirs)[0]!;
	const folder = agentPath(targetDir, id);
	if (path.resolve(source) !== path.resolve(folder)) {
		await mkdir(targetDir, { recursive: true });
		await cp(source, folder, { recursive: true });
	}
	await writeFile(path.join(folder, "agent.json"), JSON.stringify(file, null, "\t") + "\n");
	await writeFile(path.join(folder, "prompt.md"), update.prompt);
	return readAgentDetail(agentsDirs, id, options);
}
export async function createAgent(agentsDirs: AgentDirs, id: string, name: string): Promise<AgentDetail> {
	const targetDir = toDirs(agentsDirs)[0]!;
	const folder = agentPath(targetDir, id);
	validName(name);
	if ((await entries(agentsDirs)).some((entry) => entry.id === id)) invalid("An agent with this id already exists.");
	await mkdir(targetDir, { recursive: true });
	try { await mkdir(folder); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") invalid("An agent with this id already exists."); throw error; }
	await writeFile(path.join(folder, "agent.json"), JSON.stringify({ name, tools: ["read_file", "write_file"], skills: [] }, null, "\t") + "\n");
	await writeFile(path.join(folder, "prompt.md"), "Describe what this agent is for and how it should work.");
	return readAgentDetail(agentsDirs, id);
}
export async function deleteAgent(agentsDirs: AgentDirs, id: string): Promise<void> {
	const folder = await existing(agentsDirs, id);
	const targetDir = toDirs(agentsDirs)[0]!;
	if (path.resolve(folder) !== path.resolve(agentPath(targetDir, id))) invalid("Built-in agents cannot be deleted.");
	const agents = await entries(agentsDirs);
	if (agents.length <= 1) invalid("Cannot delete the last agent.");
	const parent = agents.find((entry) => entry.id !== id && Array.isArray(entry.file.subagents) && entry.file.subagents.includes(id));
	if (parent) invalid(`Cannot delete this agent because ${String(parent.file.name)} lists it as a sub-agent.`);
	await rm(folder, { recursive: true });
}

export async function writableAgentDir(agentsDirs: AgentDirs, id: string): Promise<string> {
	const source = await existing(agentsDirs, id);
	const targetDir = toDirs(agentsDirs)[0]!;
	const folder = agentPath(targetDir, id);
	if (path.resolve(source) !== path.resolve(folder)) {
		await mkdir(targetDir, { recursive: true });
		await cp(source, folder, { recursive: true });
	}
	return folder;
}

export async function readAgentSkill(agentsDirs: AgentDirs, id: string, skillName: string): Promise<{ name: string; description: string; always: boolean; text: string }> {
	const folder = await existing(agentsDirs, id);
	const skills = await loadSkills(folder);
	const skill = skills.find((s) => s.name === skillName);
	if (!skill) throw new AgentStoreError(404, "No such skill.");
	return skill;
}

export async function saveAgentSkill(
	agentsDirs: AgentDirs,
	id: string,
	skillName: string,
	update: { description: string; always: boolean; text: string },
): Promise<{ name: string; description: string; always: boolean; text: string }> {
	if (!isValidSkillName(skillName)) invalid("Skill name must be 1 to 64 lowercase letters, digits, or dashes.");
	const description = typeof update.description === "string" ? update.description.replace(/\r?\n/g, " ").trim() : "";
	if (!description) invalid("Skill description must not be empty.");
	if (typeof update.always !== "boolean") invalid("Always must be a boolean.");
	if (typeof update.text !== "string") invalid("Skill text must be text.");
	if (update.text.length > 50_000) invalid("Skill text must be at most 50 000 characters.");
	const source = await existing(agentsDirs, id);
	const catalog = await loadAgentSkillCatalog(source, globalSkillDirsForAgents(toDirs(agentsDirs)));
	if (catalog.some((skill) => skill.name === skillName && skill.global)) invalid("Global skills are edited in the skill library.");
	const folder = await writableAgentDir(agentsDirs, id);
	const skillsDir = path.join(folder, "skills");
	await mkdir(skillsDir, { recursive: true });
	const content = `---\nname: ${skillName}\ndescription: ${description}\nalways: ${update.always}\n---\n\n${update.text.trim()}\n`;
	await writeFile(path.join(skillsDir, `${skillName}.md`), content, "utf8");
	return { name: skillName, description, always: update.always, text: update.text.trim() };
}
