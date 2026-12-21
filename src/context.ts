import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { readReply, toChatMessages, type ServerConfig } from "./model.ts";
import type { SessionEvent } from "./shared/api.ts";
import { OMITTED_FILE_CONTENT } from "./omitted-content.ts";

export const DEFAULT_CONTEXT_TOKENS = 32768;
/** Characters per token. Code measured about 3.3 on Gemma 4 E4B, where 4 undercounted it and the summary overflowed; 3 errs on the safe side. */
export const CHARS_PER_TOKEN = 3;

export const COMPACT_PROMPT =
	"Summarize the earlier conversation in at most 300 words. Start with \"Summary of earlier work:\" and use these four headings: goal, decisions, files changed, open problems.";

export const SESSION_SUMMARY_PROMPT =
	"Summarize the earlier session in at most 1500 characters. Use these four headings: what was asked, what was decided, which files changed, and the final result.";

export interface TrimOptions {
	keepRecent?: number;
	maxOldResultChars?: number;
}

export interface FitOptions {
	budget?: number;
	systemPrompt?: string;
	/** Messages that must survive besides the system prompt, the first request and the recent tail: a session's current request. */
	keep?: readonly AgentMessage[];
}

export function estimateTokens(text: string): number {
	return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function messageChars(message: AgentMessage): number {
	if (typeof message.content === "string") return message.content.length;
	if (!Array.isArray(message.content)) return 0;
	let total = 0;
	for (const block of message.content) {
		if (block.type === "text") total += block.text.length;
		else if (block.type === "toolCall") total += block.name.length + JSON.stringify(block.arguments ?? {}).length;
	}
	return total;
}

export function estimateMessagesTokens(messages: readonly AgentMessage[], systemPrompt = ""): number {
	let chars = systemPrompt.length;
	// A given systemPrompt replaces the messages' own system message when sent; count it once.
	for (const message of messages) if (!(systemPrompt && message.role === "system")) chars += messageChars(message);
	return Math.ceil(chars / CHARS_PER_TOKEN);
}

export function trimContext(messages: AgentMessage[], options: TrimOptions = {}): AgentMessage[] {
	const end = messages.length - Math.max(0, options.keepRecent ?? 6);
	const firstUser = messages.findIndex((message) => message.role === "user");
	return messages.map((message, index) => {
		if (index >= end || index === firstUser) return message;
		if (message.role === "toolResult") {
			const text = message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
			if (text.length <= (options.maxOldResultChars ?? 300)) return message;
			const content = [
				{ type: "text" as const, text: `${text.split(/\r?\n/).slice(0, 3).join("\n")}\n(older output trimmed)` },
				...message.content.filter((block) => block.type !== "text"),
			];
			return { ...message, content };
		}
		if (message.role === "assistant") {
			let changed = false;
			const content = message.content.map((block) => {
				if (block.type !== "toolCall" || typeof block.arguments.content !== "string" || block.arguments.content.length <= 400) return block;
				changed = true;
				return { ...block, arguments: { ...block.arguments, content: OMITTED_FILE_CONTENT } };
			});
			return changed ? { ...message, content } : message;
		}
		return message;
	});
}

function isProtected(message: AgentMessage, index: number, firstUser: number, recentStart: number, keep: readonly AgentMessage[] = []): boolean {
	return message.role === "system" || index === firstUser || index >= recentStart || keep.includes(message);
}

function messageGroups(messages: readonly AgentMessage[]): number[][] {
	const groups: number[][] = [];
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role === "assistant" && Array.isArray(message.content) && message.content.some((b) => b.type === "toolCall")) {
			const group = [i];
			while (i + 1 < messages.length && messages[i + 1]!.role === "toolResult") {
				group.push(++i);
			}
			groups.push(group);
		} else {
			groups.push([i]);
		}
	}
	return groups;
}

const SHORTENED_NOTE = "(output shortened to fit the context window)";
const MIN_RESULT_CHARS = 1500;

function resultText(message: AgentMessage): string {
	return message.role === "toolResult" ? message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n") : "";
}

function shortenResult(message: AgentMessage, cap: number): AgentMessage {
	if (message.role !== "toolResult") return message;
	const text = resultText(message);
	if (text.length <= cap) return message;
	const newline = text.indexOf("\n");
	const head = newline >= 0 && newline < 200 ? text.slice(0, newline + 1) : "";
	const keep = Math.max(0, cap - head.length - SHORTENED_NOTE.length - 1);
	return { ...message, content: [{ type: "text" as const, text: `${head}${SHORTENED_NOTE}\n${text.slice(-keep)}` }, ...message.content.filter((block) => block.type !== "text")] };
}

/** Last resort when protected messages alone overflow: cut the largest tool results to one shared cap, keeping each first line and its end. */
function shortenToolResults(messages: AgentMessage[], systemPrompt: string, limit: number): AgentMessage[] {
	if (estimateMessagesTokens(messages, systemPrompt) <= limit) return messages;
	const longest = Math.max(0, ...messages.map((message) => resultText(message).length));
	if (longest <= MIN_RESULT_CHARS) return messages;
	const apply = (cap: number) => messages.map((message) => shortenResult(message, cap));
	let low = MIN_RESULT_CHARS;
	let high = longest;
	while (high - low > 64) {
		const mid = Math.floor((low + high) / 2);
		if (estimateMessagesTokens(apply(mid), systemPrompt) <= limit) low = mid;
		else high = mid;
	}
	return apply(low);
}

export function fitContext(messages: AgentMessage[], options: FitOptions = {}): AgentMessage[] {
	const budget = options.budget ?? DEFAULT_CONTEXT_TOKENS;
	const limit = Math.floor(budget * 0.7);
	const systemPrompt = options.systemPrompt ?? "";
	if (estimateMessagesTokens(messages, systemPrompt) <= limit) return messages;

	let working = trimContext(messages, { keepRecent: 4 });
	if (estimateMessagesTokens(working, systemPrompt) <= limit) return working;

	const firstUser = working.findIndex((message) => message.role === "user");
	const recentStart = Math.max(0, working.length - 4);
	const dropped = new Set<number>();
	let currentChars = systemPrompt.length + working.reduce((sum, m) => sum + messageChars(m), 0);

	for (const group of messageGroups(working)) {
		if (Math.ceil(currentChars / CHARS_PER_TOKEN) <= limit) break;
		if (group.some((index) => isProtected(working[index]!, index, firstUser, recentStart, options.keep))) continue;
		for (const index of group) {
			dropped.add(index);
			currentChars -= messageChars(working[index]!);
		}
	}
	const fitted = dropped.size === 0 ? working : working.filter((_, index) => !dropped.has(index));
	return shortenToolResults(fitted, systemPrompt, limit);
}

export type Summarizer = (messages: readonly AgentMessage[]) => Promise<string>;

export interface CompactOptions extends FitOptions {
	summarizer: Summarizer;
	force?: boolean;
	/** Trim without calling the summarizer (used to pause retries after a failed summary). */
	skipSummary?: boolean;
}

export interface CompactResult {
	messages: AgentMessage[];
	compacted: boolean;
	failed?: boolean;
	/** Why the summary call failed, for the trace and the note's details. */
	error?: string;
	beforeTokens: number;
	afterTokens: number;
	summaryMessage?: AgentMessage;
	tailStart?: number;
}

export function createSummarizer(server: ServerConfig, fetchFn: typeof fetch = fetch): Summarizer {
	return async (messages) => {
		const chat = toChatMessages([...messages] as never[]);
		const full = chat.map((m) => `${m.role}: ${m.content}`).join("\n\n");
		// The request must fit the server's window with room for the reply; keep the most recent part.
		const maxChars = Math.floor((server.contextTokens ?? DEFAULT_CONTEXT_TOKENS) * 0.6) * CHARS_PER_TOKEN - COMPACT_PROMPT.length;
		const transcript = full.length > maxChars ? `(earlier part omitted)\n${full.slice(-(maxChars - 30))}` : full;
		const response = await fetchFn(`${server.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
			method: "POST",
			// A hung server or a long reasoning reply must not stall the session; the caller falls back to trimming.
			signal: AbortSignal.timeout((server.seconds ?? 120) * 1000),
			headers: {
				"content-type": "application/json",
				...(server.apiKey ? { authorization: `Bearer ${server.apiKey}` } : {}),
			},
			body: JSON.stringify({
				...server.extra,
				model: server.model,
				stream: false,
				...(server.temperature !== undefined ? { temperature: server.temperature } : {}),
				messages: [
					{ role: "system", content: COMPACT_PROMPT },
					{ role: "user", content: transcript },
				],
			}),
		});
		if (!response.ok) throw new Error(`Model server answered ${response.status}: ${(await response.text().catch(() => "")).slice(0, 300)}`);
		const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
		// Qwen-style models put their reasoning in a leading <think> block; it does not belong in the summary.
		const text = (data.choices?.[0]?.message?.content ?? "").replace(/^\s*<think>[\s\S]*?<\/think>/, "").trim();
		if (!text) throw new Error("Summary response was empty.");
		return text;
	};
}

export function formatSessionTranscript(events: readonly SessionEvent[], maxChars = 24000): string {
	const lines: string[] = [];
	const changed = new Set<string>();
	for (const event of events) {
		if (event.type === "user" && event.text.trim()) lines.push(`User: ${event.text.trim()}`);
		else if (event.type === "agent" && event.text.trim()) lines.push(`Agent: ${event.text.trim()}`);
		else if (event.type === "file") changed.add(event.path);
	}
	if (changed.size > 0) lines.push(`Changed files: ${[...changed].join(", ")}`);
	const full = lines.join("\n\n");
	return full.length <= maxChars ? full : full.slice(-maxChars);
}

export async function summarizeSessionTranscript(
	server: ServerConfig,
	transcript: string,
	fetchFn: typeof fetch = fetch,
): Promise<string> {
	const response = await fetchFn(`${server.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
		method: "POST",
		signal: AbortSignal.timeout((server.seconds ?? 120) * 1000),
		headers: {
			"content-type": "application/json",
			...(server.apiKey ? { authorization: `Bearer ${server.apiKey}` } : {}),
		},
		body: JSON.stringify({
			...server.extra,
			model: server.model,
			stream: false,
			...(server.temperature !== undefined ? { temperature: server.temperature } : {}),
			messages: [
				{ role: "system", content: SESSION_SUMMARY_PROMPT },
				{ role: "user", content: transcript },
			],
		}),
	});
	if (!response.ok) throw new Error(`Model server answered ${response.status}: ${(await response.text().catch(() => "")).slice(0, 300)}`);
	const reply = await readReply(response);
	const text = reply.text.trim();
	if (!text) throw new Error("Summary response was empty.");
	return text;
}

export async function compactContext(messages: AgentMessage[], options: CompactOptions): Promise<CompactResult> {
	const budget = options.budget ?? DEFAULT_CONTEXT_TOKENS;
	const systemPrompt = options.systemPrompt ?? "";
	const trimmed = trimContext(messages, { keepRecent: 4 });
	const beforeTokens = estimateMessagesTokens(trimmed, systemPrompt);
	const threshold = Math.floor(budget * 0.85);

	if (!options.force && beforeTokens <= threshold) {
		const fitted = fitContext(trimmed, { budget, systemPrompt, keep: options.keep });
		return { messages: fitted, compacted: false, beforeTokens, afterTokens: estimateMessagesTokens(fitted, systemPrompt) };
	}

	const firstUser = trimmed.findIndex((message) => message.role === "user");
	const recentStart = Math.max(0, trimmed.length - 4);
	const middleSet = new Set<number>();
	for (const group of messageGroups(trimmed)) {
		if (group.some((index) => isProtected(trimmed[index]!, index, firstUser, recentStart, options.keep))) continue;
		for (const index of group) middleSet.add(index);
	}

	if (middleSet.size === 0) {
		const fitted = fitContext(trimmed, { budget, systemPrompt, keep: options.keep });
		return { messages: fitted, compacted: false, beforeTokens, afterTokens: estimateMessagesTokens(fitted, systemPrompt) };
	}

	const middle = trimmed.filter((_, index) => middleSet.has(index));
	// A 300-word summary cannot save much when nearly all the conversation (system prompt aside) sits in protected messages; trim instead of paying for a model call.
	if (options.skipSummary || (!options.force && estimateMessagesTokens(middle) < estimateMessagesTokens(trimmed) * 0.15)) {
		const fitted = fitContext(trimmed, { budget, systemPrompt, keep: options.keep });
		return { messages: fitted, compacted: false, beforeTokens, afterTokens: estimateMessagesTokens(fitted, systemPrompt) };
	}
	try {
		const raw = (await options.summarizer(middle)).trim();
		if (!raw) throw new Error("Summary response was empty.");
		const summaryText = raw.startsWith("Summary of earlier work:") ? raw : `Summary of earlier work:\n${raw}`;
		const summaryMessage = { role: "user", content: summaryText, timestamp: Date.now() } as AgentMessage;
		const firstDropped = Math.min(...middleSet);
		const compacted: AgentMessage[] = [];
		let inserted = false;
		let tailStart = trimmed.length;
		for (let i = 0; i < trimmed.length; i++) {
			if (middleSet.has(i)) {
				if (!inserted && i >= firstDropped) {
					compacted.push(summaryMessage);
					inserted = true;
				}
				continue;
			}
			if (i > firstDropped && i >= recentStart && tailStart === trimmed.length) tailStart = i;
			compacted.push(trimmed[i]!);
		}
		if (!inserted) compacted.push(summaryMessage);
		const fitted = shortenToolResults(compacted, systemPrompt, Math.floor(budget * 0.7));
		return {
			messages: fitted,
			compacted: true,
			beforeTokens,
			afterTokens: estimateMessagesTokens(fitted, systemPrompt),
			summaryMessage,
			tailStart,
		};
	} catch (error) {
		const fallback = fitContext(trimmed, { budget, systemPrompt, keep: options.keep });
		return {
			messages: fallback,
			compacted: false,
			failed: true,
			error: error instanceof Error ? error.message : String(error),
			beforeTokens,
			afterTokens: estimateMessagesTokens(fallback, systemPrompt),
		};
	}
}
