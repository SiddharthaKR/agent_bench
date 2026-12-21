import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { expect, it } from "vitest";
import { COMPACT_PROMPT, compactContext, createSummarizer, DEFAULT_CONTEXT_TOKENS, estimateMessagesTokens, estimateTokens, fitContext, trimContext } from "../src/context.ts";

function transcript(): AgentMessage[] {
	return [
		{ role: "system", content: "System", timestamp: 1 },
		{ role: "user", content: "Task".repeat(200), timestamp: 2 },
		{ role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "write_file", arguments: { path: "a.v", content: "x".repeat(401) } }], timestamp: 3 },
		{ role: "toolResult", toolCallId: "call-1", toolName: "write_file", content: [{ type: "text", text: "one\ntwo\nthree\n" + "four".repeat(100) }, { type: "text", text: "short" }], isError: false, timestamp: 4 },
		...Array.from({ length: 6 }, (_, index) => ({ role: "user", content: `Recent ${index}`, timestamp: index + 5 })),
	] as AgentMessage[];
}

it("trims old bodies and results without mutation or losing call/result pairs", () => {
	const messages = transcript();
	const before = structuredClone(messages);
	const result = trimContext(messages);
	expect(messages).toEqual(before);
	expect(result).toHaveLength(messages.length);
	expect(result.map((message) => [message.role, message.timestamp])).toEqual(messages.map((message) => [message.role, message.timestamp]));
	expect(result[0]).toBe(messages[0]);
	expect(result[1]).toBe(messages[1]);
	expect(result.slice(-6)).toEqual(messages.slice(-6));
	for (let index = 4; index < 10; index++) expect(result[index]).toBe(messages[index]);
	expect(result[2]).toMatchObject({ role: "assistant", content: [{ id: "call-1", name: "write_file", arguments: { path: "a.v", content: "(file text omitted; the current file is on disk)" } }] });
	expect(result[3]).toMatchObject({ role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "one\ntwo\nthree\n(older output trimmed)" }] });
	expect(result[2]).not.toBe(messages[2]);
	expect(result[3]).not.toBe(messages[3]);
});

it("honors options and exact thresholds, leaving unchanged messages by reference", () => {
	const messages = transcript();
	expect(trimContext(messages, { keepRecent: 100 })).toEqual(messages);
	const result = trimContext(messages, { keepRecent: 0, maxOldResultChars: 1000 });
	expect(result[3]).toBe(messages[3]);
	const assistant = messages[2]!;
	if (assistant.role === "assistant" && assistant.content[0]?.type === "toolCall") assistant.content[0].arguments.content = "x".repeat(400);
	expect(trimContext(messages)[2]).toBe(assistant);
});

it("measures all result text together and preserves older system messages", () => {
	const messages = transcript();
	messages.push({ role: "system", content: "Keep this", timestamp: 99 } as AgentMessage);
	const resultMessage = messages[3]!;
	if (resultMessage.role === "toolResult") resultMessage.content = [{ type: "text", text: "a".repeat(151) }, { type: "text", text: "b".repeat(150) }];
	const result = trimContext(messages, { keepRecent: 0 });
	expect(result[3]).not.toBe(resultMessage);
	expect(result.at(-1)).toBe(messages.at(-1));
});

// Measured on Gemma 4 E4B (2026-11-28): code is about 3.3 characters per token, so / 4 undercounted it
// (82 % of the real count) and the summary request overflowed at 85 %. / 3 errs on the safe side.
it("estimates tokens as characters / 3", () => {
	expect(estimateTokens("")).toBe(0);
	expect(estimateTokens("abc")).toBe(1);
	expect(estimateTokens("abcd")).toBe(2);
	expect(DEFAULT_CONTEXT_TOKENS).toBe(32768);
	const messages: AgentMessage[] = [
		{ role: "user", content: "a".repeat(40), timestamp: 1 },
		{ role: "assistant", content: [{ type: "text", text: "b".repeat(20) }], timestamp: 2 } as AgentMessage,
	];
	expect(estimateMessagesTokens(messages, "s".repeat(20))).toBe(27);
});

it("leaves messages unchanged when under 70% of budget", () => {
	const messages = transcript();
	const budget = 10_000;
	const result = fitContext(messages, { budget });
	expect(result).toBe(messages);
});

it("keeps protected messages, never splits pairs, and fits 70% of budget when over", () => {
	const messages: AgentMessage[] = [
		{ role: "system", content: "System", timestamp: 1 },
		{ role: "user", content: "First task", timestamp: 2 },
		{ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read_file", arguments: { path: "a.v" } }], timestamp: 3 },
		{ role: "toolResult", toolCallId: "c1", toolName: "read_file", content: [{ type: "text", text: "x".repeat(400) }], isError: false, timestamp: 4 },
		{ role: "assistant", content: [{ type: "toolCall", id: "c2", name: "read_file", arguments: { path: "b.v" } }], timestamp: 5 },
		{ role: "toolResult", toolCallId: "c2", toolName: "read_file", content: [{ type: "text", text: "y".repeat(400) }], isError: false, timestamp: 6 },
		{ role: "user", content: "Recent 1", timestamp: 7 },
		{ role: "assistant", content: [{ type: "text", text: "Recent 2" }], timestamp: 8 },
		{ role: "user", content: "Recent 3", timestamp: 9 },
		{ role: "assistant", content: [{ type: "text", text: "Recent 4" }], timestamp: 10 },
	] as AgentMessage[];
	// Budget = 200 tokens -> 70% = 140 tokens (~560 chars).
	const result = fitContext(messages, { budget: 200 });
	expect(estimateMessagesTokens(result)).toBeLessThanOrEqual(140);
	// Protected messages stay whole: system, first user, last 4.
	expect(result[0]).toBe(messages[0]);
	expect(result[1]).toBe(messages[1]);
	expect(result.slice(-4)).toEqual(messages.slice(-4));
	// Every toolResult still has its matching toolCall.
	const callIds = new Set(
		result.flatMap((m) => (m.role === "assistant" ? m.content.filter((b) => b.type === "toolCall").map((b) => b.id) : [])),
	);
	for (const m of result) {
		if (m.role === "toolResult") expect(callIds.has(m.toolCallId)).toBe(true);
	}
});

it("compacts only middle messages above 85% using the injected summarizer at most once", async () => {
	expect(COMPACT_PROMPT).toContain("goal");
	expect(COMPACT_PROMPT).toContain("decisions");
	expect(COMPACT_PROMPT).toContain("files changed");
	expect(COMPACT_PROMPT).toContain("open problems");

	const messages: AgentMessage[] = [
		{ role: "system", content: "System", timestamp: 1 },
		{ role: "user", content: "First task", timestamp: 2 },
		{ role: "user", content: "Middle one " + "a".repeat(300), timestamp: 3 },
		{ role: "assistant", content: [{ type: "text", text: "Middle two " + "b".repeat(300) }], timestamp: 4 },
		{ role: "user", content: "Recent 1", timestamp: 5 },
		{ role: "assistant", content: [{ type: "text", text: "Recent 2" }], timestamp: 6 },
		{ role: "user", content: "Recent 3", timestamp: 7 },
		{ role: "assistant", content: [{ type: "text", text: "Recent 4" }], timestamp: 8 },
	] as AgentMessage[];

	let calls = 0;
	let summarizedRoles: string[] = [];
	const result = await compactContext(messages, {
		budget: 180,
		summarizer: async (middle) => {
			calls++;
			summarizedRoles = middle.map((m) => m.role);
			return "Goal: test\nDecisions: none\nFiles changed: none\nOpen problems: none";
		},
	});
	expect(calls).toBe(1);
	expect(summarizedRoles).toEqual(["user", "assistant"]);
	expect(result.compacted).toBe(true);
	expect(result.messages[0]).toBe(messages[0]);
	expect(result.messages[1]).toBe(messages[1]);
	expect(result.messages[2]).toMatchObject({ role: "user", content: expect.stringMatching(/^Summary of earlier work:/) });
	expect(result.messages.slice(-4)).toEqual(messages.slice(-4));
});

it("falls back to trimming when the summarizer fails", async () => {
	const messages: AgentMessage[] = [
		{ role: "system", content: "System", timestamp: 1 },
		{ role: "user", content: "First task", timestamp: 2 },
		{ role: "user", content: "Middle " + "a".repeat(400), timestamp: 3 },
		{ role: "user", content: "Recent 1", timestamp: 4 },
		{ role: "assistant", content: [{ type: "text", text: "Recent 2" }], timestamp: 5 },
		{ role: "user", content: "Recent 3", timestamp: 6 },
		{ role: "assistant", content: [{ type: "text", text: "Recent 4" }], timestamp: 7 },
	] as AgentMessage[];

	const result = await compactContext(messages, {
		budget: 120,
		summarizer: async () => { throw new Error("Server down"); },
	});
	expect(result.compacted).toBe(false);
	expect(result.failed).toBe(true);
	expect(result.messages.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("Middle"))).toBe(false);
	expect(result.messages[0]).toBe(messages[0]);
	expect(result.messages[1]).toBe(messages[1]);
	expect(result.messages.slice(-4)).toEqual(messages.slice(-4));
});

const server = { baseUrl: "http://fake/v1", model: "m" };
const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const middle = [{ role: "user", content: "old work", timestamp: 1 }] as AgentMessage[];

it("drops a leading think block from the summary", async () => {
	const summarize = createSummarizer(server, async () => reply("<think>long private reasoning</think>\nSummary of earlier work:\ngoal: x"));
	expect(await summarize(middle)).toBe("Summary of earlier work:\ngoal: x");
});

it("gives up on a summary that takes longer than the server's time limit", async () => {
	const hang: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
		init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
	});
	const summarize = createSummarizer({ ...server, seconds: 0.05 }, hang);
	await expect(summarize(middle)).rejects.toThrow();
}, 5000);

const bigResult = (id: string, text: string) => [
	{ role: "assistant", content: [{ type: "toolCall", id, name: "run_shell", arguments: { command: "cat design.xpr" } }], timestamp: 10 },
	{ role: "toolResult", toolCallId: id, toolName: "run_shell", content: [{ type: "text", text }], isError: false, timestamp: 11 },
] as AgentMessage[];

it("keeps a compacted context inside the window when recent tool output is huge", async () => {
	const messages = [
		{ role: "system", content: "System", timestamp: 1 },
		{ role: "user", content: "Understand this Vivado project", timestamp: 2 },
		...Array.from({ length: 10 }, (_, i) => ({ role: "user", content: `older step ${i} ` + "o".repeat(6000), timestamp: 3 })),
		...bigResult("a", "Exit code: 0\n" + "x".repeat(60000) + "\nTAIL-A"),
		...bigResult("b", "Exit code: 0\n" + "y".repeat(60000) + "\nTAIL-B"),
	] as AgentMessage[];
	let calls = 0;
	const result = await compactContext(messages, { budget: DEFAULT_CONTEXT_TOKENS, summarizer: async () => { calls++; return "Goal: g"; } });
	expect(calls).toBe(1);
	expect(result.compacted).toBe(true);
	expect(result.afterTokens).toBeLessThanOrEqual(Math.floor(DEFAULT_CONTEXT_TOKENS * 0.7));
	expect(estimateMessagesTokens(result.messages)).toBe(result.afterTokens);
	const texts = result.messages.filter((m) => m.role === "toolResult").map((m) => (m.content as { text: string }[])[0]!.text);
	expect(texts.every((t) => t.startsWith("Exit code: 0"))).toBe(true);
	expect(texts[0]).toContain("TAIL-A");
	expect(texts[1]).toContain("TAIL-B");
	expect(texts.join("")).toContain("(output shortened to fit the context window)");
});

it("skips the summary call when the summarizable middle is too small to help", async () => {
	const messages = [
		{ role: "system", content: "System", timestamp: 1 },
		{ role: "user", content: "Understand this Vivado project", timestamp: 2 },
		{ role: "user", content: "a short older note", timestamp: 3 },
		...bigResult("a", "Exit code: 0\n" + "x".repeat(70000) + "\nTAIL-A"),
		...bigResult("b", "Exit code: 0\n" + "y".repeat(70000) + "\nTAIL-B"),
	] as AgentMessage[];
	let calls = 0;
	const result = await compactContext(messages, { budget: DEFAULT_CONTEXT_TOKENS, summarizer: async () => { calls++; return "Goal: g"; } });
	expect(calls).toBe(0);
	expect(result.compacted).toBe(false);
	expect(result.afterTokens).toBeLessThanOrEqual(Math.floor(DEFAULT_CONTEXT_TOKENS * 0.7));
	expect(result.messages.some((m) => m.role === "toolResult" && JSON.stringify(m.content).includes("TAIL-B"))).toBe(true);
});

it("keeps the summary request inside the server's context window", async () => {
	let sent = "";
	const fetchFn = (async (_url: string, init: RequestInit) => { sent = String(init.body); return new Response(JSON.stringify({ choices: [{ message: { content: "Goal: g" } }] }), { status: 200 }); }) as typeof fetch;
	const summarize = createSummarizer({ baseUrl: "http://fake/v1", model: "m", contextTokens: 4096 }, fetchFn);
	const huge = Array.from({ length: 40 }, (_, i) => ({ role: "user", content: `step ${i} ` + "z".repeat(3000), timestamp: i })) as AgentMessage[];
	expect(await summarize(huge)).toBe("Goal: g");
	const transcript = (JSON.parse(sent) as { messages: { content: string }[] }).messages[1]!.content;
	expect(transcript.length / 3).toBeLessThanOrEqual(4096 * 0.6);
	expect(transcript).toContain("step 39");
});

// REL3-A6 / C1 #3 (Qwen3 LM4 probe): a session's messages carry the system prompt that is also passed as systemPrompt.
it("counts the system prompt once when the messages carry it too", () => {
	const prompt = "p".repeat(3000);
	const messages = [
		{ role: "system", content: prompt, timestamp: 1 },
		{ role: "user", content: "u".repeat(30), timestamp: 2 },
	] as AgentMessage[];
	expect(estimateMessagesTokens(messages, prompt)).toBe(1010);
	expect(fitContext(messages, { budget: 1500, systemPrompt: prompt })).toBe(messages);
});

it("keeps the current turn's request when an earlier turn of the session must go", () => {
	const call = (id: string): AgentMessage[] => [
		{ role: "assistant", content: [{ type: "toolCall", id, name: "read_file", arguments: { path: `${id}.v` } }], timestamp: 5 },
		{ role: "toolResult", toolCallId: id, toolName: "read_file", content: [{ type: "text", text: "File not found" }], isError: true, timestamp: 6 },
	] as AgentMessage[];
	const current = { role: "user", content: "What value is PROBE_SEED set to? Read the file. " + "Context. ".repeat(50), timestamp: 4 } as AgentMessage;
	const messages = [
		{ role: "system", content: "System", timestamp: 1 },
		{ role: "user", content: "In one sentence, what does a FIFO do?", timestamp: 2 },
		{ role: "assistant", content: [{ type: "text", text: "a".repeat(600) }], timestamp: 3 },
		current, ...call("c1"), ...call("c2"),
	] as AgentMessage[];
	const result = fitContext(messages, { budget: 200, keep: [current] });
	expect(result).toContain(current);
	expect(result.indexOf(current)).toBeLessThan(result.findIndex((m) => m.role === "toolResult"));
	// The earlier turn's long reply goes; the session's first request and the current one stay.
	expect(result).not.toContain(messages[2]);
	expect(result[1]).toBe(messages[1]);
});
