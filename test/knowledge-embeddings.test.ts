import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig, saveKnowledgeEmbedding } from "../src/config.ts";
import { autoChooseEmbedding } from "../src/knowledge/auto-embed.ts";
import { allServerModels, defaultEmbedding, isEmbeddingModel } from "../src/knowledge/embed-models.ts";
import type { EmbedSetup } from "../src/knowledge/embeddings.ts";
import { deleteKnowledge, embedKnowledge, knowledgeEmbedStatus, listKnowledge, readKnowledge, saveKnowledge, saveKnowledgePdf, searchKnowledgeDetailed } from "../src/knowledge/library.ts";
import { createAppServer } from "../src/server/http.ts";
import type { Engine } from "../src/shared/engine.ts";
import { buildResearchTools } from "../src/tools/research/index.ts";
import type { ToolContext } from "../src/types.ts";

// Synthetic documents only.
const CORE = "# Adding a debug core\n\nUse the stream monitor core with one slot per stream. Read the design first and list the streams and their clocks; never guess names. One core per clock domain.\n";
const UART = "# UART notes\n\nA UART sends one start bit, eight data bits and one stop bit. Baud rate sets the bit time.\n";

/** A minimal PDF with one text line per page ("" gives a page without text). */
function makePdf(pages: string[]): Buffer {
	const objs: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`];
	const font = 3 + pages.length * 2;
	pages.forEach((text, i) => {
		const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
		objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
		objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
	});
	objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
	let out = "%PDF-1.4\n";
	const offsets: number[] = [];
	objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
	const xref = out.length;
	out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
	out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, "latin1");
}

/** Vectors by meaning: words of one topic share a dimension, so "watch signals" lands near the debug-core note. */
const TOPICS = [
	["debug", "monitor", "probe", "watch", "signals", "analyzer", "core", "slot", "ila"],
	["uart", "baud", "serial", "stop", "start", "bit"],
	["clock", "clocks", "clk", "pll", "domain"],
];
function vectorOf(text: string): number[] {
	const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
	return [...TOPICS.map((topic) => words.filter((w) => topic.includes(w)).length), 0.01];
}

function fakeEmbedder(calls: string[][] = []) {
	return (async (_url: string | URL | Request, init?: RequestInit) => {
		const { model, input } = JSON.parse(String(init?.body)) as { model: string; input: string[] };
		calls.push(input);
		if (model === "chat-model") return new Response(JSON.stringify({ data: [] }), { status: 200 });
		return new Response(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: vectorOf(text) })) }), { status: 200 });
	}) as typeof fetch;
}

const setup: EmbedSetup = { server: "local", model: "embed-model", baseUrl: "http://embed.invalid/v1" };

let dir: string;
beforeEach(async () => { dir = path.join(await mkdtemp(path.join(os.tmpdir(), "ke-")), "knowledge"); });
afterEach(async () => { await rm(path.dirname(dir), { recursive: true, force: true }); });

describe("PDF documents", () => {
	it("are read page by page: listed, shown read-only and searched with page headings", async () => {
		await saveKnowledgePdf(dir, "manual.pdf", makePdf(["Clocking wizard locked output", "System ILA slot probes"]));
		expect((await listKnowledge(dir))[0]).toMatchObject({ name: "manual.pdf", preview: "Clocking wizard locked output" });
		expect(await readKnowledge(dir, "manual.pdf")).toBe("## p.1\n\nClocking wizard locked output\n\n## p.2\n\nSystem ILA slot probes");
		const found = await searchKnowledgeDetailed(dir, "ila slot probes");
		expect(found).toMatchObject({ mode: "keyword", hits: [{ name: "manual.pdf", heading: "p.2" }] });
	});

	it("refuses text edits, files that are not PDFs and PDFs without text", async () => {
		await expect(saveKnowledge(dir, "manual.pdf", "text")).rejects.toThrow(/is a PDF. Upload the PDF file/);
		await expect(saveKnowledgePdf(dir, "fake.pdf", Buffer.from("hello"))).rejects.toThrow(/is not a PDF/);
		await expect(saveKnowledgePdf(dir, "notes.md", makePdf(["x"]))).rejects.toThrow(/is not a PDF/);
		await expect(saveKnowledgePdf(dir, "scan.pdf", makePdf([""]))).rejects.toThrow(/has no text to search/);
		expect(await listKnowledge(dir)).toEqual([]);
	});
});

describe("embedding search", () => {
	it("embeds new and changed documents only, and fuses the vector ranking with keywords", async () => {
		await saveKnowledge(dir, "debug-core.md", CORE);
		await saveKnowledge(dir, "uart.txt", UART);
		const calls: string[][] = [];
		const fetchFn = fakeEmbedder(calls);
		expect(await embedKnowledge(dir, setup, fetchFn)).toMatchObject({ embedded: 2, total: 2, running: false });
		expect(calls).toHaveLength(2);
		expect(await embedKnowledge(dir, setup, fetchFn)).toMatchObject({ embedded: 2 });
		expect(calls).toHaveLength(2);
		// The index is kept out of the document list.
		expect(existsSync(path.join(dir, ".index", "embeddings.json"))).toBe(true);
		expect((await listKnowledge(dir)).map((d) => d.name)).toEqual(["debug-core.md", "uart.txt"]);

		// No word of this question is in the note, so keywords alone find nothing; the vectors do.
		expect((await searchKnowledgeDetailed(dir, "watch signals")).hits).toEqual([]);
		const hybrid = await searchKnowledgeDetailed(dir, "watch signals", 5, { embed: setup, fetchFn });
		expect(hybrid.mode).toBe("hybrid");
		expect(hybrid.hits[0]?.name).toBe("debug-core.md");

		expect(calls).toHaveLength(3); // the question itself was embedded
		await saveKnowledge(dir, "uart.txt", `${UART}\nParity is optional.\n`);
		await embedKnowledge(dir, setup, fetchFn);
		expect(calls).toHaveLength(4);
		await deleteKnowledge(dir, "uart.txt");
		expect(await embedKnowledge(dir, setup, fetchFn)).toMatchObject({ embedded: 1, total: 1 });
		expect(Object.keys(JSON.parse(await readFile(path.join(dir, ".index", "embeddings.json"), "utf8")).docs)).toEqual(["debug-core.md"]);
	});

	it("embeds everything again for another model, and reports a chat model or a server that is down", async () => {
		await saveKnowledge(dir, "debug-core.md", CORE);
		const calls: string[][] = [];
		await embedKnowledge(dir, setup, fakeEmbedder(calls));
		await embedKnowledge(dir, { ...setup, model: "other-embed" }, fakeEmbedder(calls));
		expect(calls).toHaveLength(2);
		expect(await knowledgeEmbedStatus(dir, { ...setup, model: "other-embed" })).toMatchObject({ embedded: 1, total: 1 });
		expect(await knowledgeEmbedStatus(dir, setup)).toMatchObject({ embedded: 0, total: 1 });

		const chat = await embedKnowledge(dir, { ...setup, model: "chat-model" }, fakeEmbedder());
		expect(chat).toMatchObject({ embedded: 0, error: "Model chat-model did not return embeddings. Choose an embedding model." });

		// The failed try kept the other model's vectors.
		expect(await knowledgeEmbedStatus(dir, { ...setup, model: "other-embed" })).toMatchObject({ embedded: 1 });
		expect(await searchKnowledgeDetailed(dir, "debug core", 5, { embed: { ...setup, model: "never-used" }, fetchFn: fakeEmbedder() }))
			.toMatchObject({ mode: "keyword", note: "No document is embedded with never-used yet." });
		const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
		const found = await searchKnowledgeDetailed(dir, "debug core", 5, { embed: { ...setup, model: "other-embed" }, fetchFn: down });
		expect(found).toMatchObject({ mode: "keyword", note: "The embedding server local could not be reached.", hits: [{ name: "debug-core.md" }] });
	});

	it("knowledge_search uses the embedding model when one is set", async () => {
		await saveKnowledge(dir, "debug-core.md", CORE);
		const fetchFn = fakeEmbedder();
		await embedKnowledge(dir, setup, fetchFn);
		const tool = buildResearchTools({ library: { dir, embed: setup } }, fetchFn).find((t) => t.name === "knowledge_search")!;
		const result = await tool.run({ query: "watch signals" }, { workspace: os.tmpdir() } as ToolContext);
		expect(result.text).toContain("[library: debug-core.md § Adding a debug core]");
	});
});

describe("embedding settings", () => {
	it("are saved in config.local.json and resolved to the chosen server's address", async () => {
		const root = path.dirname(dir);
		const local = path.join(root, "config.local.json");
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: { local: { baseUrl: "http://localhost:11434/v1", model: "chat" } }, commands: {} }));
		await writeFile(local, JSON.stringify({ connectors: { searxng: { url: "http://s:8080" } } }));
		await saveKnowledgeEmbedding(local, "local", "embed-model");
		expect(JSON.parse(await readFile(local, "utf8")).connectors).toEqual({ searxng: { url: "http://s:8080" }, library: { embed: { server: "local", model: "embed-model" } } });
		expect((await loadConfig(root, local)).connectors?.library).toEqual({ dir, embed: { server: "local", model: "embed-model", baseUrl: "http://localhost:11434/v1" } });
		await saveKnowledgeEmbedding(local, "gone", "embed-model");
		expect((await loadConfig(root, local)).connectors?.library).toEqual({ dir });
		await saveKnowledgeEmbedding(local, "", "");
		expect(JSON.parse(await readFile(local, "utf8")).connectors.library).toEqual({ embed: { server: "", model: "" } });
		expect((await loadConfig(root, local)).connectors?.library).toEqual({ dir });
	});

	it("routes: choose a model, embed in the background, search in hybrid mode and upload a PDF", async () => {
		const root = path.dirname(dir);
		const embedServer: Server = createServer((request, response) => {
			response.setHeader("content-type", "application/json");
			if (request.method === "GET") {
				if (request.url === "/v1/models") { response.end(JSON.stringify({ data: [{ id: "chat" }, { id: "nomic-embed-text" }] })); return; }
				response.statusCode = 404; response.end("{}"); return;
			}
			let body = "";
			request.on("data", (chunk) => { body += chunk; });
			request.on("end", () => {
				const { input } = JSON.parse(body) as { input: string[] };
				response.setHeader("content-type", "application/json");
				response.end(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: vectorOf(text) })) }));
			});
		});
		await new Promise<void>((resolve) => embedServer.listen(0, "127.0.0.1", resolve));
		const embedPort = (embedServer.address() as { port: number }).port;
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: { local: { baseUrl: `http://127.0.0.1:${embedPort}/v1`, model: "chat" } }, commands: {} }));
		const app = createAppServer({} as Engine, { root, configLocalPath: path.join(root, "config.local.json") });
		await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
		try {
			const base = `http://127.0.0.1:${(app.address() as { port: number }).port}/api/knowledge`;
			const json = async (response: Response | Promise<Response>) => (await (await response).json()) as Record<string, unknown> & { status: { embedded: number; running: boolean } | null };
			const put = (url: string, body: unknown) => fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
			await saveKnowledge(dir, "debug-core.md", CORE);
			// Nothing chosen yet: the first embedding model the server lists is chosen and the documents get embedded.
			expect(await json(fetch(`${base}/models`))).toEqual({ servers: [{ server: "local", reachable: true, models: [{ id: "nomic-embed-text", embedding: true }, { id: "chat", embedding: false }] }] });
			expect(await json(fetch(`${base}/settings`))).toMatchObject({ server: "local", model: "nomic-embed-text", servers: ["local"] });
			// Turned off on purpose: it stays off.
			expect(await json(put(`${base}/settings`, { server: "", model: "" }))).toMatchObject({ server: "", model: "", status: null });
			expect(await json(fetch(`${base}/settings`))).toMatchObject({ server: "", model: "" });
			expect((await put(`${base}/settings`, { server: "nope", model: "m" })).status).toBe(400);
			expect((await json(put(`${base}/settings`, { server: "local", model: "" }))).error).toBe("Choose an embedding model, or turn embedding search off.");
			expect((await json(put(`${base}/settings`, { server: "local", model: "embed-model" }))).model).toBe("embed-model");
			let settings = await json(fetch(`${base}/settings`));
			for (let i = 0; i < 50 && (settings.status?.running || settings.status?.embedded !== 1); i++) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				settings = await json(fetch(`${base}/settings`));
			}
			expect(settings.status).toMatchObject({ embedded: 1, total: 1, running: false });
			expect(await json(fetch(`${base}/search?q=${encodeURIComponent("watch signals")}`))).toMatchObject({ mode: "hybrid", hits: [{ name: "debug-core.md" }] });

			const pdf = await fetch(`${base}/manual.pdf`, { method: "PUT", headers: { "content-type": "application/pdf" }, body: makePdf(["Baud rate and stop bit"]) });
			expect(pdf.status).toBe(200);
			expect((await json(fetch(`${base}/manual.pdf`))).text).toContain("Baud rate");
			const scan = await fetch(`${base}/scan.pdf`, { method: "PUT", headers: { "content-type": "application/pdf" }, body: makePdf([""]) });
			expect((await json(scan)).error).toMatch(/has no text to search/);
		} finally {
			await new Promise<void>((resolve) => app.close(() => resolve()));
			await new Promise<void>((resolve) => embedServer.close(() => resolve()));
		}
	});
});

describe("embedding model detection", () => {
	it("trusts the server's capability or type, and falls back to the name", () => {
		expect(isEmbeddingModel("nomic-embed-text:latest", { capabilities: ["embedding"] })).toBe(true);
		expect(isEmbeddingModel("embed-sounding-chat", { capabilities: ["completion", "tools"] })).toBe(false);
		expect(isEmbeddingModel("text-embedding-nomic", { type: "embeddings" })).toBe(true);
		expect(isEmbeddingModel("qwen3-embed-like", { type: "llm" })).toBe(false);
		for (const name of ["nomic-embed-text", "bge-m3", "multilingual-e5-large", "text-embedding-3-small", "mxbai-embed-large", "embeddinggemma"]) expect(isEmbeddingModel(name), name).toBe(true);
		for (const name of ["gemma4-e4b-ctx32768:latest", "qwen3:8b", "gpt-oss-20b"]) expect(isEmbeddingModel(name), name).toBe(false);
	});

	it("reads Ollama and LM Studio model lists and picks the first embedding model in config order", async () => {
		const fetchFn = (async (url: string | URL | Request) => {
			const address = String(url);
			const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
			if (address === "http://ollama.test/v1/models") return reply({ data: [{ id: "gemma4:12b" }, { id: "embeddinggemma:latest" }] });
			if (address === "http://ollama.test/api/tags") return reply({ models: [{ name: "gemma4:12b", capabilities: ["completion"] }, { name: "embeddinggemma:latest", capabilities: ["embedding"] }] });
			if (address === "http://lmstudio.test/v1/models") return reply({ data: [{ id: "qwen3-8b" }, { id: "text-embedding-bge-m3" }] });
			if (address === "http://lmstudio.test/api/v0/models") return reply({ data: [{ id: "qwen3-8b", type: "llm" }, { id: "text-embedding-bge-m3", type: "embeddings" }] });
			if (address.startsWith("http://down.test")) throw new TypeError("fetch failed");
			return new Response("{}", { status: 404 });
		}) as typeof fetch;
		const lists = await allServerModels({
			down: { baseUrl: "http://down.test/v1", model: "x" },
			chat: { baseUrl: "http://ollama.test/v1", model: "gemma4:12b" },
			same: { baseUrl: "http://ollama.test/v1", model: "gemma4:12b" },
			lan: { baseUrl: "http://lmstudio.test/v1", model: "qwen3-8b" },
		}, fetchFn);
		expect(lists[0]).toEqual({ server: "down", reachable: false, models: [] });
		expect(lists[1]!.models).toEqual([{ id: "embeddinggemma:latest", embedding: true }, { id: "gemma4:12b", embedding: false }]);
		expect(lists[2]!.server).toBe("same");
		expect(lists[3]!.models[0]).toEqual({ id: "text-embedding-bge-m3", embedding: true });
		expect(defaultEmbedding(lists)).toEqual({ server: "chat", model: "embeddinggemma:latest" });
		expect(defaultEmbedding([lists[0]!])).toBeUndefined();
	});

	it("chooses automatically only while nothing is chosen, and never replaces a choice or off", async () => {
		const root = path.dirname(dir);
		const local = path.join(root, "config.local.json");
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: { local: { baseUrl: "http://ollama.test/v1", model: "chat" } }, commands: {} }));
		const fetchFn = (async (url: string | URL | Request) => String(url).endsWith("/v1/models")
			? new Response(JSON.stringify({ data: [{ id: "chat" }, { id: "nomic-embed-text" }] }), { status: 200 })
			: new Response("{}", { status: 404 })) as typeof fetch;
		expect(await autoChooseEmbedding(root, local, fetchFn, 1_000_000)).toEqual({ server: "local", model: "nomic-embed-text" });
		expect((await loadConfig(root, local)).connectors?.library?.embed).toMatchObject({ server: "local", model: "nomic-embed-text" });
		await saveKnowledgeEmbedding(local, "", "");
		expect(await autoChooseEmbedding(root, local, fetchFn, 2_000_000)).toBeUndefined();
		expect((await loadConfig(root, local)).connectors?.library?.embed).toBeUndefined();

		// With nothing to find, it asks again only after a minute.
		const other = path.join(root, "other.local.json");
		let asked = 0;
		const none = (async () => { asked++; return new Response(JSON.stringify({ data: [{ id: "chat" }] }), { status: 200 }); }) as typeof fetch;
		expect(await autoChooseEmbedding(root, other, none, 5_000_000)).toBeUndefined();
		const first = asked;
		await autoChooseEmbedding(root, other, none, 5_030_000);
		expect(asked).toBe(first);
		await autoChooseEmbedding(root, other, none, 5_061_000);
		expect(asked).toBeGreaterThan(first);
	});
});
