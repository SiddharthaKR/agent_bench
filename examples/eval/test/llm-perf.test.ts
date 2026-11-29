import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Workflow } from "../../../src/shared/api.ts";
import { validateWorkflow } from "../../../src/workflow.ts";
// @ts-expect-error -- pure JS module under scripts/perf/
import { runPerfBenchmark, fetchModelInfo } from "../scripts/perf/llm_perf.mjs";

interface FakeServerOptions {
	modelId?: string;
	quantisation?: string;
	architecture?: string;
	loadedContextLength?: number;
	omitModelsEndpoint?: boolean;
	ttftMs?: number;
	chunkDelayMs?: number;
	decodeTokens?: number;
	omitUsage?: boolean;
	failWhen?: (body: Record<string, unknown>) => string | null;
	/** Extra delay on the very first chat request only, like a model being loaded into memory. */
	coldStartMs?: number;
}

async function startFakeServer(opts: FakeServerOptions = {}) {
	const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
	let chatRequests = 0;
	const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
		const url = req.url ?? "/";
		if (req.method === "GET" && url === "/api/v0/models") {
			requests.push({ url });
			if (opts.omitModelsEndpoint) {
				res.writeHead(404, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: "Not found" }));
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({
				data: [
					{
						id: opts.modelId ?? "fake-model",
						quantization: opts.quantisation ?? "Q4_K_M",
						arch: opts.architecture ?? "llama",
						loaded_context_length: opts.loadedContextLength ?? 16384,
						state: "loaded",
					},
				],
			}));
			return;
		}

		if (req.method === "POST" && url === "/v1/chat/completions") {
			const chunks: Buffer[] = [];
			for await (const c of req) chunks.push(c as Buffer);
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
			requests.push({ url, body });

			const failReason = opts.failWhen?.(body);
			if (failReason) {
				res.writeHead(500, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: { message: failReason } }));
				return;
			}

			const messages = (body.messages as Array<{ content: string }>) ?? [];
			const promptText = messages.map((m) => m.content).join("\n");
			const approxPromptTokens = Math.max(10, Math.round(promptText.length / 4));
			const maxTokens = Number(body.max_tokens ?? 64);
			const outTokens = maxTokens >= 512 ? (opts.decodeTokens ?? 12) : 4;
			const ttft = (opts.ttftMs ?? 40) + (chatRequests++ === 0 ? (opts.coldStartMs ?? 0) : 0);
			const chunkDelay = opts.chunkDelayMs ?? 15;

			res.writeHead(200, {
				"Content-Type": "text/event-stream",
				"Cache-Control": "no-cache",
				Connection: "keep-alive",
			});

			await new Promise((r) => setTimeout(r, ttft));
			for (let i = 0; i < outTokens; i++) {
				if (i > 0) await new Promise((r) => setTimeout(r, chunkDelay));
				const event = {
					id: "chatcmpl-fake",
					object: "chat.completion.chunk",
					choices: [{ index: 0, delta: { content: `tok${i} ` }, finish_reason: null }],
				};
				res.write(`data: ${JSON.stringify(event)}\n\n`);
			}
			const finalEvent: Record<string, unknown> = {
				id: "chatcmpl-fake",
				object: "chat.completion.chunk",
				choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			};
			if (!opts.omitUsage) {
				finalEvent.usage = {
					prompt_tokens: approxPromptTokens,
					completion_tokens: outTokens,
					total_tokens: approxPromptTokens + outTokens,
				};
			}
			res.write(`data: ${JSON.stringify(finalEvent)}\n\n`);
			res.write("data: [DONE]\n\n");
			res.end();
			return;
		}

		res.writeHead(404);
		res.end();
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("Failed to bind fake server");
	return {
		baseUrl: `http://127.0.0.1:${addr.port}/v1`,
		requests,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

describe("llm_perf", () => {
	it("does not substitute a different loaded model for the configured model", async () => {
		const fake = await startFakeServer({ modelId: "another-loaded-model" });
		try {
			const result = await fetchModelInfo(fake.baseUrl, "requested-model");
			expect(result.info).toBeNull();
			expect(result.note).toContain("requested-model");
		} finally { await fake.close(); }
	});
	const tempDirs: string[] = [];
	const closers: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (closers.length) await closers.pop()!();
		while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
	});

	it("measures TTFT, decode tok/s, prefill tok/s, skips oversized context, and computes concurrency totals", async () => {
		const fake = await startFakeServer({
			modelId: "test-model-8b",
			quantisation: "Q8_0",
			architecture: "qwen2",
			loadedContextLength: 10000,
			ttftMs: 50,
			chunkDelayMs: 20,
			decodeTokens: 10,
		});
		closers.push(fake.close);

		const outDir = await mkdtemp(path.join(tmpdir(), "llm-perf-"));
		tempDirs.push(outDir);

		const result = await runPerfBenchmark({
			servers: [
				{ name: "alpha", baseUrl: fake.baseUrl, model: "test-model-8b" },
			],
			repeats: 1,
			outDir,
			prefillSizes: [1000, 8000, 32000, 64000],
			concurrencyLevels: [1, 2, 4],
		});

		const alpha = result.servers[0];
		expect(alpha.modelInfo?.id).toBe("test-model-8b");
		expect(alpha.modelInfo?.quantisation).toBe("Q8_0");
		expect(alpha.modelInfo?.architecture).toBe("qwen2");
		expect(alpha.modelInfo?.loadedContextLength).toBe(10000);

		// TTFT should be >= 40ms (around 50ms) and < 300ms
		expect(alpha.ttft.ok).toBe(true);
		expect(alpha.ttft.medianMs).toBeGreaterThanOrEqual(40);
		expect(alpha.ttft.medianMs).toBeLessThan(300);

		// Decode: 10 tokens over 9 * 20ms = 180ms => ~55.5 tok/s
		expect(alpha.decode.ok).toBe(true);
		expect(alpha.decode.approx).toBe(false);
		expect(alpha.decode.medianTokPerSec).toBeGreaterThan(25);
		expect(alpha.decode.medianTokPerSec).toBeLessThan(120);

		// Prefill: 1000 and 8000 run, 32000 and 64000 skipped because > 10000
		const p1k = alpha.prefill.find((p: { targetTokens: number }) => p.targetTokens === 1000);
		const p8k = alpha.prefill.find((p: { targetTokens: number }) => p.targetTokens === 8000);
		const p32k = alpha.prefill.find((p: { targetTokens: number }) => p.targetTokens === 32000);
		const p64k = alpha.prefill.find((p: { targetTokens: number }) => p.targetTokens === 64000);
		expect(p1k.ok).toBe(true);
		expect(p1k.medianTokPerSec).toBeGreaterThan(1000);
		expect(p8k.ok).toBe(true);
		expect(p32k.skipped).toBe(true);
		expect(p32k.reason).toContain("10000");
		expect(p64k.skipped).toBe(true);

		// Concurrency: 1, 2, 4
		const c1 = alpha.concurrency.find((c: { level: number }) => c.level === 1);
		const c4 = alpha.concurrency.find((c: { level: number }) => c.level === 4);
		expect(c1.ok).toBe(true);
		expect(c4.ok).toBe(true);
		expect(c4.medianTotalTokPerSec).toBeGreaterThan(c1.medianTotalTokPerSec * 2);

		// Verify temperature: 0 was sent on every chat request
		const chatReqs = fake.requests.filter((r) => r.url === "/v1/chat/completions");
		expect(chatReqs.length).toBeGreaterThan(0);
		for (const r of chatReqs) {
			expect(r.body?.temperature).toBe(0);
		}
	});

	it("sends one warm-up request first, so a model loading into memory does not count as TTFT", async () => {
		const fake = await startFakeServer({ ttftMs: 30, chunkDelayMs: 5, decodeTokens: 4, coldStartMs: 1500 });
		closers.push(fake.close);
		const outDir = await mkdtemp(path.join(tmpdir(), "llm-perf-"));
		tempDirs.push(outDir);
		const result = await runPerfBenchmark({
			servers: [{ name: "alpha", baseUrl: fake.baseUrl, model: "fake-model" }],
			repeats: 1, outDir, prefillSizes: [], concurrencyLevels: [1],
		});
		const ttft = result.servers[0].ttft;
		expect(ttft.ok).toBe(true);
		expect(ttft.medianMs).toBeLessThan(800);
		expect(result.servers[0].warmup?.ms).toBeGreaterThan(1000);
	});

	it("marks decode as approx when server omits usage", async () => {
		const fake = await startFakeServer({
			omitModelsEndpoint: true,
			omitUsage: true,
			ttftMs: 20,
			chunkDelayMs: 10,
			decodeTokens: 6,
		});
		closers.push(fake.close);

		const outDir = await mkdtemp(path.join(tmpdir(), "llm-perf-"));
		tempDirs.push(outDir);

		const result = await runPerfBenchmark({
			servers: [{ name: "ollama-like", baseUrl: fake.baseUrl, model: "gemma" }],
			repeats: 1,
			outDir,
			prefillSizes: [1000],
			concurrencyLevels: [1],
		});

		const srv = result.servers[0];
		expect(srv.modelInfo).toBeNull();
		expect(srv.decode.ok).toBe(true);
		expect(srv.decode.approx).toBe(true);
		const md = await readFile(path.join(outDir, "report.md"), "utf8");
		expect(md).toContain("approx");
	});

	it("records a failing test while the remaining tests and servers continue", async () => {
		const flaky = await startFakeServer({
			failWhen: (body) => (Number(body.max_tokens) === 1024 ? "Simulated OOM on decode" : null),
		});
		const healthy = await startFakeServer({ modelId: "healthy-model" });
		closers.push(flaky.close, healthy.close);

		const outDir = await mkdtemp(path.join(tmpdir(), "llm-perf-"));
		tempDirs.push(outDir);

		const result = await runPerfBenchmark({
			servers: [
				{ name: "flaky", baseUrl: flaky.baseUrl, model: "flaky-model" },
				{ name: "healthy", baseUrl: healthy.baseUrl, model: "healthy-model" },
			],
			repeats: 1,
			outDir,
			prefillSizes: [1000],
			concurrencyLevels: [1],
		});

		const flakyRes = result.servers[0];
		const healthyRes = result.servers[1];
		expect(flakyRes.ttft.ok).toBe(true);
		expect(flakyRes.decode.ok).toBe(false);
		expect(flakyRes.decode.error).toContain("Simulated OOM on decode");
		expect(flakyRes.prefill[0].ok).toBe(true);
		expect(healthyRes.decode.ok).toBe(true);
	});

	it("writes CSV with server rows, side-by-side report.md columns, and HTML-escaped report.html with inline SVGs", async () => {
		const xssPayload = '<script>alert("xss")</script>';
		const srvA = await startFakeServer({
			modelId: xssPayload,
			quantisation: "<b>Q4</b>",
			architecture: "llama&co",
		});
		const srvB = await startFakeServer({
			modelId: "clean-model",
			quantisation: "FP16",
			architecture: "qwen",
		});
		closers.push(srvA.close, srvB.close);

		const outDir = await mkdtemp(path.join(tmpdir(), "llm-perf-"));
		tempDirs.push(outDir);

		await runPerfBenchmark({
			servers: [
				{ name: "srv-a", baseUrl: srvA.baseUrl, model: xssPayload },
				{ name: "srv-b", baseUrl: srvB.baseUrl, model: "clean-model" },
			],
			repeats: 1,
			outDir,
			prefillSizes: [1000],
			concurrencyLevels: [1],
		});

		const csv = await readFile(path.join(outDir, "results.csv"), "utf8");
		const csvLines = csv.trim().split(/\r?\n/);
		expect(csvLines[0]).toContain("server,test,");
		expect(csvLines.some((l) => l.startsWith("srv-a,ttft,"))).toBe(true);
		expect(csvLines.some((l) => l.startsWith("srv-b,decode,"))).toBe(true);

		const md = await readFile(path.join(outDir, "report.md"), "utf8");
		const headerLine = md.split(/\r?\n/).find((l) => l.startsWith("| Metric |"));
		expect(headerLine).toBeDefined();
		expect(headerLine).toContain("| srv-a | srv-b |");

		const html = await readFile(path.join(outDir, "report.html"), "utf8");
		expect(html).not.toContain("<script>alert");
		expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
		expect(html).toContain("&lt;b&gt;Q4&lt;/b&gt;");
		expect(html).toContain("llama&amp;co");
		expect(html).toContain("<svg");
		expect(html).not.toMatch(/<(script|link|img)[^>]+src=|href=["']https?:/i);
	});

	it("ships a valid command-only workflows/llm-perf.json", async () => {
		const wf = JSON.parse(
			await readFile(new URL("../workflows/llm-perf.json", import.meta.url), "utf8"),
		) as Workflow;
		expect(validateWorkflow(wf)).toEqual([]);
		expect(wf.steps.length).toBeGreaterThanOrEqual(2);
		for (const step of wf.steps) {
			expect(step.type).toBe("command");
		}
	});
});
