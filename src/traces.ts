import { createReadStream } from "node:fs";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import type { TraceDetail, TraceInfo, TraceRow } from "./shared/trace.ts";
import type { VerificationSummary } from "./shared/api.ts";
import { buildToolVerification, type ToolCheckInput } from "./fpga/evidence.ts";

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string => typeof value === "string" ? value : "";
const number = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? value : 0;

function inside(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function readTrace(runsDir: string, id: string): Promise<TraceDetail | null> {
	if (!/^[A-Za-z0-9._~-]+$/.test(id)) return null;
	// A trace nested in a run folder has its folders joined with "~" in its id.
	const parts = id.split("~");
	if (parts.some((part) => !part || part === "." || part === "..")) return null;
	const root = path.resolve(runsDir);
	const dir = path.resolve(root, ...parts);
	if (!inside(root, dir)) return null;
	let file: string;
	let startedAt: string;
	try {
		const actualRoot = await realpath(root);
		file = await realpath(path.join(dir, "trace.jsonl"));
		if (!inside(actualRoot, file)) return null;
		startedAt = (await stat(file)).mtime.toISOString();
	} catch { return null; }
	let summary: Record<string, unknown> = {};
	let hasSummary = false;
	let running = false;
	try {
		const summaryPath = await realpath(path.join(dir, "summary.json"));
		if (inside(await realpath(root), summaryPath)) {
			summary = object(JSON.parse(await readFile(summaryPath, "utf8")));
			hasSummary = true;
			running = summary.running === true;
		}
	} catch { /* A running trace has no summary. */ }
	const info: TraceInfo = { id, agent: string(summary.agent), ...(typeof summary.server === "string" && summary.server ? { server: summary.server } : {}), model: string(summary.model), task: string(summary.task), startedAt, ended: hasSummary, modelCalls: 0, toolErrors: 0 };
	if (typeof summary.questions === "number") info.questions = number(summary.questions);
	if (typeof summary.unanswered === "number") info.unanswered = number(summary.unanswered);
	if (typeof summary.reason === "string") info.reason = summary.reason;
	if (typeof summary.sessionId === "string" && summary.sessionId) info.sessionId = summary.sessionId;
	if (typeof summary.tokensPerSec === "number" && Number.isFinite(summary.tokensPerSec)) info.tokensPerSec = summary.tokensPerSec;
	if (typeof summary.contextTokens === "number" && Number.isFinite(summary.contextTokens)) info.contextTokens = summary.contextTokens;
	if (running) info.ended = false;
	const detail: TraceDetail = { info, contextTokens: 0, outputTokens: 0, elapsedMs: 0, rows: [] };
	if (summary.verification && typeof summary.verification === "object" && !Array.isArray(summary.verification)) {
		detail.verification = summary.verification as VerificationSummary;
	}
	const checkTools = new Set(["compile", "lint", "synth", "run_sim"]);
	const editTools = new Set(["write_file", "replace_lines", "edit_text"]);
	let hasSourceEdits = false;
	const pendingChecks: { tool: string; target: string }[] = [];
	const toolChecks: ToolCheckInput[] = [];
	let firstTime: number | undefined;
	let lastTime: number | undefined;
	let call = 0;
	let lines = 0;
	const input = createReadStream(file, { encoding: "utf8" });
	const reader = createInterface({ input, crlfDelay: Infinity });
	try {
		const iterator = reader[Symbol.asyncIterator]();
		while (lines < 20_000) {
			const next = await iterator.next();
			if (next.done) break;
			const line = next.value;
			lines++;
			let event: Record<string, unknown>;
			try { event = object(JSON.parse(line)); } catch { continue; }
			const time = Date.parse(string(event.t));
			if (Number.isFinite(time)) {
				if (firstTime === undefined) { firstTime = time; info.startedAt = string(event.t); }
				lastTime = time;
			}
			const add = (kind: TraceRow["kind"], direction: TraceRow["direction"], text: string, raw: unknown = event, extra: Partial<TraceRow> = {}) => {
				let meta = `call #${call} · ${kind} · ${text.length} chars`;
				if (direction === "received") meta += ` · ${number(event.promptTokens)} tokens context`;
				if (typeof event.ms === "number" && Number.isFinite(event.ms)) meta += ` · ${event.ms} ms`;
				detail.rows.push({ id: `${lines}-${detail.rows.length}`, call, direction, kind, title: (text.split(/\r?\n/).find((part) => part.trim()) ?? "").trim().slice(0, 140), text, meta, raw, ...extra });
				if (kind === "tool error") info.toolErrors++;
			};
			switch (event.type) {
				case "run_start":
					info.agent = string(event.agent) || info.agent;
					if (string(event.server)) info.server = string(event.server);
					info.model = string(event.model) || info.model;
					info.task = string(event.task) || info.task;
					if (!info.sessionId && string(event.sessionId)) info.sessionId = string(event.sessionId);
					break;
				case "request":
					call = number(event.request);
					info.modelCalls++;
					for (const entry of Array.isArray(event.newMessages) ? event.newMessages : []) {
						const message = object(entry);
						const text = string(message.content);
						if (message.role !== "system" && message.role !== "user") continue;
						const kind = message.role === "system" ? "system" : text.startsWith("@result ") ? ((text.split(/\r?\n/)[0] ?? "").endsWith(" error") ? "tool error" : "tool result") : "user";
						if (kind === "user" && !info.task && info.sessionId) info.task = text;
						add(kind, "sent", text, { request: call, role: message.role, content: text });
					}
					break;
				case "response": {
					call = number(event.request) || call;
					detail.contextTokens = number(event.promptTokens);
					detail.outputTokens += number(event.outputTokens);
					const stopReason = typeof event.stopReason === "string" ? event.stopReason : typeof event.finish === "string" ? event.finish : undefined;
					const runaway = event.runaway === true || (stopReason !== undefined && /^(?:length|max_tokens)$/i.test(stopReason));
					const metrics: Partial<TraceRow> = {
						...(typeof event.ttftMs === "number" && Number.isFinite(event.ttftMs) ? { ttftMs: event.ttftMs } : {}),
						...(typeof event.genTokPerSec === "number" && Number.isFinite(event.genTokPerSec) ? { genTokPerSec: event.genTokPerSec } : {}),
						...(stopReason !== undefined ? { stopReason } : {}),
						...(runaway ? { runaway: true } : {}),
					};
					if (string(event.reasoning).trim()) add("thinking", "received", string(event.reasoning), event, metrics);
					add(event.kind === "call" ? "tool call" : ["malformed", "invalid", "empty"].includes(string(event.kind)) ? "bad tool call" : "reply", "received", string(event.text), event, metrics);
					break;
				}
				case "question": add("question", "received", [string(event.question), event.assumption ? `Assumption: ${string(event.assumption)}` : "", event.answer === null ? "Unanswered" : `Answer: ${string(event.answer)}`, `Waited ${number(event.seconds)} s`].filter(Boolean).join("\n")); break;
				case "proposal": {
					const what = string(event.label) || (string(event.kind) === "command" ? "Run command" : "Edit");
					const target = string(event.command) || string(event.path);
					add("approval", "received", `asked: ${what}${target ? ` ${target}` : ""} → ${string(event.state) || "pending"}`);
					break;
				}
				case "guard": add("guard", "sent", string(event.reason)); break;
				case "escalate":
					if (string(event.toServer)) info.server = string(event.toServer);
					if (string(event.toModel)) info.model = string(event.toModel);
					add("guard", "sent", `Moved to ${string(event.toServer)} (${string(event.toModel)}) after ${number(event.failedChecks)} failed checks`);
					break;
				case "model_error":
					call = number(event.request) || call;
					add("error", "received", string(event.error) || string(event.reason));
					break;
				case "run_end":
					info.ended = !running;
					if (typeof event.reason === "string") info.reason = event.reason;
					break;
				case "tool_call": {
					const tool = string(event.tool);
					const args = object(event.args);
					const target = Array.isArray(args.files) ? args.files.map(String).join(", ") : string(args.path) || string(args.file) || string(args.top);
					if (checkTools.has(tool)) pendingChecks.push({ tool, target });
					break;
				}
				case "tool_result": {
					const tool = string(event.tool);
					const ok = event.ok === true;
					if (ok && editTools.has(tool)) {
						hasSourceEdits = true;
						for (const item of toolChecks) item.ranBeforeLastEdit = true;
					} else if (checkTools.has(tool)) {
						const pending = pendingChecks.shift();
						toolChecks.push({ tool, target: pending?.target ?? "", passed: ok, ...(ok ? {} : { error: string(event.text) }), output: string(event.text), ranBeforeLastEdit: false });
					}
					break;
				}
			}
		}
	} finally { reader.close(); input.destroy(); }
	detail.elapsedMs = Math.max(0, (lastTime ?? 0) - (firstTime ?? 0));
	if (!("verification" in summary) && !summary.execution && (hasSourceEdits || toolChecks.length > 0)) {
		detail.verification = buildToolVerification(hasSourceEdits, toolChecks, hasSourceEdits ? ["compile", "simulation"] : undefined);
	}
	// New session summaries carry a coherent execution snapshot. Legacy traces
	// retain event-derived totals and verification when no explicit verdict exists.
	const execution = object(summary.execution);
	if (typeof execution.turn === "number") {
		info.task = string(execution.task);
		info.model = string(execution.model);
		if (typeof execution.server === "string") info.server = execution.server;
		info.modelCalls = number(execution.modelCalls);
		detail.outputTokens = number(execution.outputTokens);
		detail.contextTokens = number(execution.contextTokens);
		detail.elapsedMs = Math.max(0, number(execution.seconds) * 1000);
		delete info.tokensPerSec;
		if (execution.usageEstimated !== true && typeof execution.tokensPerSec === "number" && Number.isFinite(execution.tokensPerSec) && execution.tokensPerSec > 0) info.tokensPerSec = execution.tokensPerSec;
	}
	return detail;
}

/** Trace folders (those holding trace.jsonl) below `dir`, to a bounded depth. */
async function nestedTraceDirs(base: string, dir: string, depth: number, out: string[]): Promise<void> {
	let entries;
	try { entries = await readdir(path.join(base, dir), { withFileTypes: true }); } catch { return; }
	if (entries.some((entry) => entry.isFile() && entry.name === "trace.jsonl")) { out.push(dir); return; }
	if (depth <= 0) return;
	for (const entry of entries) if (entry.isDirectory() && /^[A-Za-z0-9._-]+$/.test(entry.name)) await nestedTraceDirs(base, path.join(dir, entry.name), depth - 1, out);
}

export async function listTraces(runsDir: string): Promise<TraceInfo[]> {
	let entries;
	try { entries = await readdir(runsDir, { withFileTypes: true }); } catch { return []; }
	const ids: string[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || entry.name === "sessions") continue;
		if (entry.name.startsWith("verilog-eval")) {
			const found: string[] = [];
			await nestedTraceDirs(runsDir, entry.name, 4, found);
			for (const rel of found) ids.push(rel.split(path.sep).join("~"));
		} else ids.push(entry.name);
	}
	const traces: TraceInfo[] = [];
	for (const id of ids) {
		const detail = await readTrace(runsDir, id);
		if (detail) traces.push(detail.info);
	}
	return traces.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.id.localeCompare(a.id)).slice(0, 200);
}
