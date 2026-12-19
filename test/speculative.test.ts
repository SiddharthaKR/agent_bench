import { describe, expect, it, vi } from "vitest";
import type { ServerConfig } from "../src/model.ts";
import {
	clearSpeculativeCache,
	fetchLmStudioModelCatalog,
	fetchOpenAiModelCatalog,
	fetchLoadedContextTokens,
	fetchLoadedLmStudioModels,
	fetchLmStudioModels,
	isLmStudioServer,
	pickSuggestedDraftModel,
	probeSpeculativeDecoding,
	suggestDraftForServer,
	withLoadedContext,
} from "../src/speculative.ts";

describe("loaded LM Studio models", () => {
	const server = { baseUrl: "http://172.20.1.187:1234/v1", model: "qwen/qwen3.7-32b" };
	it("lists only the chat models LM Studio has loaded, not every downloaded one", async () => {
		const fetchFn = vi.fn(async (url: string) => String(url).endsWith("/api/v0/models")
			? new Response(JSON.stringify({ data: [
				{ id: "qwen/qwen3.7-32b", type: "llm", state: "loaded", loaded_context_length: 65536 },
				{ id: "openai/gpt-oss-120b", type: "llm", state: "not-loaded", max_context_length: 131072 },
				{ id: "gemma-4-12b", type: "vlm", state: "not-loaded" },
				{ id: "text-embedding-nomic", type: "embeddings", state: "loaded" },
			] }), { status: 200 })
			: new Response("no", { status: 500 })) as unknown as typeof fetch;
		await expect(fetchLoadedLmStudioModels(server, fetchFn)).resolves.toEqual({ reachable: true, models: ["qwen/qwen3.7-32b"], contexts: { "qwen/qwen3.7-32b": 65536 } });
		expect(fetchFn).toHaveBeenCalledWith("http://172.20.1.187:1234/api/v0/models", expect.objectContaining({ method: "GET" }));
	});

	it("says nothing is loaded when LM Studio has models downloaded but none loaded", async () => {
		const fetchFn = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "a", type: "llm", state: "not-loaded" }] }), { status: 200 })) as unknown as typeof fetch;
		await expect(fetchLoadedLmStudioModels(server, fetchFn)).resolves.toEqual({ reachable: true, models: [] });
	});

	it("falls back to /v1/models when the native API is missing", async () => {
		const fetchFn = vi.fn(async (url: string) => String(url).endsWith("/api/v0/models")
			? new Response("Not found", { status: 404 })
			: new Response(JSON.stringify({ data: [{ id: "only-one" }] }), { status: 200 })) as unknown as typeof fetch;
		await expect(fetchLoadedLmStudioModels(server, fetchFn)).resolves.toEqual({ reachable: true, models: ["only-one"] });
	});
});

describe("loaded LM Studio context length", () => {
	const server: ServerConfig = { baseUrl: "http://172.20.1.187:1234/v1", model: "openai/gpt-oss-120b" };
	const lmStudio = (models: unknown[]) => vi.fn(async () => new Response(JSON.stringify({ data: models }), { status: 200 })) as unknown as typeof fetch;

	it("uses the length LM Studio loaded the model with, not the model's maximum", async () => {
		const fetchFn = lmStudio([
			{ id: "qwen/qwen3.7-32b", state: "loaded", loaded_context_length: 8192 },
			{ id: "openai/gpt-oss-120b", state: "loaded", max_context_length: 131072, loaded_context_length: 65536 },
		]);
		await expect(fetchLoadedContextTokens(server, fetchFn)).resolves.toBe(65536);
		await expect(withLoadedContext(server, fetchFn)).resolves.toEqual({ ...server, contextTokens: 65536 });
	});

	it("keeps contextTokens from config.json without asking LM Studio", async () => {
		const fetchFn = lmStudio([{ id: "openai/gpt-oss-120b", state: "loaded", loaded_context_length: 65536 }]);
		await expect(withLoadedContext({ ...server, contextTokens: 16384 }, fetchFn)).resolves.toEqual({ ...server, contextTokens: 16384 });
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it("leaves the server unchanged when the model is not loaded, the API is missing, or it is not LM Studio", async () => {
		await expect(withLoadedContext(server, lmStudio([{ id: "openai/gpt-oss-120b", state: "not-loaded", max_context_length: 131072 }]))).resolves.toEqual(server);
		await expect(withLoadedContext(server, vi.fn(async () => new Response("no", { status: 404 })) as unknown as typeof fetch)).resolves.toEqual(server);
		await expect(withLoadedContext(server, vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch)).resolves.toEqual(server);
		const hosted = { baseUrl: "https://api.example.com/v1", model: "gemma" };
		const fetchFn = lmStudio([]);
		await expect(withLoadedContext(hosted, fetchFn)).resolves.toEqual(hosted);
		expect(fetchFn).not.toHaveBeenCalled();
	});
});

describe("served Ollama context length", () => {
	const server: ServerConfig = { baseUrl: "http://localhost:11434/v1", model: "qwen3:8b" };
	const ollama = (ps: unknown, show: unknown) => vi.fn(async (url: string) => {
		if (url.endsWith("/api/ps")) return new Response(JSON.stringify(ps), { status: 200 });
		if (url.endsWith("/api/show")) return new Response(JSON.stringify(show), { status: 200 });
		return new Response("no", { status: 404 });
	}) as unknown as typeof fetch;

	it("uses the context Ollama loaded the model with, not the model's trained maximum", async () => {
		const fetchFn = ollama(
			{ models: [{ name: "gemma4:latest", context_length: 8192 }, { name: "qwen3:8b", model: "qwen3:8b", context_length: 4096 }] },
			{ parameters: "num_ctx 32768", model_info: { "qwen3.context_length": 40960 } },
		);
		await expect(withLoadedContext(server, fetchFn)).resolves.toEqual({ ...server, contextTokens: 4096 });
	});

	it("matches a model named without its :latest tag", async () => {
		const fetchFn = ollama({ models: [{ name: "qwen3-8b-ctx16k:latest", model: "qwen3-8b-ctx16k:latest", context_length: 16384 }] }, {});
		await expect(fetchLoadedContextTokens({ ...server, model: "qwen3-8b-ctx16k" }, fetchFn)).resolves.toBe(16384);
	});

	it("uses the model's num_ctx parameter when it is not loaded", async () => {
		const fetchFn = ollama({ models: [] }, { parameters: "temperature                    0.6\nnum_ctx                        16384\nstop \"<|im_end|>\"", model_info: { "qwen3.context_length": 40960 } });
		await expect(fetchLoadedContextTokens(server, fetchFn)).resolves.toBe(16384);
	});

	it("assumes Ollama's 4096 default for a reachable but unloaded model without num_ctx, never the trained maximum", async () => {
		await expect(withLoadedContext(server, ollama({ models: [] }, { parameters: "temperature 0.6", model_info: { "qwen3.context_length": 40960 } }))).resolves.toEqual({ ...server, contextTokens: 4096 });
	});

	it("stays unknown when Ollama does not answer or does not know the model", async () => {
		await expect(withLoadedContext(server, vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch)).resolves.toEqual(server);
		const unknownModel = vi.fn(async (url: string) => url.endsWith("/api/ps") ? new Response(JSON.stringify({ models: [] }), { status: 200 }) : new Response(JSON.stringify({ error: "model 'qwen3:8b' not found" }), { status: 404 })) as unknown as typeof fetch;
		await expect(withLoadedContext(server, unknownModel)).resolves.toEqual(server);
		await expect(withLoadedContext(server, ollama({ models: [] }, "not an object"))).resolves.toEqual(server);
	});
});

describe("speculative decoding helper", () => {
	it("lists advertised models on a non-LM Studio endpoint with its configured credentials", async () => {
		const fetchFn = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "small" }, { id: "larger" }] })));
		const server = { baseUrl: "http://localhost:11434/v1/", model: "small", apiKey: "test-token" };
		await expect(fetchOpenAiModelCatalog(server, fetchFn)).resolves.toEqual({ reachable: true, models: ["small", "larger"] });
		expect(fetchFn).toHaveBeenCalledWith("http://localhost:11434/v1/models", expect.objectContaining({
			method: "GET", headers: { authorization: "Bearer test-token" },
		}));
	});
	it("discovers exactly the models LM Studio currently advertises", async () => {
		const fetchFn = vi.fn(async () => new Response(JSON.stringify({
			data: [{ id: "loaded-a" }, { id: "loaded-b" }, { id: 7 }, {}],
		}), { status: 200 })) as unknown as typeof fetch;
		await expect(fetchLmStudioModels({ baseUrl: "http://172.20.1.187:1234/v1", model: "unloaded-old" }, fetchFn)).resolves.toEqual(["loaded-a", "loaded-b"]);
		expect(fetchFn).toHaveBeenCalledWith("http://172.20.1.187:1234/v1/models", expect.objectContaining({ method: "GET" }));
		const emptyFetch = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch;
		await expect(fetchLmStudioModelCatalog({ baseUrl: "http://172.20.1.187:1234/v1", model: "unloaded-old" }, emptyFetch)).resolves.toEqual({ reachable: true, models: [] });
	});
	it("detects LM Studio servers conservatively and excludes Ollama", () => {
		expect(isLmStudioServer({ baseUrl: "http://172.20.1.187:1234/v1" })).toBe(true);
		expect(isLmStudioServer({ baseUrl: "http://localhost:1234/v1" })).toBe(true);
		expect(isLmStudioServer({ baseUrl: "http://localhost:11434/v1" })).toBe(false);
		expect(isLmStudioServer({ baseUrl: "https://api.openai.com/v1" })).toBe(false);
		expect(isLmStudioServer({ baseUrl: "http://custom-host:8080/v1", lmStudio: true })).toBe(true);
	});

	it("probes LM Studio once per server/model/draftModel pair and caches compatibility", async () => {
		clearSpeculativeCache();
		const fetchFn = vi.fn(async (url: string | URL | Request) => {
			const u = String(url);
			if (u.endsWith("/models")) {
				return new Response(JSON.stringify({ data: [{ id: "qwen2.5-coder-32b" }, { id: "qwen2.5-coder-1.5b" }] }), { status: 200 });
			}
			return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
		}) as unknown as typeof fetch;

		const server: ServerConfig = {
			baseUrl: "http://localhost:1234/v1",
			model: "qwen2.5-coder-32b",
			draftModel: "qwen2.5-coder-1.5b",
		};

		const first = await probeSpeculativeDecoding({ serverId: "mac", server, fetchFn });
		expect(first.compatible).toBe(true);
		expect(first.fromCache).toBe(false);
		expect(fetchFn).toHaveBeenCalledTimes(2);

		const second = await probeSpeculativeDecoding({ serverId: "mac", server, fetchFn });
		expect(second.compatible).toBe(true);
		expect(second.fromCache).toBe(true);
		expect(fetchFn).toHaveBeenCalledTimes(2);

		// Changing draftModel invalidates the cache.
		const third = await probeSpeculativeDecoding({
			serverId: "mac",
			server: { ...server, draftModel: "qwen2.5-coder-0.5b" },
			fetchFn,
		});
		expect(third.fromCache).toBe(false);
		expect(fetchFn).toHaveBeenCalledTimes(3);
		expect(third.compatible).toBe(false);
		expect(third.statusLine).toBe("Draft model off: not compatible with qwen2.5-coder-32b");
	});

	it("marks incompatible when the tiny probe request is refused or errors", async () => {
		clearSpeculativeCache();
		const fetchFn = vi.fn(async (url: string | URL | Request) => {
			if (String(url).endsWith("/models")) {
				return new Response(JSON.stringify({ data: [{ id: "gemma-4-26b" }, { id: "gemma-4-e2b" }] }), { status: 200 });
			}
			return new Response("draft_model not supported", { status: 400 });
		}) as unknown as typeof fetch;

		const res = await probeSpeculativeDecoding({
			serverId: "mac",
			server: { baseUrl: "http://127.0.0.1:1234/v1", model: "gemma-4-26b", draftModel: "gemma-4-e2b" },
			fetchFn,
		});
		expect(res.compatible).toBe(false);
		expect(res.statusLine).toBe("Draft model off: not compatible with gemma-4-26b");
	});

	it("never probes non-LM Studio servers or servers without draftModel", async () => {
		clearSpeculativeCache();
		const fetchFn = vi.fn() as unknown as typeof fetch;

		const noDraft = await probeSpeculativeDecoding({
			serverId: "mac",
			server: { baseUrl: "http://127.0.0.1:1234/v1", model: "qwen2.5-coder-32b" },
			fetchFn,
		});
		expect(noDraft.compatible).toBe(false);
		expect(fetchFn).not.toHaveBeenCalled();

		const ollama = await probeSpeculativeDecoding({
			serverId: "local",
			server: { baseUrl: "http://localhost:11434/v1", model: "gemma4:12b", draftModel: "gemma4:e4b" },
			fetchFn,
		});
		expect(ollama.compatible).toBe(false);
		expect(ollama.statusLine).toBe("Draft model off: not compatible with gemma4:12b");
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it("handles network errors gracefully without throwing", async () => {
		clearSpeculativeCache();
		const fetchFn = vi.fn(async () => {
			throw new Error("ECONNREFUSED");
		}) as unknown as typeof fetch;

		const res = await probeSpeculativeDecoding({
			serverId: "mac",
			server: { baseUrl: "http://127.0.0.1:1234/v1", model: "m", draftModel: "d" },
			fetchFn,
		});
		expect(res.compatible).toBe(false);
		expect(res.statusLine).toBe("Draft model off: not compatible with m");
	});

	it("suggests a smaller same-family model from LM Studio /models when draftModel is unset", async () => {
		expect(pickSuggestedDraftModel("qwen2.5-coder-32b-instruct", [
			"qwen2.5-coder-32b-instruct",
			"qwen2.5-coder-1.5b-instruct",
			"llama-3.1-8b",
		])).toBe("qwen2.5-coder-1.5b-instruct");

		expect(pickSuggestedDraftModel("gemma-4-26b", [
			"gemma-4-26b",
			"gemma-4-e2b",
		])).toBe("gemma-4-e2b");

		expect(pickSuggestedDraftModel("qwen2.5-coder-32b", [
			"qwen2.5-coder-32b",
			"llama-3.1-1b",
		])).toBeUndefined();

		const fetchFn = vi.fn(async () => new Response(JSON.stringify({
			data: [{ id: "qwen2.5-coder-32b" }, { id: "qwen2.5-coder-1.5b" }],
		}), { status: 200 })) as unknown as typeof fetch;

		const suggestion = await suggestDraftForServer({
			server: { baseUrl: "http://localhost:1234/v1", model: "qwen2.5-coder-32b" },
			fetchFn,
		});
		expect(suggestion).toBe("qwen2.5-coder-1.5b");
	});
});
