import type { AgentDetail } from "../../../src/shared/agents.ts";
import type { Workflow, WorkflowStep } from "../../../src/shared/api.ts";

export interface StepUses {
	stepNumber: number;
	id: string;
	name: string;
	type: WorkflowStep["type"];
	enabled: boolean;
	agentId?: string;
	agentName?: string;
	agentFound?: boolean;
	skills?: string[];
	mcpServers?: string[];
	tools?: string[];
	helpers?: string[];
	reference?: string;
	command?: string;
	summary?: string;
	onFail?: string;
}

/** Formats a step's failure fallback route in the same wording as StepCard. */
export function formatOnFail(step: WorkflowStep, steps: readonly WorkflowStep[]): string | undefined {
	if (!step.onFail) return undefined;
	const target = steps.findIndex((item) => item.id === step.onFail?.goTo);
	return `If it fails: back to step ${target + 1}, at most ${step.onFail.maxRounds} rounds`;
}

/** Summarizes the agents, skills, MCP servers, tools, helpers, and flow targets used by each workflow step. */
export function describeWorkflowUses(workflow: Workflow, agents: AgentDetail[]): StepUses[] {
	const agentMap = new Map(agents.map((agent) => [agent.id, agent]));
	return workflow.steps.map((step, index) => {
		const onFail = formatOnFail(step, workflow.steps);
		const base = {
			stepNumber: index + 1,
			id: step.id,
			name: step.name,
			type: step.type,
			enabled: step.enabled !== false,
			...(onFail ? { onFail } : {}),
		};
		if (step.type === "agent") {
			const agent = agentMap.get(step.agent);
			const excludedSkills = new Set(step.excludedSkills ?? []);
			const skills: string[] = [];
			for (const skill of agent?.skills ?? []) {
				if ((skill.always || skill.enabled) && !excludedSkills.has(skill.name) && !skills.includes(skill.name)) {
					skills.push(skill.name);
				}
			}
			for (const name of step.skills ?? []) {
				if (!excludedSkills.has(name) && !skills.includes(name)) skills.push(name);
			}
			const excludedMcp = new Set(step.excludedMcpServers ?? []);
			const mcpServers = (agent?.mcp ?? [])
				.filter((entry) => entry.enabled && !excludedMcp.has(entry.name) && !(entry.use && excludedMcp.has(entry.use)))
				.map((entry) => (entry.missing ? `${entry.name} (missing)` : entry.name));
			const tools = step.tools !== undefined
				? [...step.tools]
				: (agent ? agent.tools.filter((tool) => tool.enabled).map((tool) => tool.name) : []);
			const helpers = (agent?.subagents ?? [])
				.filter((sub) => sub.enabled)
				.map((sub) => sub.name);
			const reference = step.referenceContext
				? `Reference: ${step.referenceContext.kind} from ${step.referenceContext.source}`
				: undefined;
			return {
				...base,
				agentId: step.agent,
				...(agent ? { agentName: agent.name } : {}),
				agentFound: Boolean(agent),
				skills,
				mcpServers,
				tools,
				helpers,
				...(reference ? { reference } : {}),
			};
		}
		if (step.type === "research") {
			return {
				...base,
				summary: "Read-only search",
				tools: [...(step.tools ?? [])],
			};
		}
		if (step.type === "command") {
			const command = step.projectCommand?.trim() || (step.command ?? []).join(" ");
			return {
				...base,
				command,
			};
		}
		if (step.type === "raw") {
			return {
				...base,
				summary: "Raw model answer: one reply, no tools",
			};
		}
		if (step.type === "judge") {
			return {
				...base,
				summary: "Hidden VerilogEval judge: compiles and simulates with the test the agent never sees",
			};
		}
		return {
			...base,
			summary: (step as WorkflowStep).type,
		};
	});
}
