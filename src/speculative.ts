import type { ServerConfig } from "./model.ts";

export interface SpeculativeProbeResult {
	compatible: boolean;
	fromCache: boolean;
	statusLine?: string;
}

const probeCache = new Map<string, { compatible: boolean; statusLine?: string }>();

export function clearSpeculativeCache(): void {
	probeCache.clear();
}

export function isLmStudioServer(server: Pick<ServerConfig, "baseUrl" | "lmStudio">): boolean {
	if (server.lmStudio === true) return true;
	if (server.lmStudio === false) return false;
	const raw = server.baseUrl.trim();
	if (!raw) return false;
	if (/ollama|:11434\b/i.test(raw)) return false;
	return /:1234\b|lmstudio/i.test(raw);
}

function cacheKey(serverId: string, server: ServerConfig): string {
	return `${serverId}\0${server.baseUrl.replace(/\/+$/, "")}\0${server.model}\0${server.draftModel ?? ""}`;
}

function authHeaders(server: ServerConfig): Record<string, string> {
	return server.apiKey ? { authorization: `Bearer ${server.apiKey}` } : {};
}

export async function fetchLmStudioModels(
	server: ServerConfig,
	fetchFn: typeof fetch = fetch,
	timeoutMs = 5000,
): Promise<string[]> {
	return (await fetchLmStudioModelCatalog(server, fetchFn, timeoutMs)).models;
}

/** Distinguishes an empty, reachable LM Studio server from a failed probe. */
export async function fetchOpenAiModelCatalog(
	server: ServerConfig,
	fetchFn: typeof fetch = fetch,
	timeoutMs = 5000,
): Promise<{ reachable: boolean; models: string[] }> {
	const base = server.baseUrl.replace(/\/+$/, "");
	try {
		const res = await fetchFn(`${base}/models`, {
			method: "GET",
			headers: authHeaders(server),
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok) return { reachable: false, models: [] };
		const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
		if (!Array.isArray(data?.data)) return { reachable: false, models: [] };
		return { reachable: true, models: data.data.map((m) => (typeof m?.id === "string" ? m.id : "")).filter(Boolean) };
	} catch {
		return { reachable: false, models: [] };
	}
}

export async function fetchLmStudioModelCatalog(server: ServerConfig, fetchFn?: typeof fetch, timeoutMs?: number) {
	if (!isLmStudioServer(server)) return { reachable: false, models: [] };
	return fetchOpenAiModelCatalog(server, fetchFn, timeoutMs);
}

/**
 * The chat models LM Studio has loaded right now, for the top bar's Model list. Its OpenAI
 * /v1/models lists every downloaded model (it loads one on demand), so this asks LM Studio's own
 * /api/v0/models, which marks each model "loaded" or "not-loaded", and leaves out embedding
 * models. An LM Studio without that API (or a proxy) falls back to the /v1/models list.
 */
export async function fetchLoadedLmStudioModels(
	server: ServerConfig,
	fetchFn: typeof fetch = fetch,
	timeoutMs = 5000,
): Promise<{ reachable: boolean; models: string[]; contexts?: Record<string, number> }> {
	if (!isLmStudioServer(server)) return { reachable: false, models: [] };
	const origin = server.baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
	try {
		const res = await fetchFn(`${origin}/api/v0/models`, { method: "GET", headers: authHeaders(server), signal: AbortSignal.timeout(timeoutMs) });
		if (res.ok) {
			const data = (await res.json()) as { data?: Array<{ id?: unknown; state?: unknown; type?: unknown; loaded_context_length?: unknown }> };
			if (Array.isArray(data?.data) && data.data.some((m) => typeof m?.state === "string")) {
				const loaded = data.data.filter((m) => m?.state === "loaded" && m?.type !== "embeddings" && typeof m?.id === "string");
				const models = loaded.map((m) => m.id as string);
				// The context length each model was loaded with, for the top bar's model info.
				const contexts: Record<string, number> = {};
				for (const m of loaded) if (typeof m.loaded_context_length === "number" && m.loaded_context_length > 0) contexts[m.id as string] = m.loaded_context_length;
				return { reachable: true, models, ...(Object.keys(contexts).length ? { contexts } : {}) };
			}
		}
	} catch {
		// No native API here: use the OpenAI list below.
	}
	return fetchLmStudioModelCatalog(server, fetchFn, timeoutMs);
}

/**
 * The context length LM Studio loaded this server's model with (`loaded_context_length` in its
 * /api/v0/models), or Ollama's (see fetchOllamaContextTokens), or undefined when the model is not
 * loaded, the API is missing, or the call fails.
 * Only the loaded length is used: the model's maximum may be more than LM Studio allocated.
 */
export async function fetchLoadedContextTokens(
	server: ServerConfig,
	fetchFn: typeof fetch = fetch,
	timeoutMs = 3000,
): Promise<number | undefined> {
	if (!server.model) return undefined;
	if (/ollama|:11434\b/i.test(server.baseUrl)) return fetchOllamaContextTokens(server, fetchFn, timeoutMs);
	if (!isLmStudioServer(server)) return undefined;
	const origin = server.baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
	try {
		const res = await fetchFn(`${origin}/api/v0/models`, { method: "GET", headers: authHeaders(server), signal: AbortSignal.timeout(timeoutMs) });
		if (!res.ok) return undefined;
		const data = (await res.json()) as { data?: Array<{ id?: unknown; state?: unknown; loaded_context_length?: unknown }> };
		const entry = Array.isArray(data?.data) ? data.data.find((m) => m?.id === server.model && m?.state === "loaded") : undefined;
		const tokens = entry?.loaded_context_length;
		return typeof tokens === "number" && Number.isInteger(tokens) && tokens > 0 ? tokens : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The context Ollama serves this model with: `context_length` in /api/ps while it is loaded, else
 * the model's own `num_ctx` parameter from /api/show. Its OpenAI-compatible endpoint ignores a
 * requested `num_ctx`, so a longer prompt is cut silently. The trained maximum
 * (`model_info.*.context_length`) is not what Ollama allocates, so it is never used.
 */
async function fetchOllamaContextTokens(server: ServerConfig, fetchFn: typeof fetch, timeoutMs: number): Promise<number | undefined> {
	const origin = server.baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
	const name = (s: unknown) => (typeof s === "string" ? s.replace(/:latest$/, "") : undefined);
	const valid = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined);
	const get = async (route: string, init: RequestInit) => {
		try {
			const res = await fetchFn(`${origin}${route}`, { ...init, headers: { ...authHeaders(server), ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(timeoutMs) });
			return res.ok ? ((await res.json()) as Record<string, unknown>) : undefined;
		} catch {
			return undefined;
		}
	};
	const ps = await get("/api/ps", { method: "GET" });
	const loaded = Array.isArray(ps?.models) ? (ps.models as Array<Record<string, unknown>>).find((m) => name(m?.name) === name(server.model) || name(m?.model) === name(server.model)) : undefined;
	const tokens = valid(loaded?.context_length);
	if (tokens) return tokens;
	const show = await get("/api/show", { method: "POST", body: JSON.stringify({ model: server.model }) });
	if (!ps || typeof show !== "object" || show === null) return undefined;
	const match = typeof show.parameters === "string" ? /^num_ctx\s+(\d+)\s*$/m.exec(show.parameters) : null;
	// Neither loaded nor configured: Ollama will load it with its server default (4096 measured on 0.40.24).
	// Assume that, so the harness trims a prompt itself instead of Ollama cutting it silently.
	// OLLAMA_CONTEXT_LENGTH may make the real one larger; /api/ps reports it once the model is loaded.
	return match ? valid(Number(match[1])) : OLLAMA_DEFAULT_CONTEXT_TOKENS;
}

const OLLAMA_DEFAULT_CONTEXT_TOKENS = 4096;

/** The server with `contextTokens` read from LM Studio or Ollama when config.json does not set it. */
export async function withLoadedContext(server: ServerConfig, fetchFn?: typeof fetch): Promise<ServerConfig> {
	if (server.contextTokens !== undefined) return server;
	const contextTokens = await fetchLoadedContextTokens(server, fetchFn);
	return contextTokens === undefined ? server : { ...server, contextTokens };
}

function parseModelFamilyAndSize(id: string): { family: string; sizeB?: number } {
	const lower = id.toLowerCase();
	const sizeMatch = /(?:^|[-_:/])(?:e)?(\d+(?:\.\d+)?)b(?=$|[-_:/])/i.exec(lower);
	const sizeB = sizeMatch ? Number(sizeMatch[1]) : undefined;
	const familyMatch = /^([a-z0-9]+(?:[._-][a-z0-9]+)?)/.exec(lower);
	let family = familyMatch?.[1] ?? lower;
	// Strip trailing size token from family prefix if present (e.g. "qwen2.5-coder" stays, "gemma-4" stays).
	family = family.replace(/[-_](?:e)?\d+(?:\.\d+)?b$/i, "");
	return { family, sizeB };
}

export function pickSuggestedDraftModel(mainModel: string, availableModels: readonly string[]): string | undefined {
	const main = parseModelFamilyAndSize(mainModel);
	const candidates: { id: string; sizeB: number }[] = [];
	for (const id of availableModels) {
		if (!id || id === mainModel) continue;
		const parsed = parseModelFamilyAndSize(id);
		if (parsed.family !== main.family) continue;
		if (parsed.sizeB === undefined) continue;
		if (main.sizeB !== undefined && parsed.sizeB >= main.sizeB) continue;
		candidates.push({ id, sizeB: parsed.sizeB });
	}
	candidates.sort((a, b) => a.sizeB - b.sizeB);
	return candidates[0]?.id;
}

export async function suggestDraftForServer(options: {
	server: ServerConfig;
	fetchFn?: typeof fetch;
	timeoutMs?: number;
}): Promise<string | undefined> {
	if (options.server.draftModel?.trim()) return undefined;
	if (!isLmStudioServer(options.server)) return undefined;
	const models = await fetchLmStudioModels(options.server, options.fetchFn, options.timeoutMs);
	return pickSuggestedDraftModel(options.server.model, models);
}

export async function probeSpeculativeDecoding(options: {
	serverId: string;
	server: ServerConfig;
	fetchFn?: typeof fetch;
	timeoutMs?: number;
}): Promise<SpeculativeProbeResult> {
	const draft = options.server.draftModel?.trim();
	if (!draft) return { compatible: false, fromCache: false };

	const key = cacheKey(options.serverId, options.server);
	const cached = probeCache.get(key);
	if (cached) return { ...cached, fromCache: true };

	const incompatible = (save = true): SpeculativeProbeResult => {
		const entry = { compatible: false, statusLine: `Draft model off: not compatible with ${options.server.model}` };
		if (save) probeCache.set(key, entry);
		return { ...entry, fromCache: false };
	};

	if (!isLmStudioServer(options.server)) {
		return incompatible(true);
	}

	const fetchFn = options.fetchFn ?? fetch;
	const timeoutMs = options.timeoutMs ?? 5000;
	const base = options.server.baseUrl.replace(/\/+$/, "");

	const models = await fetchLmStudioModels(options.server, fetchFn, timeoutMs);
	if (!models.includes(draft)) {
		return incompatible(true);
	}

	try {
		const res = await fetchFn(`${base}/chat/completions`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...authHeaders(options.server),
			},
			body: JSON.stringify({
				model: options.server.model,
				draft_model: draft,
				messages: [{ role: "user", content: "hi" }],
				max_tokens: 1,
				stream: false,
			}),
			signal: AbortSignal.timeout(timeoutMs),
		});
		await res.text().catch(() => "");
		if (!res.ok) return incompatible(true);
		const ok = { compatible: true };
		probeCache.set(key, ok);
		return { ...ok, fromCache: false };
	} catch {
		return incompatible(true);
	}
}
