/**
 * Hardware and serving performance benchmark (Mac Studio vs A100 server).
 * Measures TTFT, decode speed, prefill speed at growing context, and
 * concurrency scaling against OpenAI-compatible endpoints. Separate from the
 * coding harness.
 */
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadConfig } from "../../../../src/config.ts";
import { formatReportHtml, formatReportMd, formatResultsCsv } from "./report.mjs";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const DEFAULT_TIMEOUT_MS = 3600 * 1000;
const DEFAULT_PREFILL_SIZES = [1000, 8000, 32000, 64000];
const DEFAULT_CONCURRENCY = [1, 2, 4];

const SHORT_PROMPT =
	"Explain the difference between blocking and non-blocking assignments in SystemVerilog in three concise sentences, focusing on simulation scheduling and synthesis behavior.";

const DECODE_PROMPT =
	"Write a detailed, step-by-step technical guide covering synchronous FIFO design in SystemVerilog, including Gray code pointers, full and empty flag generation, clock-domain crossing synchronizers, reset strategy, and formal assertions. Include complete, well-commented code examples.";

const FILLER_SENTENCE =
	"In synchronous digital hardware design, deterministic timing closure requires balancing combinational logic depth against register pipeline stages across clock domains. ";

export function buildFillerPrompt(targetTokens) {
	const targetChars = Math.max(40, targetTokens * 4);
	const suffix = "\n\nSummarize the main hardware design principle stated above in one sentence.";
	const bodyTarget = Math.max(20, targetChars - suffix.length);
	const repeats = Math.ceil(bodyTarget / FILLER_SENTENCE.length);
	return FILLER_SENTENCE.repeat(repeats).slice(0, bodyTarget) + suffix;
}

export function percentile(values, p) {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	if (p === 0.5) {
		const mid = Math.floor(sorted.length / 2);
		return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
	}
	const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
	return sorted[idx];
}

export async function fetchModelInfo(baseUrl, configuredModel, timeoutMs = 15000) {
	const rootUrl = baseUrl.replace(/\/v1\/?$/, "");
	const url = `${rootUrl}/api/v0/models`;
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
		if (!res.ok) {
			return { info: null, note: `GET /api/v0/models returned HTTP ${res.status} (skipped)` };
		}
		const data = await res.json();
		const list = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : []);
		if (!list.length) {
			return { info: null, note: "GET /api/v0/models returned no models" };
		}
		const match = list.find((m) => m.id === configuredModel);
		if (!match) return { info: null, note: `Configured model ${configuredModel} is not listed by the metadata endpoint.` };
		return {
			info: {
				id: match.id ?? configuredModel,
				quantisation: match.quantization ?? match.quantisation ?? null,
				architecture: match.arch ?? match.architecture ?? null,
				loadedContextLength: typeof match.loaded_context_length === "number" ? match.loaded_context_length : null,
			},
			note: null,
		};
	} catch (err) {
		return { info: null, note: `GET /api/v0/models unavailable (${err instanceof Error ? err.message : String(err)})` };
	}
}

export async function streamChatCompletion({ baseUrl, model, apiKey, messages, maxTokens, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
	const headers = { "Content-Type": "application/json" };
	if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

	const t0 = performance.now();
	const res = await fetch(url, {
		method: "POST",
		headers,
		body: JSON.stringify({
			model,
			messages,
			temperature: 0,
			max_tokens: maxTokens,
			stream: true,
			stream_options: { include_usage: true },
		}),
		signal: AbortSignal.timeout(timeoutMs),
	});

	if (!res.ok) {
		const text = await res.text().catch(() => "");
		throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
	}
	if (!res.body) throw new Error("Response had no body");

	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let firstTokenTime = null;
	let lastTokenTime = null;
	let chunkTokens = 0;
	let usage = null;

	const processLine = (line) => {
		const trimmed = line.trim();
		if (!trimmed.startsWith("data:")) return;
		const payload = trimmed.slice(5).trim();
		if (!payload || payload === "[DONE]") return;
		let parsed;
		try {
			parsed = JSON.parse(payload);
		} catch {
			return;
		}
		if (parsed.error) throw new Error(typeof parsed.error === "string" ? parsed.error : parsed.error.message || "The model returned an error event.");
		if (parsed.usage) usage = parsed.usage;
		const delta = parsed.choices?.[0]?.delta;
		const piece = delta?.content ?? delta?.reasoning_content ?? delta?.reasoning ?? "";
		if (typeof piece === "string" && piece.length > 0) {
			const now = performance.now();
			if (firstTokenTime === null) firstTokenTime = now;
			lastTokenTime = now;
			chunkTokens++;
		}
	};

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split(/\r?\n/);
			buffer = lines.pop() ?? "";
			for (const line of lines) processLine(line);
		}
		if (buffer.trim()) processLine(buffer);
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}

	if (firstTokenTime === null) throw new Error("The response stream contained no generated content.");
	const effectiveFirst = firstTokenTime;
	const effectiveLast = lastTokenTime;
	const ttftMs = effectiveFirst - t0;
	const decodeMs = effectiveLast - effectiveFirst;
	const outputTokens = typeof usage?.completion_tokens === "number" ? usage.completion_tokens : chunkTokens;
	const approxOutput = typeof usage?.completion_tokens !== "number";
	const promptChars = messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
	const promptTokens = typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : Math.max(1, Math.round(promptChars / 4));
	const approxPrompt = typeof usage?.prompt_tokens !== "number";

	return {
		ttftMs,
		decodeMs,
		firstTokenTime: effectiveFirst,
		lastTokenTime: effectiveLast,
		outputTokens,
		promptTokens,
		approxOutput,
		approxPrompt,
		tokPerSec: chunkTokens > 1 && decodeMs > 0 && outputTokens > 0 ? outputTokens / (decodeMs / 1000) : null,
	};
}

function resolveSshTarget(serverName, baseUrl, sshTargets = {}) {
	if (sshTargets[serverName]) return { alias: serverName, target: sshTargets[serverName] };
	const prefix = serverName.split("-")[0];
	if (prefix && sshTargets[prefix]) return { alias: prefix, target: sshTargets[prefix] };
	try {
		const host = new URL(baseUrl).hostname;
		for (const [alias, target] of Object.entries(sshTargets)) {
			const targetHost = target.includes("@") ? target.split("@")[1] : target;
			if (targetHost === host) return { alias, target };
		}
	} catch {
		// Ignore invalid URL
	}
	return null;
}

async function runSsh(target, command) {
	const { stdout } = await execFileAsync(
		"ssh",
		["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", target, command],
		{ timeout: 15000 },
	);
	return stdout.trim();
}

async function collectHardwareBefore(serverName, baseUrl, sshTargets) {
	const resolved = resolveSshTarget(serverName, baseUrl, sshTargets);
	if (!resolved) {
		return { mode: "none", summary: "Skipped (no --ssh)", note: "Skipped (no --ssh target provided)", before: null, during: null };
	}
	const isMac = resolved.alias === "mac" || serverName.startsWith("mac");
	if (isMac) {
		try {
			const out = await runSsh(resolved.target, "sysctl -n machdep.cpu.brand_string hw.memsize");
			const [cpu = "", memBytes = ""] = out.split(/\r?\n/);
			const memGb = Number(memBytes) > 0 ? `${(Number(memBytes) / (1024 ** 3)).toFixed(0)} GB` : memBytes;
			return {
				mode: "mac",
				target: resolved.target,
				summary: `${cpu} (${memGb})`.trim(),
				note: "powermetrics requires sudo (not run)",
				before: out,
				during: null,
			};
		} catch (err) {
			return { mode: "mac", summary: "SSH error", note: `SSH failed: ${err instanceof Error ? err.message : String(err)}`, before: null, during: null };
		}
	}

	const smiCmd = "nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu,power.draw --format=csv";
	try {
		const out = await runSsh(resolved.target, smiCmd);
		return { mode: "nvidia", target: resolved.target, smiCmd, summary: out.split(/\r?\n/)[1] ?? out, note: null, before: out, during: null };
	} catch (err) {
		return { mode: "nvidia", summary: "SSH error", note: `nvidia-smi via SSH failed: ${err instanceof Error ? err.message : String(err)}`, before: null, during: null };
	}
}

async function sampleNvidiaDuring(gpuState) {
	if (gpuState.mode !== "nvidia" || !gpuState.target || !gpuState.smiCmd) return;
	try {
		const out = await runSsh(gpuState.target, gpuState.smiCmd);
		gpuState.during = out;
		const row = out.split(/\r?\n/)[1];
		if (row) gpuState.summary = `during load: ${row}`;
	} catch {
		// Best effort, never fatal
	}
}

async function measureServer(server, opts) {
	const { repeats, timeoutMs, prefillSizes, concurrencyLevels, sshTargets } = opts;
	const { info: modelInfo, note: modelInfoNote } = await fetchModelInfo(server.baseUrl, server.model, Math.min(15_000, timeoutMs));
	const effectiveModel = modelInfo?.id ?? server.model;
	const contextLimit = modelInfo?.loadedContextLength ?? server.contextTokens ?? null;

	// 0. Warm-up: the first request may load the model into GPU memory (tens of seconds for a big model).
	// It is timed and reported on its own, so it never counts as TTFT or speed.
	let warmup;
	try {
		const res = await streamChatCompletion({
			baseUrl: server.baseUrl,
			model: effectiveModel,
			apiKey: server.apiKey,
			messages: [{ role: "user", content: SHORT_PROMPT }],
			maxTokens: 8,
			timeoutMs,
		});
		warmup = { ok: true, ms: res.ttftMs };
	} catch (err) {
		warmup = { ok: false, ms: null, error: err instanceof Error ? err.message : String(err) };
	}

	// 1. TTFT
	const ttftSamples = [];
	let ttftError = null;
	for (let i = 0; i < repeats; i++) {
		try {
			const res = await streamChatCompletion({
				baseUrl: server.baseUrl,
				model: effectiveModel,
				apiKey: server.apiKey,
				messages: [{ role: "user", content: SHORT_PROMPT }],
				maxTokens: 32,
				timeoutMs,
			});
			ttftSamples.push(res.ttftMs);
		} catch (err) {
			ttftError = err instanceof Error ? err.message : String(err);
			break;
		}
	}
	const ttft = ttftError
		? { ok: false, error: ttftError, samplesMs: ttftSamples, medianMs: null, p90Ms: null }
		: { ok: true, samplesMs: ttftSamples, medianMs: percentile(ttftSamples, 0.5), p90Ms: percentile(ttftSamples, 0.9) };

	// 2. Decode speed
	const decodeSamples = [];
	let decodeApprox = false;
	let decodeError = null;
	for (let i = 0; i < repeats; i++) {
		try {
			const res = await streamChatCompletion({
				baseUrl: server.baseUrl,
				model: effectiveModel,
				apiKey: server.apiKey,
				messages: [{ role: "user", content: DECODE_PROMPT }],
				maxTokens: 1024,
				timeoutMs,
			});
			if (!Number.isFinite(res.tokPerSec)) throw new Error("Decode speed requires more than one timed content chunk.");
			decodeSamples.push(res.tokPerSec);
			if (res.approxOutput) decodeApprox = true;
		} catch (err) {
			decodeError = err instanceof Error ? err.message : String(err);
			break;
		}
	}
	const decode = decodeError
		? { ok: false, error: decodeError, approx: decodeApprox, samplesTokPerSec: decodeSamples, medianTokPerSec: null, p90TokPerSec: null }
		: { ok: true, approx: decodeApprox, samplesTokPerSec: decodeSamples, medianTokPerSec: percentile(decodeSamples, 0.5), p90TokPerSec: percentile(decodeSamples, 0.9) };

	// 3. Prefill speed at growing context
	const prefill = [];
	for (const targetTokens of prefillSizes) {
		if (contextLimit !== null && targetTokens > contextLimit) {
			prefill.push({
				targetTokens,
				ok: false,
				skipped: true,
				reason: `Target ${targetTokens} exceeds loaded context ${contextLimit}`,
			});
			continue;
		}
		const prompt = buildFillerPrompt(targetTokens);
		const ttftMsList = [];
		const tokSecList = [];
		let approxPrompt = false;
		let errMsg = null;
		for (let i = 0; i < repeats; i++) {
			try {
				const res = await streamChatCompletion({
					baseUrl: server.baseUrl,
					model: effectiveModel,
					apiKey: server.apiKey,
					messages: [{ role: "user", content: prompt }],
					maxTokens: 16,
					timeoutMs,
				});
				const ttftSec = Math.max(0.0001, res.ttftMs / 1000);
				ttftMsList.push(res.ttftMs);
				tokSecList.push(res.promptTokens / ttftSec);
				if (res.approxPrompt) approxPrompt = true;
			} catch (err) {
				errMsg = err instanceof Error ? err.message : String(err);
				break;
			}
		}
		if (errMsg) {
			prefill.push({ targetTokens, ok: false, skipped: false, error: errMsg });
		} else {
			prefill.push({
				targetTokens,
				ok: true,
				skipped: false,
				approx: approxPrompt,
				samplesMs: ttftMsList,
				samplesTokPerSec: tokSecList,
				medianMs: percentile(ttftMsList, 0.5),
				p90Ms: percentile(ttftMsList, 0.9),
				medianTokPerSec: percentile(tokSecList, 0.5),
				p90TokPerSec: percentile(tokSecList, 0.9),
			});
		}
	}

	// 4 & 6. GPU stats before + Concurrency
	const gpu = await collectHardwareBefore(server.name, server.baseUrl, sshTargets);
	const concurrency = [];
	for (const level of concurrencyLevels) {
		const totalSamples = [];
		const perReqSamples = [];
		let approx = false;
		let errMsg = null;
		for (let i = 0; i < repeats; i++) {
			try {
				const batch = Array.from({ length: level }, () =>
					streamChatCompletion({
						baseUrl: server.baseUrl,
						model: effectiveModel,
						apiKey: server.apiKey,
						messages: [{ role: "user", content: DECODE_PROMPT }],
						maxTokens: 1024,
						timeoutMs,
					}),
				);
				if (level === Math.max(...concurrencyLevels) && i === 0 && gpu.mode === "nvidia") {
					setTimeout(() => { void sampleNvidiaDuring(gpu); }, 1000).unref?.();
				}
				const results = await Promise.all(batch);
				if (results.some(result => !Number.isFinite(result.tokPerSec))) throw new Error("Concurrency throughput requires timed content chunks.");
				const minFirst = Math.min(...results.map((r) => r.firstTokenTime));
				const maxLast = Math.max(...results.map((r) => r.lastTokenTime));
				const wallSec = Math.max(0.001, (maxLast - minFirst) / 1000);
				const totalOut = results.reduce((sum, r) => sum + r.outputTokens, 0);
				const totalTokPerSec = totalOut / wallSec;
				const perReqTokPerSec = results.reduce((sum, r) => sum + r.tokPerSec, 0) / results.length;
				totalSamples.push(totalTokPerSec);
				perReqSamples.push(perReqTokPerSec);
				if (results.some((r) => r.approxOutput)) approx = true;
			} catch (err) {
				errMsg = err instanceof Error ? err.message : String(err);
				break;
			}
		}
		if (errMsg) {
			concurrency.push({ level, ok: false, error: errMsg });
		} else {
			concurrency.push({
				level,
				ok: true,
				approx,
				samplesTotalTokPerSec: totalSamples,
				samplesPerReqTokPerSec: perReqSamples,
				medianTotalTokPerSec: percentile(totalSamples, 0.5),
				p90TotalTokPerSec: percentile(totalSamples, 0.9),
				medianPerReqTokPerSec: percentile(perReqSamples, 0.5),
				p90PerReqTokPerSec: percentile(perReqSamples, 0.9),
			});
		}
	}

	return {
		name: server.name,
		baseUrl: server.baseUrl,
		model: server.model,
		configuredContextTokens: server.contextTokens ?? null,
		modelInfo,
		modelInfoNote,
		warmup,
		ttft,
		decode,
		prefill,
		concurrency,
		gpu,
	};
}

export async function runPerfBenchmark(options) {
	const repeats = options.repeats ?? 3;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const prefillSizes = options.prefillSizes ?? DEFAULT_PREFILL_SIZES;
	const concurrencyLevels = options.concurrencyLevels ?? DEFAULT_CONCURRENCY;
	const sshTargets = options.sshTargets ?? {};
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
	const outDir = options.outDir ?? path.join(REPO_ROOT, "runs", "perf", timestamp);

	const serverResults = [];
	for (const server of options.servers) {
		serverResults.push(await measureServer(server, { repeats, timeoutMs, prefillSizes, concurrencyLevels, sshTargets }));
	}

	const results = { timestamp, repeats, servers: serverResults };
	await mkdir(outDir, { recursive: true });
	await Promise.all([
		writeFile(path.join(outDir, "results.json"), JSON.stringify(results, null, "\t") + "\n", "utf8"),
		writeFile(path.join(outDir, "results.csv"), formatResultsCsv(results), "utf8"),
		writeFile(path.join(outDir, "report.md"), formatReportMd(results), "utf8"),
		writeFile(path.join(outDir, "report.html"), formatReportHtml(results), "utf8"),
	]);

	return { ...results, outDir };
}

export function parseCliArgs(argv) {
	const opts = {
		servers: [],
		repeats: 3,
		sshTargets: {},
		outDir: undefined,
		printLatest: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--quick") {
			opts.repeats = 1;
			continue;
		}
		if (arg === "--print-latest") {
			opts.printLatest = true;
			continue;
		}
		const val = argv[i + 1];
		if (!val || val.startsWith("--")) throw new Error(`Option ${arg} needs a value.`);
		if (arg === "--server") {
			opts.servers.push(val);
		} else if (arg === "--servers") {
			for (const s of val.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)) opts.servers.push(s);
		} else if (arg === "--ssh") {
			const eq = val.indexOf("=");
			if (eq <= 0) throw new Error(`Invalid --ssh value "${val}"; expected alias=user@host`);
			opts.sshTargets[val.slice(0, eq)] = val.slice(eq + 1);
		} else if (arg === "--out") {
			opts.outDir = path.resolve(val);
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
		i++;
	}
	return opts;
}

async function printLatestReport() {
	const perfRoot = path.join(REPO_ROOT, "runs", "perf");
	let dirs;
	try {
		dirs = (await readdir(perfRoot)).sort();
	} catch {
		throw new Error("No runs/perf directory found.");
	}
	if (!dirs.length) throw new Error("No perf runs found under runs/perf.");
	const latest = dirs[dirs.length - 1];
	const md = await readFile(path.join(perfRoot, latest, "report.md"), "utf8");
	console.log(md);
}

async function main(argv) {
	const cli = parseCliArgs(argv);
	if (cli.printLatest) {
		await printLatestReport();
		return;
	}
	if (!cli.servers.length) {
		throw new Error("Specify at least one --server <name>.");
	}
	const cfg = await loadConfig(REPO_ROOT);
	const servers = cli.servers.map((name) => {
		const entry = cfg.servers[name];
		if (!entry) throw new Error(`Unknown server "${name}" in config.json / config.local.json.`);
		return { name, ...entry };
	});
	const res = await runPerfBenchmark({
		servers,
		repeats: cli.repeats,
		sshTargets: cli.sshTargets,
		outDir: cli.outDir,
	});
	console.log(formatReportMd(res));
	console.log(`Saved results to ${res.outDir}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).catch((err) => {
		console.error(err instanceof Error ? err.message : String(err));
		process.exitCode = 2;
	});
}
