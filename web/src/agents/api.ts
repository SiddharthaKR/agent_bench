import type { McpLibraryInfo } from "../../../src/shared/agents.ts";
import type { McpServerWithTools } from "./logic.ts";

export interface SkillPreviewCandidate {
	index: number;
	name: string;
	suggestedName: string;
	nameValid: boolean;
	description: string;
	bodyChars: number;
	supportingCount: number;
	supportingBytes: number;
	hasConflict: boolean;
	error?: string;
}

export interface AgentSkillContent {
	name: string;
	description: string;
	always: boolean;
	text: string;
}

async function callJson<T>(method: string, url: string, body?: unknown): Promise<T> {
	const response = await fetch(url, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export const agentExtraApi = {
	previewSkills: (agentId: string, sourceType: "path" | "git", source: string) =>
		callJson<{ previewId: string; candidates: SkillPreviewCandidate[] }>(
			"POST",
			`/api/agents/${encodeURIComponent(agentId)}/skills/preview`,
			{ sourceType, source },
		),
	importSkills: (agentId: string, previewId: string, selections: { index: number; name: string; conflict?: "replace" }[]) =>
		callJson<{ imported: string[] }>(
			"POST",
			`/api/agents/${encodeURIComponent(agentId)}/skills/import`,
			{ previewId, selections },
		),
	readSkill: (agentId: string, skillName: string) =>
		callJson<AgentSkillContent>("GET", `/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(skillName)}`),
	saveSkill: (agentId: string, skillName: string, update: { description: string; always: boolean; text: string }) =>
		callJson<AgentSkillContent>("PUT", `/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(skillName)}`, update),
	parseMcpJson: (agentId: string, text: string) =>
		callJson<{ servers: McpServerWithTools[]; rejected: { name: string; reason: string }[] }>(
			"POST",
			`/api/agents/${encodeURIComponent(agentId)}/mcp/parse`,
			{ text },
		),
	testMcpServer: (agentId: string, server: McpServerWithTools) =>
		callJson<{ tools: { name: string; description: string }[] }>(
			"POST",
			`/api/agents/${encodeURIComponent(agentId)}/mcp/test`,
			{
				name: server.name,
				command: server.command,
				args: server.args,
				...(server.url ? { url: server.url } : {}),
				...(server.env ? { env: server.env } : {}),
			},
		),
	listMcpLibrary: () => callJson<McpLibraryInfo[]>("GET", "/api/mcp-servers"),
	addMcpLibraryServer: (server: { name: string; command?: string; args?: string[]; url?: string }) =>
		callJson<McpLibraryInfo>("POST", "/api/mcp-servers", server),
};
