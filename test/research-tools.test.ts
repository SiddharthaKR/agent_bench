import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectorsConfig } from "../src/config.ts";
import { buildResearchTools } from "../src/tools/research/index.ts";
import { createWebFetchTool, webFetchFromEnv } from "../src/tools/research/web-fetch.ts";
import type { ToolContext } from "../src/types.ts";

const servers: http.Server[] = [];

async function startFakeServer(
	handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>,
): Promise<string> {
	const server = http.createServer((req, res) => {
		void Promise.resolve(handler(req, res)).catch((err) => {
			res.statusCode = 500;
			res.end(String(err));
		});
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

function readBody(req: http.IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}

const dummyCtx: ToolContext = {
	workspace: process.cwd(),
	exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
	commands: { compile: [], simulate: [] },
};

afterEach(async () => {
	while (servers.length > 0) {
		const s = servers.pop()!;
		await new Promise<void>((resolve) => s.close(() => resolve()));
	}
});

describe("buildResearchTools", () => {
	it("returns no tools when connectors are missing or all disabled", () => {
		expect(buildResearchTools(undefined)).toEqual([]);
		expect(
			buildResearchTools({
				searxng: { enabled: false, url: "http://127.0.0.1:8080" },
				webFetch: { enabled: false },
				knowledge: [{ name: "rag", enabled: false, kind: "search", url: "http://127.0.0.1:9000" }],
				learnHarness: { enabled: false, url: "http://127.0.0.1:3000" },
			}),
		).toEqual([]);
	});

	it("returns only enabled tools", () => {
		const tools = buildResearchTools({
			searxng: { enabled: true, url: "http://127.0.0.1:8080" },
			webFetch: { enabled: false },
			knowledge: [{ name: "n8n", enabled: true, kind: "search", url: "http://127.0.0.1:5678/hook" }],
			learnHarness: { enabled: true, url: "http://127.0.0.1:3000" },
		});
		expect(tools.map((t) => t.name)).toEqual(["web_search", "knowledge_search"]);
		const ks = tools.find((t) => t.name === "knowledge_search")!;
		const sourceArg = ks.args.find((a) => a.name === "source")!;
		expect(sourceArg.help).toContain("n8n");
		expect(sourceArg.help).toContain("learn-harness");
	});
});

describe("web_search (SearXNG)", () => {
	it("queries SearXNG, caps at 5 hits and ~500 chars each, and ignores non-http results", async () => {
		let seenPath = "";
		const baseUrl = await startFakeServer((req, res) => {
			seenPath = req.url ?? "";
			res.setHeader("Content-Type", "application/json");
			const results = [
				{ title: "Bad", url: "file:///etc/passwd", content: "ignored" },
				...Array.from({ length: 7 }, (_, i) => ({
					title: `Hit ${i + 1}`,
					url: `https://example.com/${i + 1}`,
					content: "x".repeat(650),
				})),
			];
			res.end(JSON.stringify({ results }));
		});
		const [tool] = buildResearchTools({ searxng: { enabled: true, url: baseUrl } });
		expect(tool?.name).toBe("web_search");
		const out = await tool!.run({ query: "verilog reset" }, dummyCtx);
		expect(out.ok).toBe(true);
		expect(seenPath).toBe("/search?q=verilog+reset&format=json");
		expect(out.text).toContain("1. Hit 1 — https://example.com/1");
		expect(out.text).toContain("5. Hit 5 — https://example.com/5");
		expect(out.text).not.toContain("Hit 6");
		expect(out.text).not.toContain("file:///etc/passwd");
		// Each snippet capped at <= 500 chars (plus ellipsis/header)
		expect(out.text).not.toContain("x".repeat(520));
	});

	it("returns a plain error on non-200 and on timeout", async () => {
		const badUrl = await startFakeServer((_req, res) => {
			res.statusCode = 502;
			res.end("Bad Gateway");
		});
		const [badTool] = buildResearchTools({ searxng: { enabled: true, url: badUrl } });
		const badOut = await badTool!.run({ query: "test" }, dummyCtx);
		expect(badOut).toEqual({ ok: false, text: "SearXNG returned HTTP 502." });

		const timeoutFetch: typeof fetch = async () => {
			const err = new Error("The operation was aborted due to timeout");
			err.name = "TimeoutError";
			throw err;
		};
		const [timeoutTool] = buildResearchTools({ searxng: { enabled: true, url: "http://127.0.0.1:8080" } }, timeoutFetch);
		const timeoutOut = await timeoutTool!.run({ query: "test" }, dummyCtx);
		expect(timeoutOut).toEqual({ ok: false, text: "SearXNG did not answer in 10 s." });
	});

	it("names the network error behind \"fetch failed\" and tells the model the search did not run", async () => {
		const url = await startFakeServer((_req, res) => { res.end(); });
		const closed = servers.pop()!;
		await new Promise<void>((resolve) => closed.close(() => resolve()));
		const [search, page] = buildResearchTools({ searxng: { enabled: true, url }, webFetch: { enabled: true, allowLocal: true } });
		const searchOut = await search!.run({ query: "test" }, dummyCtx);
		expect(searchOut.ok).toBe(false);
		expect(searchOut.text).toContain("ECONNREFUSED");
		expect(searchOut.text).toContain(new URL(url).host);
		expect(searchOut.text).toContain("do not present remembered facts as search results");
		const pageOut = await page!.run({ url }, dummyCtx);
		expect(pageOut.text).toContain("ECONNREFUSED");
		expect(pageOut.text).toContain("do not present remembered facts");
	});
});

/** A page served locally, plus a CONNECT proxy that sends every tunnel to it. */
async function startPageBehindProxy(): Promise<{ proxy: string; tunnels: string[]; paths: string[]; close: () => void }> {
	const paths: string[] = [];
	const page = await startFakeServer((req, res) => {
		paths.push(req.url ?? "");
		res.setHeader("Content-Type", "text/html");
		res.end("<p>via proxy</p>");
	});
	const tunnels: string[] = [];
	const sockets: net.Socket[] = [];
	const proxyServer = http.createServer((_req, res) => { res.statusCode = 405; res.end(); });
	proxyServer.on("connect", (req: http.IncomingMessage, client: net.Socket) => {
		tunnels.push(req.url ?? "");
		sockets.push(client);
		const upstream = net.connect(Number(new URL(page).port), "127.0.0.1", () => {
			client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			upstream.pipe(client);
			client.pipe(upstream);
		});
		upstream.on("error", () => client.destroy());
	});
	servers.push(proxyServer);
	await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
	const proxy = `http://127.0.0.1:${(proxyServer.address() as AddressInfo).port}`;
	return { proxy, tunnels, paths, close: () => { for (const socket of sockets) socket.destroy(); } };
}

describe("web_fetch through HTTP(S)_PROXY", () => {
	it("sends web_fetch requests through the proxy named in the environment", async () => {
		// Only the proxy knows how to reach "docs.example.com".
		const { proxy, tunnels, paths, close } = await startPageBehindProxy();
		const tool = createWebFetchTool({ enabled: true }, webFetchFromEnv({ HTTP_PROXY: proxy }));
		const out = await tool.run({ url: "http://docs.example.com/page" }, dummyCtx);
		close();
		expect(out).toEqual({ ok: true, text: "via proxy" });
		expect(tunnels).toEqual(["docs.example.com:80"]);
		expect(paths).toEqual(["/page"]);
	});

	it("uses the proxy saved in connectors.webFetch.proxy ahead of the environment", async () => {
		const { proxy, tunnels, close } = await startPageBehindProxy();
		const [tool] = buildResearchTools({ webFetch: { enabled: true, proxy } });
		const fromSettings = await tool!.run({ url: "http://docs.example.com/a" }, dummyCtx);
		const overEnv = createWebFetchTool({ enabled: true }, webFetchFromEnv({ HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1" }, proxy));
		const fromOverride = await overEnv.run({ url: "http://docs.example.com/b" }, dummyCtx);
		close();
		expect([fromSettings, fromOverride]).toEqual([{ ok: true, text: "via proxy" }, { ok: true, text: "via proxy" }]);
		expect(tunnels).toEqual(["docs.example.com:80", "docs.example.com:80"]);
	});

	it("reads lowercase names and skips the proxy for NO_PROXY hosts", async () => {
		const seen: string[] = [];
		const proxy = await startFakeServer((req, res) => { seen.push(req.url ?? ""); res.end("proxy"); });
		const target = await startFakeServer((_req, res) => { res.end("direct"); });
		const tool = createWebFetchTool({ enabled: true, allowLocal: true }, webFetchFromEnv({ http_proxy: proxy, no_proxy: "127.0.0.1" }));
		expect(await tool.run({ url: `${target}/x` }, dummyCtx)).toEqual({ ok: true, text: "direct" });
		expect(seen).toEqual([]);
	});

	it("uses plain fetch when no proxy is set", () => {
		expect(webFetchFromEnv({})).toBe(globalThis.fetch);
	});
});

describe("web_fetch", () => {
	it("strips HTML, collapses whitespace, and caps output", async () => {
		const baseUrl = await startFakeServer((_req, res) => {
			res.setHeader("Content-Type", "text/html");
			res.end(
				`<html><head><style>body{color:red}</style><script>alert(1)</script></head>` +
					`<body><h1>Hello   World</h1><p>First &amp; second   ${"word ".repeat(30)}</p></body></html>`,
			);
		});
		const [tool] = buildResearchTools({ webFetch: { enabled: true, maxChars: 80, allowLocal: true } });
		const out = await tool!.run({ url: `${baseUrl}/page` }, dummyCtx);
		expect(out.ok).toBe(true);
		expect(out.text).not.toContain("<script>");
		expect(out.text).not.toContain("alert(1)");
		expect(out.text).not.toContain("color:red");
		expect(out.text).toContain("Hello World First & second");
		expect(out.text.length).toBeLessThanOrEqual(80);
	});

	it("refuses non-http(s) and private/loopback addresses by default", async () => {
		const [tool] = buildResearchTools({ webFetch: { enabled: true } });
		for (const url of [
			"file:///etc/passwd",
			"javascript:alert(1)",
			"http://127.0.0.1:8080/secret",
			"http://localhost:3000/secret",
			"http://10.0.0.5/internal",
			"http://192.168.1.1/router",
			"http://172.16.0.10/admin",
			"http://[::1]:8080/v6",
		]) {
			const out = await tool!.run({ url }, dummyCtx);
			expect(out.ok).toBe(false);
		}
	});
});

describe("knowledge_search", () => {
	it("queries HTTP knowledge source with custom paths and $ENV: headers", async () => {
		process.env.TEST_RAG_TOKEN = "tok-xyz";
		let seenAuth = "";
		let seenBody = "";
		const ragUrl = await startFakeServer(async (req, res) => {
			seenAuth = String(req.headers.authorization ?? "");
			seenBody = await readBody(req);
			res.setHeader("Content-Type", "application/json");
			res.end(
				JSON.stringify({
					data: {
						hits: [
							{ body: "AXI4-Lite requires VALID/READY handshake.", doc: "amba-spec.pdf" },
							{ body: "y".repeat(600), doc: "long-doc.pdf" },
						],
					},
				}),
			);
		});
		const connectors: ConnectorsConfig = {
			knowledge: [
				{
					name: "enterprise",
					enabled: true,
					kind: "search",
					url: `${ragUrl}/search`,
					headers: { Authorization: "$ENV:TEST_RAG_TOKEN" },
					queryField: "q",
					topKField: "k",
					resultsPath: "data.hits",
					textField: "body",
					sourceField: "doc",
				},
			],
		};
		const [tool] = buildResearchTools(connectors);
		const out = await tool!.run({ query: "AXI4-Lite", source: "enterprise" }, dummyCtx);
		delete process.env.TEST_RAG_TOKEN;
		expect(out.ok).toBe(true);
		expect(seenAuth).toBe("tok-xyz");
		expect(JSON.parse(seenBody)).toEqual({ q: "AXI4-Lite", k: 5 });
		expect(out.text).toContain("AXI4-Lite requires VALID/READY handshake.");
		expect(out.text).toContain("amba-spec.pdf");
		expect(out.text).not.toContain("y".repeat(520));
	});

	it("supports n8n answerPath", async () => {
		const n8nUrl = await startFakeServer((_req, res) => {
			res.setHeader("Content-Type", "application/json");
			res.end(JSON.stringify({ output: { answer: "Use synchronous active-low reset on Artix-7." } }));
		});
		const [tool] = buildResearchTools({
			knowledge: [
				{
					name: "n8n",
					enabled: true,
					kind: "search",
					url: n8nUrl,
					answerPath: "output.answer",
				},
			],
		});
		const out = await tool!.run({ query: "reset" }, dummyCtx);
		expect(out.ok).toBe(true);
		expect(out.text).toContain("Use synchronous active-low reset on Artix-7.");
		expect(out.text).toContain("n8n");
	});

	it("searches learnHarness map and fetches matching sections with headers", async () => {
		let seenCookie = "";
		const lhUrl = await startFakeServer((req, res) => {
			seenCookie = String(req.headers.cookie ?? "");
			const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
			res.setHeader("Content-Type", "application/json");
			if (parsed.pathname === "/api/knowledge/map") {
				res.end(
					JSON.stringify({
						nodes: [
							{
								id: "shared:doc1",
								kind: "document",
								scope: "shared",
								documentId: "doc1",
								fileName: "cdc-guide.md",
								label: "cdc-guide.md",
								path: [],
								chunkCount: 4,
							},
							{
								id: "shared:doc1:sync",
								kind: "section",
								scope: "shared",
								documentId: "doc1",
								fileName: "cdc-guide.md",
								label: "Two-Flop Synchronizer",
								path: ["CDC", "Two-Flop Synchronizer"],
								chunkCount: 2,
							},
						],
						edges: [],
					}),
				);
				return;
			}
			if (parsed.pathname === "/api/knowledge/section") {
				expect(parsed.searchParams.get("scope")).toBe("shared");
				expect(parsed.searchParams.get("doc")).toBe("doc1");
				expect(parsed.searchParams.get("path")).toBe(JSON.stringify(["CDC", "Two-Flop Synchronizer"]));
				res.end(
					JSON.stringify({
						scope: "shared",
						documentId: "doc1",
						fileName: "cdc-guide.md",
						path: ["CDC", "Two-Flop Synchronizer"],
						text: "Always use two flip-flops with ASYNC_REG for single-bit CDC.",
						truncated: false,
					}),
				);
				return;
			}
			res.statusCode = 404;
			res.end("not found");
		});
		const [tool] = buildResearchTools({
			learnHarness: {
				enabled: true,
				url: lhUrl,
				headers: { Cookie: "session=test123" },
			},
		});
		const out = await tool!.run({ query: "synchronizer" }, dummyCtx);
		expect(out.ok).toBe(true);
		expect(seenCookie).toBe("session=test123");
		expect(out.text).toContain("Always use two flip-flops with ASYNC_REG for single-bit CDC.");
		expect(out.text).toContain("cdc-guide.md");
	});
});
