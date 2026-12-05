/**
 * What an eval run used, saved as setup.json in its folder when it starts: the workflow as run,
 * the model server, and for each agent step the agent, the skills it could load or had preloaded,
 * its MCP servers, tools and helper agents. Later edits to agents or skills do not change it.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveAgentMcpEntries, type McpLibraryServer } from "../../../src/config.ts";
import type { ServerConfig } from "../../../src/model.ts";
import type { AgentFile } from "../../../src/agent.ts";
import type { Workflow } from "../../../src/shared/api.ts";
import { agentSkillEnabled, loadAgentSkillCatalog } from "../../../src/skills.ts";

export interface StepSetup {
	step: string;
	name: string;
	type: string;
	agent?: { id: string; name: string };
	/** Skills the agent may load during the step. */
	skills?: string[];
	/** Skills put in the prompt from the start (marked always, or named by the step). */
	preloaded?: string[];
	mcp?: string[];
	/** MCP entries the agent names that could not be resolved (for example missing from the library). */
	mcpProblems?: string[];
	tools?: string[];
	helpers?: string[];
	reference?: { kind: string; source: string };
	onFail?: { back: string; maxRounds: number };
}

export interface RunSetup {
	savedAt: string;
	workflow: Workflow;
	server: { id: string; model: string; temperature?: number; contextTokens?: number; maxTokens?: number };
	secondsPerProblem?: number;
	repeats: number;
	steps: StepSetup[];
}

export async function describeRunSetup(input: {
	workflow: Workflow;
	serverId: string;
	server: ServerConfig;
	repeats: number;
	seconds?: number;
	agentDirOf: (id: string) => Promise<string>;
	globalSkillDirs?: readonly string[];
	mcpLibrary?: readonly McpLibraryServer[];
	now?: Date;
}): Promise<RunSetup> {
	const { workflow, server } = input;
	const maxTokens = typeof server.extra?.max_tokens === "number" ? server.extra.max_tokens : undefined;
	const steps: StepSetup[] = [];
	for (const step of workflow.steps) {
		if (step.enabled === false) continue;
		const entry: StepSetup = { step: step.id, name: step.name, type: step.type };
		if (step.onFail) entry.onFail = { back: step.onFail.goTo, maxRounds: step.onFail.maxRounds };
		if (step.type === "agent") {
			const dir = await input.agentDirOf(step.agent);
			const profile = JSON.parse(await readFile(path.join(dir, "agent.json"), "utf8").catch(() => "null")) as AgentFile | null;
			entry.agent = { id: step.agent, name: profile?.name ?? step.agent };
			if (profile) {
				const catalog = await loadAgentSkillCatalog(dir, input.globalSkillDirs).catch(() => []);
				const excluded = new Set(step.excludedSkills ?? []);
				const enabled = catalog.filter((skill) => agentSkillEnabled(skill, profile.skills) && !excluded.has(skill.name));
				entry.skills = enabled.map((skill) => skill.name).sort();
				entry.preloaded = [...new Set([...enabled.filter((skill) => skill.always).map((skill) => skill.name), ...(step.skills ?? [])])].sort();
				const excludedMcp = new Set(step.excludedMcpServers ?? []);
				const resolved = resolveAgentMcpEntries(profile.mcp, input.mcpLibrary);
				entry.mcp = resolved.servers.filter((item) => item.enabled && !excludedMcp.has(item.name)).map((item) => item.name);
				if (resolved.problems.length) entry.mcpProblems = resolved.problems;
				entry.tools = step.tools?.length ? [...step.tools] : [...profile.tools];
				entry.helpers = [...(profile.subagents ?? [])];
			}
			if (step.referenceContext) entry.reference = { kind: step.referenceContext.kind, source: step.referenceContext.source };
		} else if (step.type === "research") {
			entry.tools = [...(step.tools ?? [])];
		}
		steps.push(entry);
	}
	return {
		savedAt: (input.now ?? new Date()).toISOString(),
		workflow,
		server: {
			id: input.serverId,
			model: server.model,
			...(server.temperature !== undefined ? { temperature: server.temperature } : {}),
			...(server.contextTokens !== undefined ? { contextTokens: server.contextTokens } : {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
		},
		...(input.seconds !== undefined ? { secondsPerProblem: input.seconds } : {}),
		repeats: input.repeats,
		steps,
	};
}
