// RV3 replay, read-only: rebuild the agent's message history before every recorded model request from the session
// trace (model replies, tool results, follow-up reminders), run the context policy on it, and compare what would be
// sent with what was recorded (characters and chat message count).
// It then runs the RV3 policy (fitToLimit) on the same histories and counts requests sent whole, shortened, dropped and
// over the prompt limit, and whether the design is visible after a failed simulation. Token truth stand-ins: the recorded
// ratio (default) or a per-class model fitted to the recorded usage (--class).
// Usage: npx tsx scripts/replay-context.ts <h0-dir> --labels a,b [--class] [--show] [--mismatch]
import fs from "node:fs";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { compactContext, ContextMeter, DEFAULT_CONTEXT_TOKENS, estimateMessagesTokens, fitContext, fitToLimit, promptLimit, trimContext } from "../src/context.ts";
import { looksLikeTestbench } from "../src/tools/edit_policy.ts";
import { checkCall, cutOffProblem, toChatMessages } from "../src/model.ts";
import { ALL_TOOLS } from "../src/tools/index.ts";
import { CUT_OFF_SUFFIX, EMPTY_AT_LIMIT_PROBLEM, EMPTY_AT_LIMIT_RAW, EMPTY_REPLY_PROBLEM, parseReply } from "../src/protocol.ts";
import { SAVE_REMINDER } from "../src/agent.ts";
import { VERIFY_AFTER_EDIT_REMINDER } from "../src/session.ts";

const INVALID_CALL = "invalid_call";
const SUMMARY_HEAD = "Summary of earlier work:";
/** Median recorded summary length over the five compactions in chains 10 and 11 (filled in from the replay). */
const TYPICAL_SUMMARY_CHARS = 1500;
const BUDGET = 16_384;

type Event = Record<string, any>;
export type Rebuilt = { label: string; task: string; request: number; history: AgentMessage[]; system: string; /** The prompt fitting counted (the final-answer call fits with the regular prompt, then swaps it). */ fitSystem: string; recorded: { chars: number; messages: number; promptTokens?: number; usageEstimated?: boolean }; summaries: string[]; compactedHere: boolean };

const textMsg = (role: "user" | "system", content: string) => ({ role, content, timestamp: 0 }) as unknown as AgentMessage;
const assistant = (content: unknown[]) => ({ role: "assistant", content, timestamp: 0 }) as unknown as AgentMessage;

/** The assistant message the stream function builds from a recorded reply (src/model.ts), as far as the trace says. */
function replyMessage(e: Event): AgentMessage {
	const text = String(e.text ?? "");
	const parsed = parseReply(text);
	const atLimit = /^(?:length|max_tokens)$/i.test(String(e.finish ?? ""));
	if (parsed.kind === "final" && parsed.text === "") return assistant([{ type: "toolCall", id: "x", name: INVALID_CALL, arguments: atLimit ? { problem: EMPTY_AT_LIMIT_PROBLEM, raw: EMPTY_AT_LIMIT_RAW } : { problem: EMPTY_REPLY_PROBLEM, raw: "(empty reply)" } }]);
	if (parsed.kind === "final") return assistant([{ type: "text", text: parsed.text }]);
	// A call the reply limit cut before its @end is replayed as a short marker (src/model.ts).
	if (parsed.kind === "call" && atLimit && !/^\s*@end/m.test(text.slice(text.lastIndexOf("@tool")))) {
		const notes = parsed.notes.trim();
		return assistant([...(notes ? [{ type: "text", text: notes }] : []), { type: "toolCall", id: "x", name: INVALID_CALL, arguments: { problem: cutOffProblem(parsed.call.name, text), raw: `(${parsed.call.name}${CUT_OFF_SUFFIX}` } }]);
	}
	const notes = parsed.notes ? [{ type: "text", text: parsed.notes }] : [];
	// The problem text is not rendered, but fitting counts a call's JSON arguments, so it must be the real one.
	if (parsed.kind === "malformed") return assistant([...notes, { type: "toolCall", id: "x", name: INVALID_CALL, arguments: { problem: parsed.problem, raw: text } }]);
	// The stream keeps only the arguments a tool declares (checkCall); a tool not in the built-in list keeps them all.
	const known = ALL_TOOLS.find((t) => t.name === parsed.call.name);
	const checked = known ? checkCall(parsed.call, [known]) : undefined;
	if (checked && !checked.ok || !known && e.kind === "invalid") return assistant([...notes, { type: "toolCall", id: "x", name: INVALID_CALL, arguments: { problem: checked && !checked.ok ? checked.problem : "", raw: text } }]);
	const args: Record<string, unknown> = checked?.ok ? { ...checked.args } : { ...parsed.call.args, ...(parsed.call.body !== undefined ? { content: parsed.call.body } : {}) };
	return assistant([...notes, { type: "toolCall", id: "x", name: parsed.call.name, arguments: args }]);
}

const pendingCall = (messages: AgentMessage[]) => {
	const last = messages.at(-1) as { role: string; content?: unknown } | undefined;
	return last?.role === "assistant" && Array.isArray(last.content) && last.content.some((b: { type: string }) => b.type === "toolCall");
};
const isFinal = (m: AgentMessage | undefined) => m?.role === "assistant" && Array.isArray(m.content) && !m.content.some((b) => b.type === "toolCall");

/** Every request of one session trace, with the history the agent held just before it. */
export function rebuild(label: string, task: string, trace: string): Rebuilt[] {
	const events: Event[] = trace.trim().split("\n").map((l) => JSON.parse(l));
	const out: Rebuilt[] = [];
	const history: AgentMessage[] = [];
	let system = "";
	let regular = "";
	let prevCount = 0;
	let compactedHere = false;
	let scriptedPath: string | undefined;
	// Summaries a compaction produced, in order, read from the rewritten request that follows it.
	// The trace never records a compaction summary's text (the next request's new-message slice is empty); its length
	// is recovered from the recorded size of the request that followed it (see summaryOfLength).
	const summaries: string[] = [];	for (const e of events) {
		if (e.type === "note" && /^Context compacted/.test(e.text)) compactedHere = true;
		const named = e.type === "note" && /^The request names (.+): read by the harness/.exec(e.text);
		if (named) scriptedPath = named[1];
		if (e.type === "request") {
			const fresh: { role: string; content: string }[] = e.newMessages ?? [];
			if (!out.length) {
				// The session's first request: its system prompt and the user's request lead the history; a harness-scripted
				// read before it is already in the history from its own events.
				system = regular = fresh[0]!.content;
				history.unshift(textMsg("system", system), textMsg("user", fresh[1]!.content));
			} else if (e.request === 1 || e.messages < prevCount) {
				// A new stream (the loop guard's final answer without tools) or a shrunk list: the whole list was written,
				// so its system prompt is known exactly.
				if (fresh[0]?.role === "system") system = fresh[0].content;
				if (e.request !== 1) regular = system;
			} else system = regular;
			out.push({ label, task, request: e.request, history: [...history], system, fitSystem: e.request === 1 && out.length ? regular : system, recorded: { chars: e.chars, messages: e.messages }, summaries, compactedHere });
			compactedHere = false;
			prevCount = e.messages;
		} else if (e.type === "response") {
			const r = out.at(-1);
			if (r && e.promptTokens !== undefined) r.recorded.promptTokens = e.promptTokens;
			// A stopped runaway reply has no usage report; model.ts estimates it (JSON characters / 3), so it is no measurement.
			if (r && (e.usageEstimated || e.usageReported === false)) r.recorded.usageEstimated = true;
			history.push(replyMessage(e));
		} else if (e.type === "tool_result") {
			// A harness-scripted call (named-file read, overview map) has no model reply before it.
			if (!pendingCall(history)) history.push(assistant([{ type: "toolCall", id: "s", name: e.tool, arguments: e.tool === "read_file" && scriptedPath ? { path: scriptedPath } : {} }]));
			scriptedPath = undefined;
			history.push({ role: "toolResult", toolCallId: "x", toolName: e.tool, isError: !e.ok, content: [{ type: "text", text: String(e.text ?? "") }], timestamp: 0 } as unknown as AgentMessage);
		} else if (e.type === "guard" && isFinal(history.at(-1)) && typeof e.reason === "string" && e.reason.length > 80 && e.stop === false) {
			// A follow-up reminder. Most remove the unread answer first; the save and verification reminders keep it.
			const keepsAnswer = e.reason === SAVE_REMINDER || e.reason.startsWith(VERIFY_AFTER_EDIT_REMINDER) || /^(?:Files changed after the last check\. )?Required .* has not run after the last edit\./.test(e.reason);
			if (!keepsAnswer) history.pop();
			history.push(textMsg("user", e.reason));
		}
	}
	return out;
}

/** Today's session policy (src/session.ts transformContext), with compaction answered by the recorded summary. */
export async function todayPolicy(runs: Rebuilt[]): Promise<{ sent: AgentMessage[]; compacted: boolean }[]> {
	let compaction: { upToCount: number; summary: AgentMessage } | undefined;
	const results: { sent: AgentMessage[]; compacted: boolean }[] = [];
	for (const run of runs) {
		const messages = run.history;
		const applyCompaction = (list: AgentMessage[]) => {
			if (!compaction || list.length <= compaction.upToCount) return list;
			const firstUser = list.findIndex((m) => m.role === "user");
			const prefix = list.slice(0, compaction.upToCount).filter((m, idx) => m.role === "system" || idx === firstUser);
			return [...prefix, compaction.summary, ...list.slice(compaction.upToCount)];
		};
		const base = applyCompaction(trimContext(messages));
		const current = base.find((m) => m.role === "user");
		const keep = current ? [current] : [];
		let sent: AgentMessage[];
		let compacted = false;
		if (estimateMessagesTokens(base, run.fitSystem) <= Math.floor(BUDGET * 0.85)) sent = fitContext(base, { budget: BUDGET, systemPrompt: run.fitSystem, keep });
		else {
			const attempt = (text: string) => compactContext(base, { budget: BUDGET, systemPrompt: run.fitSystem, keep, summarizer: async () => text });
			let result = await attempt(SUMMARY_HEAD);
			if (result.compacted) {
				// Where the recording compacted too, a placeholder of the length that reproduces its size; else a typical one.
				const extra = run.compactedHere ? run.recorded.chars - sentSize(result.messages, run.system).chars : TYPICAL_SUMMARY_CHARS - SUMMARY_HEAD.length;
				result = await attempt(SUMMARY_HEAD + "x".repeat(Math.max(0, extra)));
			}
			if (result.compacted && result.summaryMessage && result.tailStart !== undefined) {
				compacted = true;
				compaction = { upToCount: Math.max(0, messages.length - (base.length - result.tailStart)), summary: result.summaryMessage };
			}
			sent = result.messages;
		}
		results.push({ sent, compacted });
	}
	return results;
}

const REPLY_TOKENS = 2_500;
export const LIMIT = promptLimit(BUDGET, REPLY_TOKENS);

/** The RV3 session policy (src/session.ts transformContext): fit by need; compact only if that cannot fit. The meter is
 * calibrated, as in a session, from the previous request's reported prompt tokens (against what today's policy sent, which
 * the recording is). */
export async function needPolicy(runs: Rebuilt[], report: (sent: AgentMessage[], k: number) => number | undefined): Promise<{ sent: AgentMessage[]; compacted: boolean; shortened: number; dropped: number; estimate: number }[]> {
	let compaction: { upToCount: number; summary: AgentMessage } | undefined;
	const meter = new ContextMeter();
	const results: { sent: AgentMessage[]; compacted: boolean; shortened: number; dropped: number; estimate: number }[] = [];
	for (const [k, run] of runs.entries()) {
		const messages = run.history;
		const applyCompaction = (list: AgentMessage[]) => {
			if (!compaction || list.length <= compaction.upToCount) return list;
			const firstUser = list.findIndex((m) => m.role === "user");
			const prefix = list.slice(0, compaction.upToCount).filter((m, idx) => m.role === "system" || idx === firstUser);
			return [...prefix, compaction.summary, ...list.slice(compaction.upToCount)];
		};
		const base = applyCompaction(messages);
		const current = base.find((m) => m.role === "user");
		const keep = current ? [current] : [];
		let fit = fitToLimit(base, { limit: LIMIT, systemPrompt: run.fitSystem, keep, meter });
		let compacted = false;
		if (fit.estimate > LIMIT) {
			const result = await compactContext(base, { budget: BUDGET, systemPrompt: run.fitSystem, keep, summarizer: async () => SUMMARY_HEAD + "x".repeat(TYPICAL_SUMMARY_CHARS - SUMMARY_HEAD.length) });
			if (result.compacted && result.summaryMessage && result.tailStart !== undefined) {
				compacted = true;
				compaction = { upToCount: Math.max(0, messages.length - (base.length - result.tailStart)), summary: result.summaryMessage };
			}
			fit = { ...fitToLimit(result.messages, { limit: LIMIT, systemPrompt: run.fitSystem, keep, meter }), whole: false };
		}
		results.push({ sent: fit.messages, compacted, shortened: fit.shortened, dropped: fit.dropped, estimate: fit.estimate });
		// As live: the server reports on what this policy sent; a stand-in for the tokenizer gives that report. A request
		// whose recorded usage was estimated (a stopped runaway reply) has no report.
		meter.noteSent(fit.messages, run.system);
		if (!run.recorded.usageEstimated) meter.noteReported(report(fit.messages, k));
	}
	return results;
}

/** The ASCII characters-per-token ratio a request's reported prompt tokens imply for what today's policy sent (the recording). */
function plainCounts(sent: AgentMessage[], system: string): { ascii: number; nonAscii: number } {
	let ascii = 0, nonAscii = 0;
	for (const m of sent) {
		const text = m.role === "system" ? system : toChatMessages([m] as never).map((c) => c.content).join("");
		let n = 0;
		for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) n++;
		ascii += text.length - n;
		nonAscii += n;
	}
	return { ascii, nonAscii };
}
function measuredRatio(todaySent: AgentMessage[], run: Rebuilt): number | undefined {
	if (!run.recorded.promptTokens || run.recorded.usageEstimated) return undefined;
	const counts = plainCounts(todaySent, run.system);
	return counts.ascii / (run.recorded.promptTokens - counts.nonAscii);
}

/** Tokens a list would really take, at the request's measured ratio (the nearest measured one for an estimated report). */
function trueTokens(sent: AgentMessage[], ratio: number | undefined, system: string): number | undefined {
	if (ratio === undefined) return undefined;
	const counts = plainCounts(sent, system);
	return Math.ceil(counts.nonAscii + counts.ascii / ratio);
}

/** After a failed simulation: is each design file's current text in the request (its newest full view, unchanged, and every
 * later successful edit, call and result)? Undefined when the request does not follow a failed run_sim. */
export function designVisible(history: AgentMessage[], sent: AgentMessage[]): boolean | undefined {
	const last = history.at(-1) as { role: string; toolName?: string; isError?: boolean } | undefined;
	if (last?.role !== "toolResult" || last.toolName !== "run_sim" || !last.isError) return undefined;
	const call = history.at(-2) as { content?: { type: string; name?: string; arguments?: Record<string, unknown> }[] };
	const files = String(call.content?.find((b) => b.type === "toolCall")?.arguments?.files ?? "").split(/[\s,]+/).filter((f) => f && !looksLikeTestbench(f) && !/(?:^|\/)tb_[^/]*$/.test(f));
	if (!files.length) return false;
	const text = (m: AgentMessage) => m.role === "toolResult" ? m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n") : "";
	const argsOf = (i: number) => { const m = history[i - 1]; return m?.role === "assistant" && Array.isArray(m.content) ? (m.content.find((b) => b.type === "toolCall") as { name: string; arguments: Record<string, unknown> } | undefined) : undefined; };
	const viewOf = (file: string) => {
		let view = -1;
		const edits: number[] = [];
		for (let i = history.length - 1; i >= 0 && view < 0; i--) {
			const m = history[i]!;
			if (m.role !== "toolResult" || m.isError) continue;
			const c = argsOf(i);
			const p = typeof c?.arguments.path === "string" ? c.arguments.path : undefined;
			if (m.toolName === "read_file" && text(m).startsWith(`${file}, lines 1-`) && new RegExp(`^\\S+, lines 1-(\\d+) of \\1\\n`).test(text(m))) view = i;
			else if (m.toolName === "write_file" && p === file) view = i;
			else if (p === file && ["edit_text", "replace_lines", "tb_checks"].includes(m.toolName)) edits.push(i);
		}
		return view < 0 ? undefined : [view, ...edits];
	};
	// A path the model never saw (a copy it failed to write) stands for the file of the same name it did see.
	const known = (file: string) => viewOf(file) ?? (() => {
		const base = file.split("/").at(-1);
		const other = history.flatMap((m, i) => {
			const c = m.role === "toolResult" && !m.isError ? argsOf(i) : undefined;
			const p = typeof c?.arguments.path === "string" ? c.arguments.path : /^(\S+), lines 1-/.exec(text(m))?.[1];
			return p && p !== file && p.split("/").at(-1) === base ? [p] : [];
		}).at(-1);
		return other ? viewOf(other) : undefined;
	})();
	return files.every((file) => {
		const needed = known(file);
		return !!needed && needed.every((i) => sent.includes(history[i]!) && sent.includes(history[i - 1]!));
	});
}

/** Content-aware stand-in for the tokenizer: chars per token by message class, fitted by least squares over the 596
 * measured recorded requests (residual p5..p95 -3.8%..+2.9%). Used only to judge the policy offline, never by it. */
const CLASS_WEIGHTS = { system: 1 / 3.842, readFile: 1 / 2.783, result: 1 / 3.095, assistant: 1 / 3.952, user: 1 / 6.027, nonAscii: 5.043, message: 12.12 };
export function classTokens(sent: AgentMessage[], system: string): number {
	let tokens = 0;
	for (const m of sent) {
		const text = m.role === "system" ? system : toChatMessages([m] as never).map((c) => c.content).join("");
		let nonAscii = 0;
		for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) nonAscii++;
		const w = m.role === "system" ? CLASS_WEIGHTS.system : m.role === "toolResult" ? (m.toolName === "read_file" ? CLASS_WEIGHTS.readFile : CLASS_WEIGHTS.result) : m.role === "assistant" ? CLASS_WEIGHTS.assistant : CLASS_WEIGHTS.user;
		tokens += (text.length - nonAscii) * w + nonAscii * CLASS_WEIGHTS.nonAscii + CLASS_WEIGHTS.message;
	}
	return Math.round(tokens);
}

export const sentSize = (sent: AgentMessage[], system: string) => {
	const chat = toChatMessages(sent.map((m) => m.role === "system" ? { ...m, content: system } : m) as never);
	return { chars: chat.reduce((sum, m) => sum + m.content.length, 0), messages: chat.length };
};

export function sessions(h0: string, labels: string[]): { label: string; task: string; trace: string }[] {
	return labels.flatMap((label) => fs.readdirSync(path.join(h0, label, "sessions")).sort().flatMap((task) => {
		const run = fs.readdirSync(path.join(h0, label, "sessions", task)).find((d) => /fpga-session$/.test(d));
		return run ? [{ label, task, trace: fs.readFileSync(path.join(h0, label, "sessions", task, run, "trace.jsonl"), "utf8") }] : [];
	}));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
	const [h0] = process.argv.slice(2);
	const i = process.argv.indexOf("--labels");
	const labels = process.argv[i + 1]!.split(",");
	const TRUTH = process.argv.includes("--class") ? "class" : "ratio";
	let total = 0, exact = 0, countOk = 0, compactions = 0;
	const diffs: number[] = [];
	const runsChars: [number, number][] = [];
	const tally = { today: { whole: 0, shortened: 0, dropped: 0, over: 0, maxTokens: 0, sims: 0, visible: 0 }, need: { whole: 0, shortened: 0, dropped: 0, over: 0, maxTokens: 0, sims: 0, visible: 0, compactions: 0, estOver: 0 } };
	const overList: string[] = [];
	for (const s of sessions(h0!, labels)) {
		const runs = rebuild(s.label, s.task, s.trace);
		const results = await todayPolicy(runs);
		const ratios = runs.map((run, k) => measuredRatio(results[k]!.sent, run));
		const nearest = (k: number) => { for (let d = 0; d < runs.length; d++) { const r = ratios[k - d] ?? ratios[k + d]; if (r !== undefined) return r; } return undefined; };
		const truth = (sent: AgentMessage[], k: number) => TRUTH === "class" ? classTokens(sent, runs[k]!.system) : trueTokens(sent, nearest(k), runs[k]!.system);
		const need = await needPolicy(runs, truth);
		runs.forEach((run, k) => {
			for (const [name, sent] of [["today", results[k]!.sent], ["need", need[k]!.sent]] as const) {
				const t = tally[name];
				const isWhole = sent.length === run.history.length && sent.every((m, i) => m === run.history[i]);
				const lost = run.history.filter((m) => m.role !== "system" && !sent.includes(m)).length;
				if (isWhole) t.whole++;
				else if (sent.length >= run.history.length && !lost) t.shortened++;
				else if (sent.length < run.history.length || lost) { if (sent.length < run.history.length) t.dropped++; else t.shortened++; }
				const tokens = truth(sent, k);
				if (tokens !== undefined) { t.maxTokens = Math.max(t.maxTokens, tokens); if (tokens > LIMIT) { t.over++; if (name === "need") overList.push(`${s.label} ${s.task} r${run.request} ${tokens}`); } }
				const vis = designVisible(run.history, sent);
				if (vis !== undefined && /t05/.test(s.task)) { t.sims++; if (vis) t.visible++; }
			}
			if (need[k]!.compacted) tally.need.compactions++;
			if (need[k]!.estimate > LIMIT) tally.need.estOver++;
		});
		runs.forEach((run, k) => {
			const size = sentSize(results[k]!.sent, run.system);
			total++;
			if (results[k]!.compacted) compactions++;
			if (size.chars === run.recorded.chars) exact++;
			if (size.messages === run.recorded.messages) countOk++;
			diffs.push(size.chars - run.recorded.chars);
			runsChars.push([size.chars - run.recorded.chars, run.recorded.chars]);
			if (process.argv.includes("--show") || (process.argv.includes("--mismatch") && size.chars !== run.recorded.chars)) console.log(`${s.label} ${s.task.padEnd(16)} r${String(run.request).padEnd(3)} rec ${run.recorded.chars}/${run.recorded.messages} rebuilt ${size.chars}/${size.messages} diff ${size.chars - run.recorded.chars}${results[k]!.compacted ? " COMPACT" : ""}${run.compactedHere ? " (recorded compaction)" : ""}`);
		});
	}
	const abs = diffs.map(Math.abs).sort((a, b) => a - b);
	console.log({ limit: LIMIT, ...Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, JSON.stringify(v)])) });
	if (overList.length) console.log("over the limit (need):", overList.join("; "));
	console.log({ requests: total, exactChars: exact, sameMessageCount: countOk, within1pct: runsChars.filter(([d, rec]) => Math.abs(d) <= rec * 0.01).length, compactions, medianAbsDiff: abs[Math.floor(abs.length / 2)], p95AbsDiff: abs[Math.floor(abs.length * 0.95)], maxAbsDiff: abs.at(-1) });
}
export { BUDGET, DEFAULT_CONTEXT_TOKENS };
