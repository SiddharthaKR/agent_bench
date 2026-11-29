import type { AgentDetail, AgentUpdate, McpServerInfo } from "../../../src/shared/agents.ts";

export type McpServerWithTools = McpServerInfo & {
	tools?: string[];
	envKeys?: string[];
	env?: Record<string, string>;
};

export function toggleMcpTool(currentTools: string[] | undefined, allToolNames: string[], toolName: string): string[] {
	const base = currentTools ?? allToolNames;
	return base.includes(toolName) ? base.filter((t) => t !== toolName) : [...base, toolName];
}

export function allMcpToolsEnabled(tools: string[] | undefined, allToolNames: string[]): boolean {
	if (tools === undefined) return true;
	return allToolNames.length > 0 && allToolNames.every((name) => tools.includes(name));
}

export function agentUpdate(agent: AgentDetail): AgentUpdate {
	return {
		...(agent.ipPins !== undefined ? { ipPins: agent.ipPins } : {}),
		...(agent.compileAfterEdit !== undefined ? { compileAfterEdit: agent.compileAfterEdit } : {}),
		...(agent.escalate !== undefined ? { escalate: agent.escalate } : {}),
		name: agent.name, prompt: agent.prompt,
		tools: agent.tools.filter((tool) => tool.enabled).map((tool) => tool.name),
		skills: agent.skills.filter((skill) => skill.enabled).map((skill) => skill.name),
		subagents: agent.subagents.filter((item) => item.enabled).map((item) => item.id),
		mcp: agent.mcp,
		maxTurns: agent.maxTurns, maxSeconds: agent.maxSeconds, smallFileLines: agent.smallFileLines, trimContext: agent.trimContext,
	};
}
export function toggleName(names: readonly string[], name: string): string[] {
	return names.includes(name) ? names.filter((item) => item !== name) : [...names, name];
}

export function filterAgentItems<T extends { name: string; enabled: boolean }>(
	items: readonly T[],
	query: string,
	description: (item: T) => string,
): { enabled: T[]; available: T[] } {
	const search = query.trim().toLowerCase();
	const enabled: T[] = [];
	const available: T[] = [];
	for (const item of items) {
		if (!`${item.name} ${description(item)}`.toLowerCase().includes(search)) continue;
		(item.enabled ? enabled : available).push(item);
	}
	return { enabled, available };
}

export function parseMcpArguments(text: string): string[] {
	const args: string[] = [];
	let value = "";
	let quoted = false;
	let started = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i]!;
		if (quoted && char === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) {
			value += text[++i];
		} else if (char === '"') {
			quoted = !quoted;
			started = true;
		} else if (/\s/.test(char) && !quoted) {
			if (started) args.push(value);
			value = "";
			started = false;
		} else {
			value += char;
			started = true;
		}
	}
	if (quoted) throw new Error("Close the double quote in Arguments.");
	if (started) args.push(value);
	return args;
}

export function formatMcpArguments(args: readonly string[]): string {
	return args.map((arg) => !arg || /[\s"]/.test(arg) ? JSON.stringify(arg) : arg).join(" ");
}
