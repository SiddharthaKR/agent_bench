import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { addHintCounts, countHintLines, type TraceHints } from "./hint-delivery.ts";

/** Request and usage totals rebuilt from one agent trace, the only record written at send time. */
export interface TraceLedger {
	traceDir: string;
	/** False when trace.jsonl is absent or unreadable. Every count is then unknown. */
	exists: boolean;
	/** Distinct request events (by trace line number), so replayed lines are counted once. Null when unknown. */
	requests: number | null;
	duplicateEvents: number;
	/** True when the run wrote its run_end event. An aborted or killed worker has none. */
	ended: boolean;
	/** Sum of reported output tokens. Null when no request has a usage report; see usageComplete. */
	outputTokens: number | null;
	/** True only when every request has a response that reported usage. */
	usageComplete: boolean;
	/** The run's own modelCalls, when a summary or run_end exists. */
	summaryRequests: number | null;
	/** What the run's switches delivered, from run_end. Unknown (undefined) for a run that never ended. */
	features?: { errorHints?: { enabled: boolean; delivered: number }; compileAfterEdit?: { enabled: boolean; checks: number } };
	/**
	 * Hints present in requests that were actually sent: the first request (task prompt, which carries workflow retry hints)
	 * and later requests (tool results). Null when the trace is missing, so unknown is never reported as zero.
	 */
	hints: TraceHints | null;
	flags: string[];
}

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map(block => messageText((block as { text?: unknown } | null)?.text ?? "")).join("\n");
	return "";
}

export function readTraceLedger(traceDir: string | undefined): TraceLedger {
	const dir = traceDir ?? "";
	const out: TraceLedger = { traceDir: dir, exists: false, requests: null, duplicateEvents: 0, ended: false, outputTokens: null, usageComplete: false, summaryRequests: null, hints: null, flags: [] };
	const file = dir ? path.join(dir, "trace.jsonl") : "";
	if (!file || !existsSync(file)) { out.flags.push(dir ? "trace missing" : "trace path not recorded"); return out; }
	let raw: string;
	try { raw = readFileSync(file, "utf8"); } catch { out.flags.push("trace unreadable"); return out; }
	out.exists = true;
	const hints: TraceHints = { prompt: { library: 0, rule: 0 }, toolResult: { library: 0, rule: 0 } };
	const seen = new Set<string>();
	const requests = new Set<number>();
	let answered = 0, tokens = 0, anyUsage = false, unparsable = 0;
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		let event: Record<string, unknown>;
		try { event = JSON.parse(line); } catch { unparsable++; continue; } // a torn last line from a killed run
		const type = event.type;
		const key = typeof event.n === "number" ? `${event.n}:${String(type)}` : line;
		if (seen.has(key)) { out.duplicateEvents++; continue; }
		seen.add(key);
		if (type === "request" && typeof event.n === "number") {
			requests.add(event.n);
			const text = Array.isArray(event.newMessages) ? event.newMessages.map(message => messageText((message as { content?: unknown } | null)?.content)).join("\n") : "";
			const scope = event.request === 1 ? "prompt" : "toolResult";
			hints[scope] = addHintCounts(hints[scope], countHintLines(text));
		}
		else if (type === "response" && event.usageReported !== false && typeof event.outputTokens === "number") { anyUsage = true; tokens += event.outputTokens; answered++; }
		else if (type === "run_end") { out.ended = true; if (typeof event.modelCalls === "number") out.summaryRequests = event.modelCalls; if (event.features && typeof event.features === "object") out.features = event.features as TraceLedger["features"]; }
	}
	out.requests = requests.size;
	out.hints = hints;
	if (anyUsage) out.outputTokens = tokens;
	out.usageComplete = requests.size > 0 && answered >= requests.size;
	if (!out.ended) {
		const summary = readJson(path.join(dir, "summary.json"));
		if (typeof summary?.modelCalls === "number" && summary.running !== true) { out.ended = true; out.summaryRequests = summary.modelCalls; }
	}
	if (out.duplicateEvents) out.flags.push(`${out.duplicateEvents} duplicate event(s) ignored`);
	if (unparsable) out.flags.push(`${unparsable} unreadable trace line(s)`);
	if (!out.ended) out.flags.push("no run_end or summary (aborted, timed out or killed)");
	if (out.summaryRequests !== null && out.summaryRequests !== out.requests) out.flags.push(`summary says ${out.summaryRequests} request(s), trace has ${out.requests}`);
	return out;
}

function readJson(file: string): Record<string, unknown> | undefined {
	try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; }
}

export interface RequestAttempt { id?: string; traceDir?: string; modelCalls?: number }

export interface RequestTotal {
	/** Sum over attempts whose count is known. */
	total: number;
	/** True when any attempt's count is unknown, so total is a lower bound. */
	incomplete: boolean;
	outputTokens: number | null;
	flags: string[];
	attempts: { id?: string; requests: number | null; source: "trace" | "state" | "unknown"; ended: boolean }[];
}

/** One count per attempt: the trace if there is one, else the count saved with the attempt, else unknown. Never guessed. */
export function totalRequests(attempts: readonly RequestAttempt[]): RequestTotal {
	const result: RequestTotal = { total: 0, incomplete: false, outputTokens: null, flags: [], attempts: [] };
	attempts.forEach((attempt, index) => {
		const id = attempt.id ?? String(index + 1);
		const ledger = readTraceLedger(attempt.traceDir);
		let requests: number | null = null, source: RequestTotal["attempts"][number]["source"] = "unknown";
		if (ledger.exists) { requests = ledger.requests; source = "trace"; }
		else if (typeof attempt.modelCalls === "number") { requests = attempt.modelCalls; source = "state"; }
		if (requests === null) { result.incomplete = true; result.flags.push(`${id}: request count unknown (${ledger.flags.join(", ")})`); }
		else result.total += requests;
		if (ledger.exists) for (const flag of ledger.flags) result.flags.push(`${id}: ${flag}`);
		if (ledger.outputTokens !== null) result.outputTokens = (result.outputTokens ?? 0) + ledger.outputTokens;
		if (ledger.exists && !ledger.usageComplete && ledger.requests) result.flags.push(`${id}: usage missing for some requests (unknown, not zero)`);
		result.attempts.push({ id: attempt.id, requests, source, ended: ledger.ended });
	});
	return result;
}
