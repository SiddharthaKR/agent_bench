import type { ConnectorsConfig } from "../../config.ts";
import type { ToolSpec } from "../../types.ts";
import { hasKnowledge } from "../../knowledge/library.ts";
import { embedSetupOf } from "../../knowledge/embeddings.ts";
import { createKnowledgeSearchTool, KNOWLEDGE_SEARCH_SUMMARY } from "./knowledge.ts";
import { createWebFetchTool, webFetchFromEnv } from "./web-fetch.ts";
import { createWebSearchTool } from "./searxng.ts";

export const RESEARCH_TOOL_LIST: { name: string; summary: string }[] = [
	{ name: "web_search", summary: "Search the web via SearXNG. Returns up to 5 numbered hits with title, URL, and snippet." },
	{ name: "web_fetch", summary: "Fetch one web page and return readable text (capped)." },
	{ name: "knowledge_search", summary: KNOWLEDGE_SEARCH_SUMMARY },
];

export function isResearchToolEnabled(name: string, connectors?: ConnectorsConfig): boolean {
	if (!connectors) return false;
	if (name === "web_search") return Boolean(connectors.searxng?.enabled && connectors.searxng.url);
	if (name === "web_fetch") return Boolean(connectors.webFetch?.enabled);
	if (name === "knowledge_search") {
		const enabledKnowledge = (connectors.knowledge ?? []).some((s) => s.enabled && s.url);
		const lhEnabled = Boolean(connectors.learnHarness?.enabled && connectors.learnHarness.url);
		return enabledKnowledge || lhEnabled || hasKnowledge(connectors.library?.dir);
	}
	return false;
}

/** Builds only the research tools whose connectors are enabled. */
export function buildResearchTools(connectors?: ConnectorsConfig, injectedFetch?: typeof fetch, agent?: string): ToolSpec[] {
	if (!connectors) return [];
	const fetchFn = injectedFetch ?? globalThis.fetch;
	const tools: ToolSpec[] = [];
	if (isResearchToolEnabled("web_search", connectors) && connectors.searxng) {
		tools.push(createWebSearchTool(connectors.searxng, fetchFn));
	}
	if (isResearchToolEnabled("web_fetch", connectors) && connectors.webFetch) {
		tools.push(createWebFetchTool(connectors.webFetch, injectedFetch ?? webFetchFromEnv(process.env, connectors.webFetch.proxy)));
	}
	if (isResearchToolEnabled("knowledge_search", connectors)) {
		const enabledKnowledge = (connectors.knowledge ?? []).filter((s) => s.enabled && s.url);
		tools.push(createKnowledgeSearchTool(enabledKnowledge, connectors.learnHarness, fetchFn, connectors.library?.dir, embedSetupOf(connectors.library?.embed), agent));
	}
	return tools;
}
