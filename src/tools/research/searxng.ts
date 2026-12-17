import type { SearxngConfig } from "../../config.ts";
import type { ToolSpec } from "../../types.ts";
import { MAX_RESEARCH_HITS, NOT_SEARCHED, clipHit, combineSignals, describeFetchError, isHttpUrl, isTimeoutError } from "./shared.ts";

interface SearxngResponse {
	results?: Array<{ title?: string; url?: string; content?: string }>;
}

/** Builds the `web_search` tool backed by SearXNG. */
export function createWebSearchTool(config: SearxngConfig, fetchFn: typeof fetch = globalThis.fetch): ToolSpec {
	const base = new URL(config.url!);
	if (base.protocol !== "http:" && base.protocol !== "https:") {
		throw new Error("SearXNG url must use http or https.");
	}

	return {
		name: "web_search",
		summary: "Search the web via SearXNG. Returns up to 5 numbered hits with title, URL, and snippet.",
		args: [{ name: "query", type: "string", required: true, help: "search query" }],
		async run(args, ctx) {
			const query = String(args.query ?? "").trim();
			if (!query) return { ok: false, text: "web_search needs a query." };

			const url = new URL("search", base.toString().endsWith("/") ? base : `${base}/`);
			url.searchParams.set("q", query);
			url.searchParams.set("format", "json");

			let response: Response;
			try {
				response = await fetchFn(url.toString(), {
					method: "GET",
					signal: combineSignals(10_000, ctx.signal),
				});
			} catch (error) {
				if (isTimeoutError(error)) return { ok: false, text: "SearXNG did not answer in 10 s." };
				return { ok: false, text: `SearXNG request failed: ${describeFetchError(error)}. ${NOT_SEARCHED}` };
			}

			if (!response.ok) return { ok: false, text: `SearXNG returned HTTP ${response.status}.` };

			let body: SearxngResponse;
			try {
				body = (await response.json()) as SearxngResponse;
			} catch {
				return { ok: false, text: "SearXNG returned invalid JSON." };
			}

			const hits = (body.results ?? [])
				.filter((hit) => typeof hit.url === "string" && isHttpUrl(hit.url))
				.slice(0, MAX_RESEARCH_HITS);

			if (hits.length === 0) return { ok: true, text: "No web results found." };

			const lines = hits.map((hit, i) => {
				const title = (hit.title ?? hit.url!).trim();
				const snippet = clipHit(hit.content ?? "");
				return snippet
					? `${i + 1}. ${title} — ${hit.url}\n   ${snippet}`
					: `${i + 1}. ${title} — ${hit.url}`;
			});
			return { ok: true, text: lines.join("\n") };
		},
	};
}
