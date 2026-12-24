/**
 * Talks to an OpenAI-compatible server (LM Studio, Ollama) with plain chat
 * messages. No tool schema is sent: tools are described in the system prompt
 * and the model's tool call is read from its text (see protocol.ts). This is
 * the only place that knows both the wire format and the text protocol.
 */
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Message, Model, TextContent, ThinkingContent, ToolCall, Usage } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { recoverNativeCall } from "./native-calls.ts";
import { longFetch } from "./long-fetch.ts";
import { estimateTokens } from "./context.ts";
import { CUT_OFF_SUFFIX, EMPTY_AT_LIMIT_PROBLEM, EMPTY_AT_LIMIT_RAW, EMPTY_REPLY_PROBLEM, INVALID_CALL, parseReply, renderCall, renderResult } from "./protocol.ts";
import { probeSpeculativeDecoding } from "./speculative.ts";
import type { ParsedCall, ToolHelp, TraceWriter } from "./types.ts";

export interface ServerConfig {
	baseUrl: string;
	model: string;
	/** Optional draft model id for LM Studio speculative decoding. */
	draftModel?: string;
	/** Explicit LM Studio flag; when omitted, detected conservatively from baseUrl. */
	lmStudio?: boolean;
	/** Left unset unless configured, so the server's own default applies. */
	temperature?: number;
	apiKey?: string;
	seconds?: number;
	maxTokens?: number;
	contextTokens?: number;
	/** Extra fields added to every chat request, for server-specific settings such as reasoning_effort. */
	extra?: Record<string, unknown>;
	/** Per-model budget multiplier; applied to workflow and factory limits. */
	timeScale?: number;
	/** Explicitly disable Ollama-style reasoning when supported. */
	think?: boolean;
	/** Send the tool list natively. When omitted, only a gpt-oss model id does; false turns it off. */
	nativeTools?: boolean;
}

export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

export interface StreamFnOptions {
	server: ServerConfig;
	serverId?: string;
	speculativeDecoding?: boolean;
	onSpeculativeStatus?: (status: { active: boolean; draftModel?: string; statusLine?: string }) => void;
	/** Optional dynamic server getter, used when a run escalates to another server mid-flight. */
	getServer?: () => ServerConfig;
	tools: ToolHelp[];
	trace: TraceWriter;
	/** Injected in tests. */
	fetchFn?: typeof fetch;
	/** Called once per request, right after its trace event is written and before it is sent. */
	onSend?: (request: number) => void;
	/** Called with each piece of the reply as it arrives, for live display. */
	onDelta?: DeltaListener;
}

export type DeltaListener = (kind: "thinking" | "text", delta: string) => void;

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

/**
 * The reply cap sent as max_tokens. Only an explicit setting is sent, since a small cap cost accuracy on Gemma.
 * The exception is local Ollama (loopback, port 11434): its gemma4 parser buffers everything after a started
 * native tool call, so a runaway call never ends and nothing streams. A generous cap makes Ollama answer with a
 * parse error, which the bounded native_tool_parse retry handles.
 */
export const LOCAL_OLLAMA_REPLY_CAP = 4096;

/** Verilog sized/based literals, hex and decimal numbers: masked to compare step shapes, parsed to compare values. */
const NUMBER = /\d*'[sS]?[bBoOdDhH][0-9a-fA-F_xXzZ?]+|\b0[xX][0-9a-fA-F_]+|\d+/g;

const BASED = /^\d*'[sS]?([bBoOdDhH])([0-9a-fA-F_]+)$/;
const RADIX = { b: 2, o: 8, d: 10, h: 16 } as const;

/** A based literal whose digits its base cannot hold: 5'b22, a decimal the model wrote with a binary prefix. */
function misbased(token: string): boolean {
	const based = BASED.exec(token);
	if (!based) return false;
	const radix = RADIX[based[1]!.toLowerCase() as keyof typeof RADIX];
	return !new RegExp(`^[0-${Math.min(radix, 10) - 1}_${radix > 10 ? "a-fA-F" : ""}]+$`).test(based[2]!);
}

/** A number token's value; asDecimal reads a based literal's digits as decimal (its column holds a misbased literal). */
function numberValue(token: string, asDecimal = false): number {
	const based = BASED.exec(token);
	if (based) {
		const digits = based[2]!.replace(/_/g, "");
		if (asDecimal) return /^\d+$/.test(digits) ? Number(digits) : NaN;
		return parseInt(digits, RADIX[based[1]!.toLowerCase() as keyof typeof RADIX]);
	}
	if (/^0[xX]/.test(token)) return parseInt(token.slice(2).replace(/_/g, ""), 16);
	return /^\d+$/.test(token) ? Number(token) : NaN;
}

/** A power of two above every value involved: the size of the range a wrapped count went round. */
function wrapsTo(gap: number, top: number): boolean {
	return gap > top && gap >= 2 && (gap & (gap - 1)) === 0;
}

/**
 * How many of a run's last repetitions move every number position by one constant step (a count, or no change at all).
 * Counted from the end, so a few different opening cases before a runaway do not hide it. A count may wrap round a power
 * of two (31, then 0 for a 5-bit value), but only now and then: a value that "wraps" at most steps is data, not a count.
 */
function arithmeticTail(lines: string[], start: number, period: number, times: number): number {
	if (times < 2) return times;
	const tokens = Array.from({ length: times }, (_, k) => lines.slice(start + k * period, start + (k + 1) * period).flatMap((line) => line.match(NUMBER) ?? []));
	const decimal = tokens[0]!.map((_, c) => tokens.some((row) => misbased(row[c] ?? "")));
	const rows = tokens.map((row) => row.map((token, c) => numberValue(token, decimal[c])));
	const last = rows[times - 1]!, before = rows[times - 2]!;
	const delta = last.map((value, c) => value - before[c]!);
	const tail = (wrap: boolean) => {
		let k = times - 2, wraps = 0;
		for (; k > 0; k--) {
			let ok = true;
			for (let c = 0; c < delta.length && ok; c++) {
				const prev = rows[k - 1]![c]!, value = rows[k]![c]!, d = delta[c]!;
				if (value - prev === d) continue;
				if (wrap && d !== 0 && wrapsTo(prev + d - value, Math.max(prev, value))) wraps++;
				else ok = false;
			}
			if (!ok) break;
		}
		return { steps: times - k, wraps };
	};
	const wrapped = tail(true);
	return wrapped.wraps * 4 <= wrapped.steps ? wrapped.steps : tail(false).steps;
}

/**
 * RFSoC board t03 c7880aa4-s2: a cut-off call whose text repeats one short step many times (d = 5, 6, ... 107) is a runaway
 * count, not a long file; asking only for "less text" brought the same count back. Steps compare with numbers masked.
 * A run whose values do not move by a constant step (a lookup table, a ROM, generated coefficients) is data, never a
 * runaway: only exact repeats and plain counts are named.
 */
export function repeatedStep(text: string): { lines: number; times: number; counting: boolean } | undefined {
	const body = text.slice(text.lastIndexOf("@tool"));
	const lines = body.split("\n").slice(1).map((line) => line.trim()).filter((line) => line && line !== "---" && !/^\w+:\s/.test(line));
	const shape = lines.map((line) => line.replace(NUMBER, "#"));
	let best: { lines: number; times: number; counting: boolean } | undefined;
	// Up to 12 lines per step: a runaway can cycle through several cases (t03 c7880aa4-s2 repeated a 10-line cycle).
	for (let period = 1; period <= 12; period++) {
		for (let start = 0; start + period < shape.length; ) {
			let run = 0;
			while (start + run + period < shape.length && shape[start + run] === shape[start + run + period]) run++;
			const all = Math.floor(run / period) + 1;
			const times = all >= 4 ? arithmeticTail(lines, start, period, all) : 0;
			const first = start + (all - times) * period;
			const counting = times >= 2 && lines.slice(first, first + period).some((line, j) => line !== lines[first + period + j]);
			// At least 10 steps, or an exact multi-line block seen 4 times; the longest repeated text wins.
			if ((times >= 10 || (!counting && period > 1 && times >= 4)) && (!best || times * period > best.times * best.lines)) best = { lines: period, times, counting };
			start += run + 1;
		}
	}
	return best;
}

/** Data files may hold long runs of same-shaped lines on purpose. */
const DATA_FILE = /\.(?:mem|hex|coe|mif|dat|txt|csv|bin)$/i;

/**
 * A runaway inside a text call: 40 repeats of a step, 80 lines of an exact multi-line block, or 150 of a one-line counting
 * step (a lookup table can look like that). A counting multi-line block (one instance per channel) needs 40 repeats. Not for
 * plain answers or data files.
 */
export function runaway(text: string): boolean {
	const at = text.lastIndexOf("@tool");
	if (at === -1 || !/^@tool\s/m.test(text.slice(at))) return false;
	const target = /^\s*(?:path|file|out):\s*(\S+)/m.exec(text.slice(at))?.[1] ?? "";
	if (DATA_FILE.test(target)) return false;
	const step = repeatedStep(text);
	if (!step) return false;
	if (!step.counting && step.lines > 1 && step.times * step.lines >= 80) return true;
	return step.times >= (step.lines === 1 && step.counting ? 150 : 40);
}

export function cutOffProblem(call: string, text: string): string {
	const base = `Your ${call} call was cut off by the reply length limit, so it was not run.`;
	const step = repeatedStep(text);
	return step
		? step.counting
			? `${base} Its text repeats one ${step.lines}-line step ${step.times} times with a counting value. Send it again with a few different cases (at most 10 steps), each testing something else, not a count through values.`
			: `${base} Its text repeats one ${step.lines}-line step ${step.times} times. Send it again with that part written once (inside repeat (n) begin ... end if it must run many times).`
		: `${base} Send it again with less text, or split it into smaller steps.`;
}

/** REL3-A6: an error this module reports when the server itself failed (unreachable, crashed engine, 5xx), as opposed to a
 * request the server refused. Matches only the harness's own messages below, never model text. */
export function isModelServerFailure(errorMessage: string | undefined): boolean {
	return /^(?:Could not reach the model server\b|Model server reported an error:|Model server answered 5\d\d:)/.test(errorMessage ?? "");
}

/** An Ollama server, by host name or its default port. */
export function isOllamaServer(server: Pick<ServerConfig, "baseUrl" | "lmStudio">): boolean {
	// An explicit LM Studio profile is never treated as Ollama, whatever its URL says.
	if (server.lmStudio === true) return false;
	return /ollama|:11434\b/i.test(server.baseUrl.trim());
}

/**
 * Request fields that turn reasoning off for a profile with `think: false`. Ollama's OpenAI-compatible
 * endpoint ignores `think` (REL3-A6 probe: qwen3 still reasoned) and honours `reasoning_effort: "none"`,
 * so Ollama gets both. An explicit `extra.reasoning_effort` wins. Other servers keep `think: false` only.
 */
function thinkingOff(server: ServerConfig): Record<string, unknown> {
	if (server.think !== false) return {};
	return isOllamaServer(server) && server.extra?.reasoning_effort === undefined ? { think: false, reasoning_effort: "none" } : { think: false };
}
const MAX_PARSE_RETRIES = 2;
const TOOL_PARSE_ERROR = /in tool call|in call to tool|expected '[^']*' prefix/;
export function replyTokenLimit(server: ServerConfig): unknown {
	const set = server.maxTokens ?? server.extra?.max_tokens;
	if (set !== undefined) return set;
	return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):11434(\/|$)/i.test(server.baseUrl.trim()) ? LOCAL_OLLAMA_REPLY_CAP : undefined;
}

/** The model object pi wants. Only id and baseUrl matter to us. */
export function makeModel(server: ServerConfig, contextWindow = server.contextTokens ?? 65536): Model<Api> {
	return {
		id: server.model,
		name: server.model,
		api: "openai-completions",
		provider: "local",
		baseUrl: server.baseUrl,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: false,
		contextWindow,
		maxTokens: server.maxTokens ?? 8192,
	} as unknown as Model<Api>;
}

function textOf(content: string | readonly { type: string; text?: string }[]): string {
	if (typeof content === "string") return content;
	return content
		.filter((part) => part.type === "text" && typeof part.text === "string")
		.map((part) => part.text as string)
		.join("\n");
}

function toParsedCall(call: ToolCall): ParsedCall {
	const args: Record<string, string> = {};
	let body: string | undefined;
	for (const [key, value] of Object.entries(call.arguments)) {
		if (key === "content" && typeof value === "string") body = value;
		else args[key] = String(value);
	}
	return body === undefined ? { name: call.name, args } : { name: call.name, args, body };
}

/** Turns pi's transcript into plain chat messages, replaying tool calls as text. */
export function toChatMessages(messages: Message[]): ChatMessage[] {
	const out: ChatMessage[] = [];
	const push = (role: ChatMessage["role"], content: string) => {
		const last = out[out.length - 1];
		// Some chat templates (Gemma) reject two messages in a row from the same side.
		if (last && last.role === role && role !== "system") last.content += `\n\n${content}`;
		else out.push({ role, content });
	};
	for (const message of messages) {
		if (message.role === "system") {
			push("system", textOf(message.content));
		} else if (message.role === "user") {
			push("user", textOf(message.content));
		} else if (message.role === "toolResult") {
			push("user", renderResult(message.toolName, !message.isError, textOf(message.content)));
		} else {
			const parts: string[] = [];
			for (const block of message.content) {
				if (block.type === "text") {
					if (block.text.trim()) parts.push(block.text.trim());
				} else if (block.type === "toolCall") {
					const raw = block.arguments.raw;
					if (block.name === INVALID_CALL && typeof raw === "string") parts.push(raw.trim());
					else parts.push(renderCall(toParsedCall(block)));
				}
			}
			push("assistant", parts.join("\n"));
		}
	}
	return out;
}

/**
 * Checks a parsed call against the tool list and converts number arguments.
 * Returns a problem sentence instead of arguments when the call cannot run.
 */
export function checkCall(
	call: ParsedCall,
	tools: ToolHelp[],
): { ok: true; args: Record<string, string | number> } | { ok: false; problem: string } {
	const tool = tools.find((t) => t.name === call.name);
	if (!tool) {
		// A Vivado block-design Tcl command written as a tool call belongs in bd_apply's Tcl body.
		// SE4: with bd_edit offered, the list comes first.
		const list = tools.some((t) => t.name === "bd_edit");
		const tcl = /_bd_|^set_property$/.test(call.name) && tools.some((t) => t.name === "bd_apply")
			? list ? ` ${call.name} is a Vivado Tcl command, not a tool: write the change as a bd_edit list (add, set, connect, disconnect), or put the Tcl inside the body of bd_apply (after ---).` : ` ${call.name} is a Vivado Tcl command, not a tool: write it inside the Tcl body of bd_apply (after ---).` : "";
		return { ok: false, problem: `There is no tool named "${call.name}".${tcl} The tools are: ${tools.map((t) => t.name).join(", ")}.` };
	}
	const args: Record<string, string | number> = {};
	for (const spec of tool.args) {
		const raw = call.args[spec.name];
		if (raw === undefined || raw === "") {
			if (spec.required) return { ok: false, problem: `${tool.name} needs a "${spec.name}: ..." line.` };
			continue;
		}
		if (spec.type === "number") {
			const n = Number(raw);
			if (!Number.isFinite(n)) return { ok: false, problem: `${tool.name}: "${spec.name}" must be a number, got "${raw}".` };
			args[spec.name] = n;
		} else {
			args[spec.name] = raw;
		}
	}
	if (call.body !== undefined) {
		if (tool.body) args.content = call.body;
		// An empty --- section on a tool without text is harmless; only real text is a mistake.
		else if (call.body.trim() !== "") return { ok: false, problem: `${tool.name} does not take text after a --- line.` };
	}
	return { ok: true, args };
}

function usageOf(raw: unknown): Usage {
	const u = (raw ?? {}) as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
	const input = u.prompt_tokens ?? 0;
	const output = u.completion_tokens ?? 0;
	return { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: u.total_tokens ?? input + output, cost: { ...ZERO_COST } };
}

interface Reply {
	generationStopped?: "complete_tool" | "repetition";
	text: string;
	reasoning: string;
	usage: unknown;
	finish: string | null;
	/** Names of tool calls after the first in one reply. They are not run. */
	skippedCalls?: string[];
	/** An error object the server sent in a 200 reply or inside the stream. */
	error?: string;
	/** Name of a native call whose arguments were cut off by the reply limit; it is not run. */
	cutOffCall?: string;
}

function errorText(raw: unknown): string | undefined {
	if (raw === undefined || raw === null || raw === "") return undefined;
	if (typeof raw === "string") return raw;
	const message = (raw as { message?: unknown }).message;
	return typeof message === "string" && message ? message : JSON.stringify(raw).slice(0, 500);
}

/**
 * Reads the server's answer. Replies are streamed: a slow local model can take
 * many minutes for one reply, and a non-streamed request is cut off by Node's
 * 5-minute wait for the response headers. A plain JSON answer is accepted too.
 */
export async function readReply(response: Response, onDelta?: DeltaListener, stopAfterTool?: (text: string) => boolean): Promise<Reply> {
	const reply: Reply = { text: "", reasoning: "", usage: undefined, finish: null };
	let phase: "prefix" | "thinking" | "text" = "prefix";
	let pending = "";
	const emit = (kind: "thinking" | "text", value: string) => {
		if (!value) return;
		reply[kind === "thinking" ? "reasoning" : "text"] += value;
		onDelta?.(kind, value);
	};
	// Only a leading think block is special. Preserve literal tags in tool bodies and RTL.
	const content = (chunk: string, final = false) => {
		pending += chunk;
		if (phase === "prefix") {
			const prefix = pending.trimStart();
			if (!final && "<think>".startsWith(prefix) && prefix !== "<think>") return;
			phase = prefix.startsWith("<think>") ? "thinking" : "text";
			if (phase === "thinking") pending = prefix.slice("<think>".length);
		}
		if (phase === "thinking") {
			const close = "</think>";
			const end = pending.indexOf(close);
			if (end < 0) {
				let keep = final ? 0 : Math.min(close.length - 1, pending.length);
				while (keep && !pending.endsWith(close.slice(0, keep))) keep--;
				emit("thinking", pending.slice(0, pending.length - keep));
				pending = pending.slice(pending.length - keep);
				return;
			}
			emit("thinking", pending.slice(0, end));
			pending = pending.slice(end + close.length);
			phase = "text";
		}
		emit("text", pending);
		pending = "";
	};
	// Some models (Gemma on Ollama / LM Studio) send a call through the server's own tool_calls field
	// instead of writing an @tool block. Collect it, and if the text has no @tool block, add one.
	const native = { name: "", args: "" };
	const others = new Map<number, string>();
	const collect = (calls: unknown) => {
		// Only the first call runs (one call per step); remember the others so the model is told.
		if (Array.isArray(calls)) {
			for (const c of calls as any[]) {
				const index = c?.index ?? 0;
				if (index <= 0) continue;
				const name = typeof c?.function?.name === "string" ? c.function.name : "";
				if (!others.has(index) || (name && !others.get(index))) others.set(index, name);
			}
			if (others.size) reply.skippedCalls = [...others.values()].map((name) => name || "(unnamed)");
		}
		const first = Array.isArray(calls) ? calls.find((c: any) => (c?.index ?? 0) === 0) as any : undefined;
		if (!first?.function) return;
		// Some servers repeat the whole name in every delta; a name sent once may still arrive in pieces.
		if (typeof first.function.name === "string" && first.function.name !== native.name) native.name += first.function.name;
		if (typeof first.function.arguments === "string") native.args += first.function.arguments;
		else if (first.function.arguments && typeof first.function.arguments === "object") native.args = JSON.stringify(first.function.arguments);
	};
	const addNativeCall = () => {
		if (!native.name || /^\s*@tool\b/m.test(reply.text)) return;
		if (/^(?:length|max_tokens)$/i.test(reply.finish ?? "") && native.args.trim() && !validArgs(native.args)) {
			reply.cutOffCall = native.name;
			return;
		}
		emit("text", `${reply.text && !reply.text.endsWith("\n") ? "\n" : ""}${nativeCallText(native.name, native.args)}`);
	};
	const type = response.headers.get("content-type") ?? "";
	if (!type.includes("text/event-stream") || !response.body) {
		const data = (await response.json()) as any;
		const choice = data?.choices?.[0];
		const failure = errorText(data?.error);
		if (failure) reply.error = failure;
		emit("thinking", choice?.message?.reasoning || choice?.message?.reasoning_content || "");
		content(typeof choice?.message?.content === "string" ? choice.message.content : "", true);
		collect(choice?.message?.tool_calls);
		addNativeCall();
		splitLoneThinkClose(reply);
		reply.usage = data?.usage;
		reply.finish = choice?.finish_reason ?? null;
		return reply;
	}
	const decoder = new TextDecoder();
	let buffer = "";
	const takeLine = (line: string) => {
		if (!line.startsWith("data:")) return;
		const payload = line.slice(5).trim();
		if (payload === "" || payload === "[DONE]") return;
		let data: any;
		try {
			data = JSON.parse(payload);
		} catch {
			return;
		}
		const choice = data?.choices?.[0];
		const failure = errorText(data?.error);
		if (failure) reply.error = failure;
		const delta = choice?.delta;
		const thought = delta?.reasoning || delta?.reasoning_content;
		if (typeof thought === "string") emit("thinking", thought);
		if (typeof delta?.content === "string") content(delta.content);
		collect(delta?.tool_calls);
		if (choice?.finish_reason) reply.finish = choice.finish_reason;
		if (data?.usage) reply.usage = data.usage;
	};
	let checkedRepeat = 0;
	for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
		buffer += decoder.decode(chunk, { stream: true });
		let newline = buffer.indexOf("\n");
		while (newline >= 0) {
			takeLine(buffer.slice(0, newline).trim());
			buffer = buffer.slice(newline + 1);
			newline = buffer.indexOf("\n");
		}
		// The plaintext protocol dispatches only its first complete call. Stop reading (and
		// cancel the HTTP stream) before the model invents results or repeats calls after it.
		if (!reply.finish && !native.name && (phase as string) === "text" && stopAfterTool?.(reply.text)) {
			reply.generationStopped = "complete_tool";
			reply.finish = "stop";
			break;
		}
		// RFSoC board: a call whose text repeats one step dozens of times is a runaway; stop it as cut off instead of waiting
		// for the reply limit (about a minute each in the recorded rounds).
		if (!reply.finish && (phase as string) === "text" && reply.text.length - checkedRepeat > 300) {
			checkedRepeat = reply.text.length;
			if (runaway(reply.text)) {
				reply.generationStopped = "repetition";
				reply.finish = "length";
				break;
			}
		}
		// A call written only in the reasoning is a draft, never an instruction (REL2-QA10): the
		// model may have rejected it. Only the visible reply or an explicit tool_calls event runs.
	}
	takeLine(buffer.trim());
	content("", true);
	addNativeCall();
	splitLoneThinkClose(reply);
	return reply;
}

function validArgs(json: string): boolean {
	try {
		JSON.parse(json);
		return true;
	} catch {
		return false;
	}
}

/**
 * Qwen3 chat templates may pre-fill the opening <think>, so the reply holds "reasoning</think>answer".
 * Without an opening tag, text before the first </think> is reasoning, unless the reply starts a tool block
 * (a literal tag inside a tool body is kept).
 */
function splitLoneThinkClose(reply: Reply): void {
	const end = reply.text.indexOf("</think>");
	if (end < 0 || /^\s*@tool\b/.test(reply.text)) return;
	const thought = reply.text.slice(0, end).trim();
	reply.reasoning += (reply.reasoning && thought ? "\n" : "") + thought;
	reply.text = reply.text.slice(end + "</think>".length).replace(/^\s*\n/, "");
}

/** Writes a native tool call (name + JSON arguments) as an @tool block. Multi-line text becomes the --- body. */
export function nativeCallText(name: string, argsJson: string): string {
	let args: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(argsJson || "{}") as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
	} catch {
		// Unreadable arguments: send the call without them; the tool then says what is missing.
	}
	const lines = [`@tool ${name.trim()}`];
	let body: string | undefined;
	// Find-and-replace arguments become the old text, a ======= line and the new text (edit_text's body), so neither
	// is flattened. Not when the old text itself has such a line: that split would be ambiguous, so the tool reports it.
	// Only for edit_text, and only with both texts given: a missing new_text is never read as a deletion (Codex CR-01).
	const { old_text: oldText, new_text: newText } = args;
	if (name.trim() === "edit_text" && (oldText !== undefined || newText !== undefined)) {
		// Any other old/new pair is dropped whole, never used as the body, where a separator or --- line inside it would
		// be read as the split (Codex CR-01, review 2). The tool then reports the missing text and changes nothing.
		if (typeof oldText === "string" && typeof newText === "string" && args.content === undefined && !/^\s*={5,}\s*$/m.test(oldText)) body = `${oldText}\n=======\n${newText}`;
		delete args.old_text;
		delete args.new_text;
	}
	for (const [key, value] of Object.entries(args)) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		if (body === undefined && (text.includes("\n") || ["content", "text", "body"].includes(key))) body = text;
		else lines.push(`${key}: ${text.replace(/\r?\n/g, " ")}`);
	}
	if (body !== undefined) lines.push("---", body);
	lines.push("@end");
	return lines.join("\n");
}

/**
 * gpt-oss makes its calls in its own function-call format however it is asked. LM Studio drops such a
 * call when the request lists no tools (an empty reply), so its requests list them; the call then comes
 * (Qwen3-Coder likewise answers in its own XML tool format, which the server parses only when tools are listed.)
 * back in tool_calls and readReply turns it into an @tool block. Other models keep the plain @tool prompt.
 */
export function nativeToolList(server: ServerConfig, tools: ToolHelp[]): unknown[] | undefined {
	if (!(server.nativeTools ?? /gpt-oss|qwen3-coder/i.test(server.model)) || tools.length === 0) return undefined;
	return tools.map((tool) => ({
		type: "function",
		function: {
			name: tool.name,
			description: tool.summary,
			parameters: {
				type: "object",
				properties: Object.fromEntries([
					...tool.args.map((arg) => [arg.name, { type: arg.type === "number" ? "number" : "string", description: arg.help }]),
					...(tool.body ? [["content", { type: "string", description: tool.body.help }]] : []),
				]),
				required: [...tool.args.filter((arg) => arg.required).map((arg) => arg.name), ...(tool.body ? ["content"] : [])],
			},
		},
	}));
}

/** Provider of a reply the harness wrote itself (REL3-G routing): not a model call, so it is not counted as one. */
export const HARNESS_PROVIDER = "harness";

/** A reply that is exactly one tool call chosen by the harness, streamed like a model reply so every tool gate applies. */
export function scriptedToolCallStream(model: Parameters<StreamFn>[0], call: { id: string; name: string; arguments: Record<string, string> }) {
	const stream = createAssistantMessageEventStream();
	const block = { type: "toolCall" as const, ...call };
	const message: AssistantMessage = {
		role: "assistant", content: [block], api: model.api, provider: HARNESS_PROVIDER, model: model.id,
		usage: usageOf(undefined), stopReason: "toolUse", timestamp: Date.now(),
	};
	stream.push({ type: "start", partial: { ...message, content: [] } });
	stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
	stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: block, partial: message });
	stream.push({ type: "done", reason: "toolUse", message });
	stream.end();
	return stream;
}

/** A text reply the harness wrote itself, streamed like a model reply; not a model call. */
export function scriptedTextStream(model: Parameters<StreamFn>[0], text: string) {
	const stream = createAssistantMessageEventStream();
	const block = { type: "text" as const, text };
	const message: AssistantMessage = {
		role: "assistant", content: [block], api: model.api, provider: HARNESS_PROVIDER, model: model.id,
		usage: usageOf(undefined), stopReason: "stop", timestamp: Date.now(),
	};
	stream.push({ type: "start", partial: { ...message, content: [] } });
	stream.push({ type: "text_start", contentIndex: 0, partial: message });
	stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
	stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
	stream.push({ type: "done", reason: "stop", message });
	stream.end();
	return stream;
}

export function createStreamFn(options: StreamFnOptions): StreamFn {
	// longFetch: a queued request on a busy server must not fail at Node fetch's 300 s header timeout.
	const doFetch = options.fetchFn ?? longFetch;
	let requestNo = 0;
	// Tool-call ids are unique in the session, not just in this stream: a new stream (another server, a
	// restart) starting at call_1 again must not let an approval match an older change.
	const callTag = Math.random().toString(36).slice(2, 8);
	let sentCount = 0;

	return (model, context, streamOptions) => {
		const stream = createAssistantMessageEventStream();
		const started = Date.now();
		const base: AssistantMessage = {
			role: "assistant",
			content: [],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: usageOf(undefined),
			stopReason: "stop",
			timestamp: started,
		};

		const fail = (reason: "error" | "aborted", errorMessage: string) => {
			options.trace.write({ type: "model_error", request: requestNo, reason, error: errorMessage });
			stream.push({ type: "error", reason, error: { ...base, stopReason: reason, errorMessage } });
			stream.end();
		};

		void (async () => {
			if (streamOptions?.signal?.aborted) return fail("aborted", "Stopped.");
			const server = options.getServer ? options.getServer() : options.server;
			const messages = toChatMessages(context.messages);
			let n = ++requestNo;
			const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
			// Only the messages added since the last request are written, to keep the trace small.
			const fresh = messages.length >= sentCount ? messages.slice(sentCount) : messages;
			sentCount = messages.length;
			options.trace.write({ type: "request", request: n, messages: messages.length, chars, newMessages: fresh });
			options.onSend?.(n);

			// No stop sequence: on a thinking model it also cuts the thinking, which left the reply
			// empty (seen with Gemma 4 on Ollama). Text after @end is ignored by the parser instead.
			const body: Record<string, unknown> = {
				...server.extra,
				...thinkingOff(server),
				...(replyTokenLimit(server) !== undefined ? { max_tokens: replyTokenLimit(server) } : {}),
				model: server.model,
				messages,
				stream: true,
				stream_options: { include_usage: true },
			};
			if (server.temperature !== undefined) body.temperature = server.temperature;
			const nativeTools = nativeToolList(server, options.tools);
			if (nativeTools) body.tools = nativeTools;
			if (options.speculativeDecoding && server.draftModel?.trim()) {
				const draft = server.draftModel.trim();
				// After an escalation `server` is the new one; key its probe by its own address.
				const probe = await probeSpeculativeDecoding({
					serverId: server === options.server ? (options.serverId ?? server.baseUrl) : server.baseUrl,
					server,
					fetchFn: doFetch,
				});
				if (probe.compatible) {
					body.draft_model = draft;
					options.onSpeculativeStatus?.({ active: true, draftModel: draft });
				} else {
					options.onSpeculativeStatus?.({
						active: false,
						...(!probe.fromCache && probe.statusLine ? { statusLine: probe.statusLine } : {}),
					});
				}
			}

			let reply: Reply;
			let firstTokenAt: number | undefined;
			const onDelta: DeltaListener = (kind, delta) => {
				if (firstTokenAt === undefined) firstTokenAt = Date.now();
				options.onDelta?.(kind, delta);
			};
			try {
				const send = (requestBody: Record<string, unknown>) => doFetch(`${server.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						...(server.apiKey ? { authorization: `Bearer ${server.apiKey}` } : {}),
					},
					body: JSON.stringify(requestBody),
					signal: streamOptions?.signal,
				});
				let response = await send(body);
				// Ollama's gemma4 parser rejects a malformed native call with 500 and wording like
				// "expected 'call:' prefix", "expected '{' in tool call" or "invalid arguments in call to tool <name>".
				// Retry at most twice; the last reminder asks for plain text so the turn ends with a message.
				for (let attempt = 1; response.status === 500 && body.tools === undefined && options.tools.length > 0; attempt++) {
					const detail = (await response.text()).slice(0, 500);
					if (!TOOL_PARSE_ERROR.test(detail)) {
						return fail("error", `Model server answered ${response.status}: ${detail}`);
					}
					if (attempt > MAX_PARSE_RETRIES) {
						return fail("error", "The local model produced a tool call the server could not parse. Send your message again.");
					}
					if (streamOptions?.signal?.aborted) return fail("aborted", "Stopped.");
					const reminder: ChatMessage = {
						role: "user",
						content: attempt < MAX_PARSE_RETRIES
							? "The model server could not parse your previous tool call. Continue the same task. For a tool call, use a plain-text @tool block ending with @end."
							: "The model server could not parse your previous tool call. Reply with plain text only, no tool call, if you cannot form a valid @tool block ending with @end.",
					};
					// Keep the reminder local to this request and the roles alternating for Gemma.
					const last = messages.at(-1);
					const retryMessages = last?.role === "user"
						? [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${reminder.content}` }]
						: [...messages, reminder];
					const retryOf = n;
					n = ++requestNo;
					options.trace.write({ type: "request", request: n, messages: retryMessages.length, chars: retryMessages.reduce((sum, m) => sum + m.content.length, 0), newMessages: [reminder], retryOf, retryReason: "native_tool_parse" });
					options.onSend?.(n);
					response = await send({ ...body, messages: retryMessages });
				}
				if (!response.ok) {
					const detail = (await response.text()).slice(0, 500);
					return fail("error", `Model server answered ${response.status}: ${detail}`);
				}
				const stopAfterTool = body.tools === undefined && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):11434(?:\/|$)/i.test(server.baseUrl)
					? (text: string) => {
						if (!/^[ \t]*@end[ \t]*\r?\n/m.test(text)) return false;
						const call = parseReply(text);
						return call.kind === "call" && checkCall(call.call, options.tools).ok;
					} : undefined;
				reply = await readReply(response, onDelta, stopAfterTool);
				if (reply.error) return fail("error", `Model server reported an error: ${reply.error.slice(0, 500)}`);
			} catch (error) {
				if (streamOptions?.signal?.aborted) return fail("aborted", "Stopped.");
				return fail("error", `Could not reach the model server at ${server.baseUrl}: ${(error as Error).message}`);
			}
			const ended = Date.now();

			// Qwen, Mistral, Llama, DeepSeek and gpt-oss may fall back to their own native call format,
			// in the visible reply. Reasoning is never read for calls (REL2-QA10).
			const recovered = recoverNativeCall(reply.text);
			if (recovered.source) reply.text = recovered.text;
			const text = reply.text;
			const reasoning = reply.reasoning;
			const usageEstimated = !reply.usage && !!reply.generationStopped;
			const usage = usageOf(reply.usage ?? (usageEstimated ? { prompt_tokens: estimateTokens(JSON.stringify(messages)), completion_tokens: estimateTokens(text + reasoning) } : undefined));
			let parsed = parseReply(text);
			// REL3-A6: the parser accepts a text call without @end, since models often omit it. A reply that stopped at
			// the output limit inside such a block lost the rest of its arguments, so it must never run.
			if (parsed.kind === "call" && /^(?:length|max_tokens)$/i.test(reply.finish ?? "") && !/^\s*@end/m.test(text.slice(text.lastIndexOf("@tool")))) {
				reply.cutOffCall = parsed.call.name;
				parsed = { kind: "final", text: parsed.notes.trim() };
			}

			// The reasoning is kept for display only; toChatMessages never sends it back to the model.
			const content: (TextContent | ThinkingContent | ToolCall)[] = [];
			if (reasoning.trim()) content.push({ type: "thinking", thinking: reasoning.trim() });
			let kind: string = parsed.kind;
			let final = parsed.kind === "final";
			if (parsed.kind === "final" && parsed.text === "" && !reply.cutOffCall) {
				// An empty reply is never "finished": tell the model and let it try again.
				kind = "empty";
				final = false;
				content.push({
					type: "toolCall",
					id: `call_${callTag}_${n}`,
					name: INVALID_CALL,
					arguments: /^(?:length|max_tokens)$/i.test(reply.finish ?? "") ? { problem: EMPTY_AT_LIMIT_PROBLEM, raw: EMPTY_AT_LIMIT_RAW } : { problem: EMPTY_REPLY_PROBLEM, raw: "(empty reply)" },
				});
			} else if (parsed.kind === "final" && reply.cutOffCall) {
				// The reply limit cut the call's arguments. Running half a file would be worse than asking again.
				kind = "invalid";
				final = false;
				if (parsed.text) content.push({ type: "text", text: parsed.text });
				content.push({
					type: "toolCall",
					id: `call_${callTag}_${n}`,
					name: INVALID_CALL,
					arguments: {
						problem: cutOffProblem(reply.cutOffCall, text),
						raw: `(${reply.cutOffCall}${CUT_OFF_SUFFIX}`,
					},
				});
			} else if (parsed.kind === "final" && reply.finish === "tool_calls") {
				// The server says the model made a tool call, but none came through (not as an @tool block
				// and not in tool_calls). Ending here would stop the turn silently, so ask for the block.
				kind = "lost_call";
				final = false;
				if (parsed.text) content.push({ type: "text", text: parsed.text });
				content.push({
					type: "toolCall",
					id: `call_${callTag}_${n}`,
					name: INVALID_CALL,
					arguments: { problem: "Your tool call did not come through. Write it as an @tool block, as in the examples.", raw: text },
				});
			} else if (parsed.kind === "final") {
				content.push({ type: "text", text: parsed.text });
			} else {
				if (parsed.notes) content.push({ type: "text", text: parsed.notes });
				const id = `call_${callTag}_${n}`;
				if (parsed.kind === "malformed") {
					content.push({ type: "toolCall", id, name: INVALID_CALL, arguments: { problem: parsed.problem, raw: text } });
				} else {
					const checked = checkCall(parsed.call, options.tools);
					if (checked.ok) {
						content.push({ type: "toolCall", id, name: parsed.call.name, arguments: checked.args });
					} else {
						kind = "invalid";
						content.push({ type: "toolCall", id, name: INVALID_CALL, arguments: { problem: checked.problem, raw: text } });
					}
				}
			}

			const firstCall = content.findIndex((block) => block.type === "toolCall");
			if (reply.skippedCalls?.length && firstCall >= 0) {
				// One call runs per step. The note is replayed to the model with this message.
				content.splice(firstCall, 0, {
					type: "text",
					text: `Not run: ${reply.skippedCalls.join(", ")} (more than one tool call in one reply). Only the first call ran. Send one tool call per reply and repeat any call you still need.`,
				});
			}

			const message: AssistantMessage = {
				...base,
				content,
				usage,
				stopReason: final ? "stop" : "toolUse",
				...(reply.finish ? { rawStopReason: reply.finish } : {}),
			};
			const ttftMs = firstTokenAt !== undefined ? Math.max(0, firstTokenAt - started) : undefined;
			const genSeconds = firstTokenAt !== undefined && ended > firstTokenAt ? (ended - firstTokenAt) / 1000 : undefined;
			const genTokPerSec = !usageEstimated && genSeconds !== undefined && usage.output > 0 ? usage.output / genSeconds : undefined;
			const stopReason = reply.finish ?? undefined;
			const runaway = stopReason !== undefined && /^(?:length|max_tokens)$/i.test(stopReason);

			options.trace.write({
				type: "response",
				request: n,
				ms: ended - started,
				kind,
				text,
				...(reasoning ? { reasoning } : {}),
				promptTokens: usage.input,
				...(reply.usage ? {} : { usageReported: false }),
				...(usageEstimated ? { usageEstimated: true } : {}),
				...(reply.generationStopped ? { generationStopped: reply.generationStopped } : {}),
				outputTokens: usage.output,
				finish: reply.finish,
				...(ttftMs !== undefined ? { ttftMs } : {}),
				...(genTokPerSec !== undefined ? { genTokPerSec } : {}),
				...(stopReason !== undefined ? { stopReason } : {}),
				...(runaway ? { runaway: true } : {}),
				...(recovered.source ? { nativeCall: recovered.source } : {}),
			});

			stream.push({ type: "start", partial: { ...base } });
			content.forEach((block, contentIndex) => {
				if (block.type === "thinking") {
					stream.push({ type: "thinking_start", contentIndex, partial: message });
					stream.push({ type: "thinking_delta", contentIndex, delta: block.thinking, partial: message });
					stream.push({ type: "thinking_end", contentIndex, content: block.thinking, partial: message });
				} else if (block.type === "text") {
					stream.push({ type: "text_start", contentIndex, partial: message });
					stream.push({ type: "text_delta", contentIndex, delta: block.text, partial: message });
					stream.push({ type: "text_end", contentIndex, content: block.text, partial: message });
				} else {
					stream.push({ type: "toolcall_start", contentIndex, partial: message });
					stream.push({ type: "toolcall_end", contentIndex, toolCall: block, partial: message });
				}
			});
			stream.push({ type: "done", reason: final ? "stop" : "toolUse", message });
			stream.end();
		})().catch((error) => fail("error", `Unexpected error: ${(error as Error).message}`));

		return stream;
	};
}
