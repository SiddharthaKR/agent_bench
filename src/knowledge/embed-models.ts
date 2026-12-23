/**
 * Finds embedding models among the models the configured servers already serve, so the knowledge library can choose
 * one by default. Ollama reports capabilities (`/api/tags`: "embedding"), LM Studio a type (`/api/v0/models`:
 * "embeddings"); other OpenAI-compatible servers list ids only, so the name decides (nomic-embed-text, bge-m3, ...).
 */
import type { ServerConfig } from "../model.ts";

export interface ModelInfo { id: string; embedding: boolean }
export interface ServerModels { server: string; reachable: boolean; models: ModelInfo[] }

type FetchFn = typeof fetch;
const TIMEOUT_MS = 3_000;
const EMBED_NAME = /(embed|nomic|\bbge\b|bge-|\be5\b|e5-|gte-|minilm|mxbai|snowflake-arctic|jina-emb|multilingual-e5|text-embedding|ruri|sentence-transformers|all-mpnet)/i;

/** True for an embedding model: reported capability or type first, the name only when the server says nothing. */
export function isEmbeddingModel(id: string, meta: { capabilities?: unknown; type?: unknown } = {}): boolean {
	if (Array.isArray(meta.capabilities)) return meta.capabilities.includes("embedding");
	if (typeof meta.type === "string" && meta.type) return /^embeddings?$/i.test(meta.type);
	return EMBED_NAME.test(id);
}

async function getJson(fetchFn: FetchFn, url: string, apiKey?: string): Promise<unknown> {
	const response = await fetchFn(url, { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(TIMEOUT_MS) });
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	return response.json();
}

/** The models one server lists, each marked embedding or not; unreachable servers give an empty list. */
export async function serverModels(server: string, config: ServerConfig, fetchFn: FetchFn = fetch): Promise<ServerModels> {
	const base = config.baseUrl.replace(/\/+$/, "");
	const origin = base.replace(/\/v1$/, "");
	const meta = new Map<string, { capabilities?: unknown; type?: unknown }>();
	let ids: string[] = [];
	let reachable = false;
	const [openai, ollama, lmstudio] = await Promise.allSettled([
		getJson(fetchFn, `${base}/models`, config.apiKey),
		getJson(fetchFn, `${origin}/api/tags`, config.apiKey),
		getJson(fetchFn, `${origin}/api/v0/models`, config.apiKey),
	]);
	if (openai.status === "fulfilled") {
		reachable = true;
		ids = ((openai.value as { data?: { id?: unknown }[] }).data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
	}
	if (ollama.status === "fulfilled") {
		reachable = true;
		for (const m of (ollama.value as { models?: { name?: unknown; model?: unknown; capabilities?: unknown }[] }).models ?? []) {
			const id = typeof m.name === "string" ? m.name : typeof m.model === "string" ? m.model : "";
			if (id) { meta.set(id, { capabilities: m.capabilities }); if (!ids.includes(id)) ids.push(id); }
		}
	}
	if (lmstudio.status === "fulfilled") {
		reachable = true;
		for (const m of (lmstudio.value as { data?: { id?: unknown; type?: unknown }[] }).data ?? []) {
			if (typeof m.id === "string") { meta.set(m.id, { ...meta.get(m.id), type: m.type }); if (!ids.includes(m.id)) ids.push(m.id); }
		}
	}
	const models = ids.map((id) => ({ id, embedding: isEmbeddingModel(id, meta.get(id) ?? meta.get(`${id}:latest`)) }));
	// Embedding models first, so the picker shows them at the top.
	models.sort((a, b) => Number(b.embedding) - Number(a.embedding));
	return { server, reachable, models };
}

/** Every configured server's models, one request set per address (servers sharing an address are asked once). */
export async function allServerModels(servers: Record<string, ServerConfig>, fetchFn: FetchFn = fetch): Promise<ServerModels[]> {
	const seen = new Map<string, Promise<ServerModels>>();
	return Promise.all(Object.entries(servers).map(async ([id, config]) => {
		const key = config.baseUrl.replace(/\/+$/, "");
		if (!seen.has(key)) seen.set(key, serverModels(id, config, fetchFn));
		const found = await seen.get(key)!;
		return { ...found, server: id };
	}));
}

/** The first embedding model on any configured server, in config order; undefined when none is found. */
export function defaultEmbedding(lists: ServerModels[]): { server: string; model: string } | undefined {
	for (const list of lists) {
		const model = list.models.find((m) => m.embedding);
		if (model) return { server: list.server, model: model.id };
	}
	return undefined;
}
