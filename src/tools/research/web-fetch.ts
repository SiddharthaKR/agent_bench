import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import type { WebFetchConfig } from "../../config.ts";
import type { ToolSpec } from "../../types.ts";
import { NOT_SEARCHED, combineSignals, describeFetchError, isTimeoutError } from "./shared.ts";

const DEFAULT_MAX_CHARS = 4000;

function isPrivateIpv4(host: string): boolean {
	const parts = host.split(".").map(Number);
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
	const [a, b] = parts as [number, number, number, number];
	if (a === 10 || a === 127 || a === 0) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	return false;
}

function isLocalOrPrivateHost(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
	if (isPrivateIpv4(host)) return true;
	if (host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true;
	if (host.startsWith("::ffff:")) return isPrivateIpv4(host.slice(7));
	return false;
}

function stripHtml(html: string): string {
	const withoutBlocks = html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
	const textOnly = withoutBlocks.replace(/<[^>]+>/g, " ");
	return textOnly
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * The fetch web_fetch uses: plain fetch, or one that goes through the proxy saved in
 * Settings (`configured`) or else HTTPS_PROXY / HTTP_PROXY (either case), skipping NO_PROXY
 * hosts. Only web_fetch uses it; web_search and model calls stay direct.
 */
export function webFetchFromEnv(env: NodeJS.ProcessEnv = process.env, configured?: string): typeof fetch {
	const httpsProxy = configured || env.HTTPS_PROXY || env.https_proxy;
	const httpProxy = configured || env.HTTP_PROXY || env.http_proxy;
	if (!httpsProxy && !httpProxy) return globalThis.fetch;
	const dispatcher = new EnvHttpProxyAgent({
		httpProxy: httpProxy ?? "",
		httpsProxy: httpsProxy ?? "",
		noProxy: env.NO_PROXY || env.no_proxy || "",
	});
	return ((input: string | URL, init?: RequestInit) =>
		undiciFetch(input, { ...(init as Parameters<typeof undiciFetch>[1]), dispatcher })) as unknown as typeof fetch;
}

/** Builds the `web_fetch` tool that fetches one HTTP(S) page as plain text. */
export function createWebFetchTool(config: WebFetchConfig, fetchFn: typeof fetch = globalThis.fetch): ToolSpec {
	const maxChars = config.maxChars ?? DEFAULT_MAX_CHARS;
	const allowLocal = config.allowLocal === true;

	return {
		name: "web_fetch",
		summary: "Fetch one web page and return readable text (capped).",
		args: [{ name: "url", type: "string", required: true, help: "http(s) URL to fetch" }],
		async run(args, ctx) {
			const rawUrl = String(args.url ?? "").trim();
			let parsed: URL;
			try {
				parsed = new URL(rawUrl);
			} catch {
				return { ok: false, text: "Invalid URL." };
			}

			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
				return { ok: false, text: `Refused URL protocol "${parsed.protocol}" (only http/https allowed).` };
			}
			if (!allowLocal && isLocalOrPrivateHost(parsed.hostname)) {
				return { ok: false, text: `Refused local or private address "${parsed.hostname}".` };
			}

			let response: Response;
			try {
				response = await fetchFn(parsed.toString(), {
					method: "GET",
					signal: combineSignals(15_000, ctx.signal),
				});
			} catch (error) {
				if (isTimeoutError(error)) return { ok: false, text: "Page did not answer in 15 s." };
				return { ok: false, text: `Fetch failed: ${describeFetchError(error)}. ${NOT_SEARCHED}` };
			}

			if (!response.ok) return { ok: false, text: `Page returned HTTP ${response.status}.` };

			const raw = await response.text();
			const contentType = response.headers.get("content-type") ?? "";
			const text = /html/i.test(contentType) || /<html|<body|<p\b|<div\b/i.test(raw)
				? stripHtml(raw)
				: raw.replace(/\s+/g, " ").trim();

			if (!text) return { ok: true, text: "(empty page)" };
			return { ok: true, text: text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars - 1))}…` : text };
		},
	};
}
