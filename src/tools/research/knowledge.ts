import type { KnowledgeSourceConfig, LearnHarnessConfig } from "../../config.ts";
import { resolveConnectorHeaders } from "../../config.ts";
import type { ToolSpec } from "../../types.ts";
import { hasKnowledge, searchKnowledgeDetailed } from "../../knowledge/library.ts";
import type { EmbedSetup } from "../../knowledge/embeddings.ts";
import { MAX_RESEARCH_HITS, clipHit, combineSignals, isTimeoutError } from "./shared.ts";

/** Model-facing; English only, like the other tool summaries. */
export const KNOWLEDGE_SEARCH_SUMMARY = "Search the knowledge library (documents the user added) and any office knowledge sources. Ask a plain question or give key words; returns up to 5 passages with their sources.";

interface KnowledgeHit {
	text: string;
	source: string;
}

interface LearnHarnessMapNode {
	id: string;
	kind: "document" | "section";
	scope: string;
	documentId: string;
	fileName: string;
	label: string;
	path: string[];
}

interface LearnHarnessSection {
	fileName?: string;
	path?: string[];
	text?: string;
}

function getByPath(obj: unknown, dotPath?: string): unknown {
	if (!dotPath) return undefined;
	let cur: unknown = obj;
	for (const part of dotPath.split(".")) {
		if (!cur || typeof cur !== "object") return undefined;
		cur = (cur as Record<string, unknown>)[part];
	}
	return cur;
}

async function queryHttpKnowledge(
	source: KnowledgeSourceConfig,
	query: string,
	fetchFn: typeof fetch,
	signal?: AbortSignal,
): Promise<KnowledgeHit[]> {
	const headers = resolveConnectorHeaders(source.headers);
	const method = source.method ?? "POST";
	const queryField = source.queryField ?? "query";
	const topKField = source.topKField ?? "top_k";
	const url = new URL(source.url);

	let init: RequestInit;
	if (method === "GET") {
		url.searchParams.set(queryField, query);
		url.searchParams.set(topKField, String(MAX_RESEARCH_HITS));
		init = { method: "GET", headers, signal: combineSignals(15_000, signal) };
	} else {
		init = {
			method: "POST",
			headers: { "Content-Type": "application/json", ...headers },
			body: JSON.stringify({ [queryField]: query, [topKField]: MAX_RESEARCH_HITS }),
			signal: combineSignals(15_000, signal),
		};
	}

	const response = await fetchFn(url.toString(), init);
	if (!response.ok) throw new Error(`${source.name} returned HTTP ${response.status}.`);
	const body = (await response.json()) as unknown;

	const hits: KnowledgeHit[] = [];
	if (source.answerPath) {
		const answer = getByPath(body, source.answerPath);
		if (typeof answer === "string" && answer.trim()) {
			hits.push({ text: clipHit(answer), source: source.name });
		}
	}

	const rawResults = getByPath(body, source.resultsPath ?? "results");
	if (Array.isArray(rawResults)) {
		const textField = source.textField ?? "text";
		const sourceField = source.sourceField ?? "source";
		for (const item of rawResults) {
			if (!item || typeof item !== "object") continue;
			const record = item as Record<string, unknown>;
			const textVal = record[textField];
			if (typeof textVal !== "string" || !textVal.trim()) continue;
			const srcVal = record[sourceField];
			const srcLabel = typeof srcVal === "string" && srcVal.trim() ? `${source.name}: ${srcVal.trim()}` : source.name;
			hits.push({ text: clipHit(textVal), source: srcLabel });
		}
	}
	return hits.slice(0, MAX_RESEARCH_HITS);
}

function scoreNode(node: LearnHarnessMapNode, tokens: string[]): number {
	const haystack = `${node.fileName} ${node.label} ${node.path.join(" ")}`.toLowerCase();
	let score = 0;
	for (const token of tokens) {
		if (haystack.includes(token)) score += node.kind === "section" ? 2 : 1;
	}
	return score;
}

async function queryLearnHarness(
	config: LearnHarnessConfig,
	query: string,
	fetchFn: typeof fetch,
	signal?: AbortSignal,
): Promise<KnowledgeHit[]> {
	const base = new URL(config.url!);
	const headers = resolveConnectorHeaders(config.headers);
	const mapUrl = new URL("/api/knowledge/map", base);
	const mapRes = await fetchFn(mapUrl.toString(), { method: "GET", headers, signal: combineSignals(10_000, signal) });
	if (!mapRes.ok) throw new Error(`learn-harness map returned HTTP ${mapRes.status}.`);
	const map = (await mapRes.json()) as { nodes?: LearnHarnessMapNode[] };
	const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (tokens.length === 0) return [];

	const ranked = (map.nodes ?? [])
		.map((node) => ({ node, score: scoreNode(node, tokens) }))
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, MAX_RESEARCH_HITS);

	const hits: KnowledgeHit[] = [];
	for (const { node } of ranked) {
		const secUrl = new URL("/api/knowledge/section", base);
		secUrl.searchParams.set("scope", node.scope);
		secUrl.searchParams.set("doc", node.documentId);
		secUrl.searchParams.set("path", JSON.stringify(node.path));
		const secRes = await fetchFn(secUrl.toString(), { method: "GET", headers, signal: combineSignals(10_000, signal) });
		if (!secRes.ok) continue;
		const sec = (await secRes.json()) as LearnHarnessSection;
		if (typeof sec.text !== "string" || !sec.text.trim()) continue;
		const pathLabel = node.path.length > 0 ? ` § ${node.path.join(" / ")}` : "";
		hits.push({ text: clipHit(sec.text), source: `learn-harness: ${node.fileName}${pathLabel}` });
	}
	return hits;
}

/** Builds the `knowledge_search` tool from the knowledge library, enabled HTTP knowledge sources and LearnHarness. */
export function createKnowledgeSearchTool(
	sources: readonly KnowledgeSourceConfig[],
	learnHarness: LearnHarnessConfig | undefined,
	fetchFn: typeof fetch = globalThis.fetch,
	libraryDir?: string,
	libraryEmbed?: EmbedSetup,
	/** The agent this tool belongs to: library documents tagged for other agents are not searched. */
	agent?: string,
): ToolSpec {
	const lhEnabled = Boolean(learnHarness?.enabled && learnHarness.url);
	const enabledNames = [...(libraryDir ? ["library"] : []), ...sources.map((s) => s.name), ...(lhEnabled ? ["learn-harness"] : [])];

	return {
		name: "knowledge_search",
		summary: KNOWLEDGE_SEARCH_SUMMARY,
		args: [
			{ name: "query", type: "string", required: true, help: "search query" },
			{ name: "source", type: "string", required: false, help: `optional source name (${enabledNames.join(", ")})` },
		],
		async run(args, ctx) {
			const query = String(args.query ?? "").trim();
			if (!query) return { ok: false, text: "knowledge_search needs a query." };
			const wanted = typeof args.source === "string" && args.source.trim() ? args.source.trim() : undefined;
			if (wanted && !enabledNames.includes(wanted)) {
				return { ok: false, text: `Unknown knowledge source "${wanted}". Enabled: ${enabledNames.join(", ")}.` };
			}

			const allHits: KnowledgeHit[] = [];
			const errors: string[] = [];

			// The library is read on every call, so documents added or edited in the Agents screen count at once.
			if (libraryDir && (!wanted || wanted === "library") && hasKnowledge(libraryDir)) {
				// With an embedding model, keyword and vector rankings are fused; if its server is down, keywords still answer.
				const found = await searchKnowledgeDetailed(libraryDir, query, MAX_RESEARCH_HITS, { agent, ...(libraryEmbed ? { embed: libraryEmbed, fetchFn } : {}) });
				for (const hit of found.hits) {
					allHits.push({ text: hit.text, source: `library: ${hit.name}${hit.heading ? ` § ${hit.heading}` : ""}` });
				}
			}

			for (const src of sources) {
				if (wanted && src.name !== wanted) continue;
				try {
					allHits.push(...(await queryHttpKnowledge(src, query, fetchFn, ctx.signal)));
				} catch (error) {
					errors.push(isTimeoutError(error) ? `${src.name} did not answer in 15 s.` : (error as Error).message);
				}
			}

			if (lhEnabled && (!wanted || wanted === "learn-harness")) {
				try {
					allHits.push(...(await queryLearnHarness(learnHarness!, query, fetchFn, ctx.signal)));
				} catch (error) {
					errors.push(isTimeoutError(error) ? "learn-harness did not answer in 10 s." : (error as Error).message);
				}
			}

			const capped = allHits.slice(0, MAX_RESEARCH_HITS);
			if (capped.length === 0) {
				if (errors.length > 0) return { ok: false, text: errors.join(" ") };
				return { ok: true, text: "No knowledge hits found." };
			}

			const lines = capped.map((hit, i) => `${i + 1}. [${hit.source}]${hit.source.startsWith("library: ") ? "\n" : " "}${hit.text}`);
			return { ok: true, text: lines.join("\n") };
		},
	};
}
