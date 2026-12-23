import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { readReply, replyTokenLimit, toChatMessages, type ServerConfig } from "./model.ts";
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
function shortenToolResults(messages: AgentMessage[], systemPrompt: string, limit: number, estimate: (list: AgentMessage[], systemPrompt: string) => number = estimateMessagesTokens): AgentMessage[] {
	if (estimate(messages, systemPrompt) <= limit) return messages;
	const longest = Math.max(0, ...messages.map((message) => resultText(message).length));
	if (longest <= MIN_RESULT_CHARS) return messages;
	const apply = (cap: number) => messages.map((message) => shortenResult(message, cap));
	let low = MIN_RESULT_CHARS;
	let high = longest;
	while (high - low > 64) {
		const mid = Math.floor((low + high) / 2);
		if (estimate(apply(mid), systemPrompt) <= limit) low = mid;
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

// RV3: trim by need, not age. Nothing is cut while the request fits; then old results are shortened, then whole old
// call/result groups dropped, while the current request, the recent tail, the newest failing check and the current view of
// each file being edited stay.

/** The prompt may use the window minus the reply and a 5% margin: the server silently cuts a longer prompt. */
export function promptLimit(contextTokens: number, replyTokens: number): number {
	return Math.max(1, Math.floor(contextTokens - replyTokens - contextTokens * 0.05));
}

/** promptLimit for a server: its reply cap (at most half the window), or a quarter of the window up to 8192 when unset. */
export function serverPromptLimit(server: ServerConfig): number {
	const budget = server.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
	const reply = replyTokenLimit(server);
	return promptLimit(budget, typeof reply === "number" && reply > 0 ? Math.min(reply, Math.floor(budget / 2)) : Math.min(8192, Math.floor(budget / 4)));
}

type CharCounts = { ascii: number; nonAscii: number };
const countCache = new WeakMap<AgentMessage, CharCounts>();
function countText(text: string): CharCounts {
	let nonAscii = 0;
	for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7f) nonAscii++;
	return { ascii: text.length - nonAscii, nonAscii };
}
/** The characters a message adds to the request as the model reads it (rendered @tool and @result text, and the blank
 * line that joins it to the message before). */
function sentCounts(message: AgentMessage): CharCounts {
	let counts = countCache.get(message);
	if (!counts) {
		counts = countText(toChatMessages([message] as never[]).map((m) => m.content).join("\n\n"));
		counts.ascii += 2;
		countCache.set(message, counts);
	}
	return counts;
}

/** The low end of the calibrated range. Text added since the last reported request has not been
 * measured, and code tokenizes denser than the prose that dominates a prompt (replay: about 2.8 for read_file output against
 * 3.8 for the system prompt), so it is counted at the safe end. */
const MIN_CHARS_PER_TOKEN = 2.5;
const MAX_CHARS_PER_TOKEN = 4;

/** Token estimate for one session's requests. Japanese and other non-ASCII text count one token a character. ASCII uses 3
 * characters a token until the server reports a request's prompt tokens; then the text that request carried uses the ratio
 * that report implies (clamped to 2.5–4.0), and text it did not carry counts at 2.5. */
export class ContextMeter {
	charsPerToken = CHARS_PER_TOKEN;
	calibrated = false;
	private last?: CharCounts;
	private measured = new WeakSet<AgentMessage>();
	private measuredPrompt = "";
	private sending = new WeakSet<AgentMessage>();
	private sendingPrompt = "";
	private ratioFor(isMeasured: boolean): number {
		return this.calibrated && !isMeasured ? Math.min(this.charsPerToken, MIN_CHARS_PER_TOKEN) : this.charsPerToken;
	}
	messageTokens(message: AgentMessage): number {
		const c = sentCounts(message);
		return c.nonAscii + c.ascii / this.ratioFor(this.measured.has(message));
	}
	promptTokens(systemPrompt: string): number {
		const c = countText(systemPrompt);
		return c.nonAscii + c.ascii / this.ratioFor(systemPrompt === this.measuredPrompt);
	}
	estimate(messages: readonly AgentMessage[], systemPrompt = ""): number {
		let tokens = this.promptTokens(systemPrompt);
		// A given systemPrompt replaces the messages' own system message when sent; count it once.
		for (const m of messages) if (!(systemPrompt && m.role === "system")) tokens += this.messageTokens(m);
		return Math.ceil(tokens);
	}
	/** The request about to be sent, so the next usage report can be matched to it. */
	noteSent(messages: readonly AgentMessage[], systemPrompt = ""): void {
		const total = countText(systemPrompt);
		for (const m of messages) {
			if (systemPrompt && m.role === "system") continue;
			const c = sentCounts(m);
			total.ascii += c.ascii;
			total.nonAscii += c.nonAscii;
		}
		this.last = total;
		this.sending = new WeakSet(messages);
		this.sendingPrompt = systemPrompt;
	}
	/** The prompt tokens the server reported for the last request sent; 0 or missing (no usage reported) keeps the estimate. */
	noteReported(promptTokens: number | undefined): void {
		if (!this.last || !promptTokens || promptTokens <= 0) return;
		const asciiTokens = promptTokens - this.last.nonAscii;
		if (asciiTokens <= 0 || this.last.ascii <= 0) return;
		this.charsPerToken = Math.min(MAX_CHARS_PER_TOKEN, Math.max(MIN_CHARS_PER_TOKEN, this.last.ascii / asciiTokens));
		this.calibrated = true;
		this.measured = this.sending;
		this.measuredPrompt = this.sendingPrompt;
	}
}

export interface LimitOptions {
	/** Prompt tokens allowed (promptLimit). */
	limit: number;
	systemPrompt?: string;
	/** The current request, which must survive. */
	keep?: readonly AgentMessage[];
	meter?: ContextMeter;
	/** Japanese for the note that ends a shortened result. */
	ja?: boolean;
}
export interface LimitResult {
	messages: AgentMessage[];
	/** Every message sent unchanged. */
	whole: boolean;
	shortened: number;
	dropped: number;
	estimate: number;
}

const CHECK_RESULT_TOOLS = new Set(["compile", "run_sim", "cocotb_sim", "rtl_lint", "vivado_build", "vivado_job", "run_python", "run_shell"]);
const FILE_EDIT_TOOLS = new Set(["write_file", "edit_text", "replace_lines", "tb_checks"]);
const SHORT_RESULT_CHARS = 600;
export const TRIMMED_NOTE_EN = "(output trimmed to fit the context; call the tool again to see all of it)";
export const TRIMMED_NOTE_JA = "（コンテキストに収めるため出力を省略しました。全体を見るにはツールをもう一度呼んでください）";
const LICENCE_RE = /copyright|licen[cs]e|spdx/i;

/** Drops a leading licence comment (after an optional header line and read_file line numbers): it costs room and says nothing. */
function withoutLicence(text: string): string {
	const lines = text.split("\n");
	const body = (l: string) => l.replace(/^\s*\d+\| ?/, "");
	const comment = (l: string) => /^\s*(?:\/\/|#|--|;|\/\*|\*|\*\/)/.test(body(l)) || body(l).trim() === "";
	for (const start of [0, 1]) {
		let end = start;
		while (end < lines.length && comment(lines[end]!)) end++;
		if (end > start && LICENCE_RE.test(lines.slice(start, end).join("\n"))) return [...lines.slice(0, start), ...lines.slice(end)].join("\n");
	}
	return text;
}

function trimResult(message: AgentMessage, ja: boolean): AgentMessage {
	const text = withoutLicence(resultText(message));
	const note = ja ? TRIMMED_NOTE_JA : TRIMMED_NOTE_EN;
	const cut = text.slice(0, SHORT_RESULT_CHARS);
	const head = cut.length < text.length && cut.lastIndexOf("\n") > SHORT_RESULT_CHARS / 2 ? cut.slice(0, cut.lastIndexOf("\n")) : cut;
	return { ...message, content: [{ type: "text" as const, text: `${head}\n${note}` }, ...(message as { content: { type: string }[] }).content.filter((block) => block.type !== "text")] } as AgentMessage;
}

function callOf(messages: readonly AgentMessage[], resultIndex: number): { name: string; args: Record<string, unknown>; index: number } | undefined {
	for (let i = resultIndex - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "toolResult") continue;
		if (m.role !== "assistant" || !Array.isArray(m.content)) return undefined;
		const call = m.content.find((b) => b.type === "toolCall");
		return call && call.type === "toolCall" ? { name: call.name, args: call.arguments ?? {}, index: i } : undefined;
	}
	return undefined;
}

/** The messages that hold the current text of each file edited since the current request, and of each file the newest
 * failing check ran: its newest full view and every later successful edit. Each file's set, most recently used first. */
function fileViews(messages: readonly AgentMessage[], since: number, checked: { files: string[]; at: number } | undefined): Set<number>[] {
	const lastEdit = new Map<string, number>();
	for (const file of checked?.files ?? []) lastEdit.set(file.split("\\").join("/"), checked!.at);
	for (let i = since + 1; i < messages.length; i++) {
		const m = messages[i]!;
		if (m.role !== "toolResult" || m.isError) continue;
		const call = callOf(messages, i);
		const created = m.toolName === "tb_skeleton" ? /^Created (\S+)/.exec(resultText(m))?.[1] : undefined;
		const file = created ?? (call && FILE_EDIT_TOOLS.has(call.name) && typeof call.args.path === "string" ? call.args.path : undefined);
		if (file) {
			const key = file.split("\\").join("/");
			lastEdit.set(key, Math.max(i, lastEdit.get(key) ?? -1));
		}
	}
	const sets: { at: number; set: Set<number> }[] = [];
	for (const [file, at] of lastEdit) {
		let view = -1;
		const edits: number[] = [];
		for (let i = messages.length - 1; i >= 0 && view < 0; i--) {
			const m = messages[i]!;
			if (m.role !== "toolResult" || m.isError) continue;
			const call = callOf(messages, i);
			const path = typeof call?.args.path === "string" ? call.args.path.split("\\").join("/") : undefined;
			const full = m.toolName === "read_file" && new RegExp(`^${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, lines 1-(\\d+) of \\1\\n`).test(resultText(m));
			if (full || (m.toolName === "write_file" && path === file)) view = i;
			else if (path === file && FILE_EDIT_TOOLS.has(m.toolName)) edits.push(i);
		}
		if (view < 0) continue;
		const set = new Set<number>();
		for (const i of [view, ...edits]) {
			set.add(i);
			const call = callOf(messages, i);
			if (call) set.add(call.index);
		}
		sets.push({ at, set });
	}
	return sets.sort((a, b) => b.at - a.at).map((x) => x.set);
}

/** RV3: fit a request into the prompt limit by need. Sent unchanged when it fits; otherwise old tool results are shortened
 * oldest first, then whole old call/result groups dropped oldest first (a pair is never split). Protected: the system
 * prompt, the first and the current request, the last four messages, the newest failing check, and the current view of
 * each file edited in this request (at most half the limit; the least recently edited file is released first). If the
 * protected messages alone are too long, the longest results share one cap. The caller compacts if it is still over. */
export function fitToLimit(messages: AgentMessage[], options: LimitOptions): LimitResult {
	const meter = options.meter ?? new ContextMeter();
	const systemPrompt = options.systemPrompt ?? "";
	const limit = options.limit;
	const estimate = (list: readonly AgentMessage[]) => meter.estimate(list, systemPrompt);
	const first = estimate(messages);
	if (first <= limit) return { messages, whole: true, shortened: 0, dropped: 0, estimate: first };

	const firstUser = messages.findIndex((m) => m.role === "user");
	// A loop, not findLastIndex: the web build compiles this file for an older library target.
	let current = -1;
	for (let i = messages.length - 1; i >= 0 && options.keep?.length; i--) if (options.keep.includes(messages[i]!)) { current = i; break; }
	const since = current >= 0 ? current : firstUser;
	const guarded = new Set<number>();
	messages.forEach((m, i) => { if (m.role === "system" || i === firstUser || i === current || i >= messages.length - 4) guarded.add(i); });
	let checked: { files: string[]; at: number } | undefined;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "toolResult" && m.isError && CHECK_RESULT_TOOLS.has(m.toolName)) {
			guarded.add(i);
			const call = callOf(messages, i);
			if (call) {
				guarded.add(call.index);
				// The files it ran (a files list or one path) keep their current text too: the next step reads them.
				const named = [call.args.files, call.args.path, call.args.top].filter((v): v is string => typeof v === "string").join(" ");
				checked = { files: named.split(/[\s,]+/).filter((p) => /\.[A-Za-z0-9]+$/.test(p)), at: i };
			}
			break;
		}
	}
	// Files being edited keep their current text, within half the limit, most recently edited first.
	let fileTokens = 0;
	for (const set of fileViews(messages, since, checked)) {
		const extra = [...set].filter((i) => !guarded.has(i));
		const cost = extra.reduce((sum, i) => sum + meter.messageTokens(messages[i]!), 0);
		if (fileTokens + cost > limit / 2) continue;
		fileTokens += cost;
		for (const i of extra) guarded.add(i);
	}

	const working = [...messages];
	const tokens = working.map((m) => (systemPrompt && m.role === "system" ? 0 : meter.messageTokens(m)));
	const fixed = meter.promptTokens(systemPrompt);
	const total = () => Math.ceil(fixed + tokens.reduce((sum, t) => sum + t, 0));
	const dropped = new Set<number>();
	let shortened = 0;
	const ja = options.ja === true;
	for (let i = 0; i < working.length && total() > limit; i++) {
		if (guarded.has(i)) continue;
		const m = working[i]!;
		if (m.role === "toolResult" && resultText(m).length > SHORT_RESULT_CHARS + 200) {
			working[i] = trimResult(m, ja);
		} else if (m.role === "assistant" && Array.isArray(m.content) && m.content.some((b) => b.type === "toolCall" && typeof b.arguments?.content === "string" && b.arguments.content.length > 400)) {
			working[i] = { ...m, content: m.content.map((b) => b.type === "toolCall" && typeof b.arguments?.content === "string" && b.arguments.content.length > 400 ? { ...b, arguments: { ...b.arguments, content: OMITTED_FILE_CONTENT } } : b) } as AgentMessage;
		} else continue;
		tokens[i] = meter.messageTokens(working[i]!);
		shortened++;
	}
	if (total() > limit) {
		for (const group of messageGroups(working)) {
			if (total() <= limit) break;
			if (group.some((i) => guarded.has(i))) continue;
			for (const i of group) {
				dropped.add(i);
				tokens[i] = 0;
			}
		}
	}
	let sent = dropped.size ? working.filter((_, i) => !dropped.has(i)) : working;
	if (estimate(sent) > limit) sent = shortenToolResults(sent, systemPrompt, limit, (list, prompt) => meter.estimate(list, prompt));
	return { messages: sent, whole: false, shortened, dropped: dropped.size, estimate: estimate(sent) };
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
