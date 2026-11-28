import type { ConnectorsConfig } from "../../config.ts";
import type { ToolSpec } from "../../types.ts";
import { createKnowledgeSearchTool } from "./knowledge.ts";
import { createWebFetchTool } from "./web-fetch.ts";
import { createWebSearchTool } from "./searxng.ts";

export const RESEARCH_TOOL_LIST: { name: string; summary: string }[] = [
	{ name: "web_search", summary: "Search the web via SearXNG. Returns up to 5 numbered hits with title, URL, and snippet." },
	{ name: "web_fetch", summary: "Fetch one web page and return readable text (capped)." },
	{ name: "knowledge_search", summary: "Search office knowledge sources (RAG, n8n, Learning Harness). Returns up to 5 hits with sources." },
];

/** Builds only the research tools whose connectors are enabled. */
export function buildResearchTools(connectors?: ConnectorsConfig, fetchFn: typeof fetch = globalThis.fetch): ToolSpec[] {
	if (!connectors) return [];
	const tools: ToolSpec[] = [];
	if (connectors.searxng?.enabled && connectors.searxng.url) {
		tools.push(createWebSearchTool(connectors.searxng, fetchFn));
	}
	if (connectors.webFetch?.enabled) {
		tools.push(createWebFetchTool(connectors.webFetch, fetchFn));
	}
	const enabledKnowledge = (connectors.knowledge ?? []).filter((s) => s.enabled && s.url);
	const lhEnabled = Boolean(connectors.learnHarness?.enabled && connectors.learnHarness.url);
	if (enabledKnowledge.length > 0 || lhEnabled) {
		tools.push(createKnowledgeSearchTool(enabledKnowledge, connectors.learnHarness, fetchFn));
	}
	return tools;
}
