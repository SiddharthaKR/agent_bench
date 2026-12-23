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

/** agents: the agents that search this document; empty means every agent. */
export interface KnowledgeDoc { name: string; bytes: number; modified: string; preview: string; agents: string[] }
export interface KnowledgeHit { name: string; heading: string; text: string; score: number }
export interface KnowledgeSearch { hits: KnowledgeHit[]; mode: "keyword" | "hybrid"; note?: string }
export interface KnowledgeEmbedStatus { server: string; model: string; embedded: number; total: number; running: boolean; error?: string }
/** server and model are "" when embedding search is off; servers are the ids in config.json. */
/** A configured server's models; embedding models come first (detected from server info or the name). */
export interface KnowledgeServerModels { server: string; reachable: boolean; models: { id: string; embedding: boolean }[] }
export interface KnowledgeSettings { server: string; model: string; servers: string[]; status: KnowledgeEmbedStatus | null }

const knowledgeUrl = (name: string) => `/api/knowledge/${encodeURIComponent(name)}`;

/** The knowledge library shared by all agents (searched by knowledge_search). */
export const knowledgeApi = {
	list: () => callJson<KnowledgeDoc[]>("GET", "/api/knowledge"),
	read: (name: string) => callJson<{ name: string; text: string }>("GET", knowledgeUrl(name)),
	save: (name: string, text: string) => callJson<KnowledgeDoc>("PUT", knowledgeUrl(name), { text }),
	remove: (name: string) => callJson<{ deleted: string }>("DELETE", knowledgeUrl(name)),
	/** A PDF goes up as the raw file; its text is read on the server. */
	savePdf: async (name: string, file: Blob) => {
		const response = await fetch(knowledgeUrl(name), { method: "PUT", headers: { "content-type": "application/pdf" }, body: file });
		const data = (await response.json().catch(() => ({}))) as KnowledgeDoc & { error?: string };
		if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
		return data;
	},
	/** agent: search as that agent would, without the documents tagged for other agents. */
	search: (query: string, agent?: string) => callJson<KnowledgeSearch>("GET", `/api/knowledge/search?q=${encodeURIComponent(query)}${agent ? `&agent=${encodeURIComponent(agent)}` : ""}`),
	setAgents: (name: string, agents: string[]) => callJson<{ name: string; agents: string[] }>("PUT", "/api/knowledge/agents", { name, agents }),
	settings: () => callJson<KnowledgeSettings>("GET", "/api/knowledge/settings"),
	saveSettings: (server: string, model: string) => callJson<KnowledgeSettings>("PUT", "/api/knowledge/settings", { server, model }),
	embedAgain: () => callJson<KnowledgeSettings>("POST", "/api/knowledge/embed"),
	/** The models of every configured server, embedding models marked. */
	models: () => callJson<{ servers: KnowledgeServerModels[] }>("GET", "/api/knowledge/models"),
};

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
