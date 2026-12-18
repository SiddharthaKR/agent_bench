import { describe, expect, it, vi } from "vitest";
import { createStreamFn, makeModel, nativeToolList, readReply } from "../src/model.ts";
import { INVALID_CALL, parseReply } from "../src/protocol.ts";
import type { ToolHelp, TraceWriter } from "../src/types.ts";

function sse(chunks: string[]): Response {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
	return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
const delta = (d: object, extra: object = {}) => `data: ${JSON.stringify({ choices: [{ delta: d, ...extra }] })}\n\n`;
const DONE = "data: [DONE]\n\n";

const tools = [
	{ name: "read_file", summary: "Read a file.", args: [{ name: "path", type: "string", required: true, help: "file path" }] },
	{ name: "write_file", summary: "Write a file.", args: [{ name: "path", type: "string", required: true, help: "file path" }], body: { help: "the full file text" } },
] as unknown as ToolHelp[];
const trace = { write: () => {} } as unknown as TraceWriter;
const ctx = { messages: [{ role: "user" as const, content: "hi", timestamp: 0 }] } as unknown as Parameters<ReturnType<typeof createStreamFn>>[1];

type Block = { type: string; name?: string; text?: string; arguments?: Record<string, unknown> };
async function runTurn(server: { baseUrl: string; model: string; nativeTools?: boolean }, response: Response, traceOut?: unknown[]) {
	const bodies: Record<string, unknown>[] = [];
	const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
		bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
		return response;
	}) as unknown as typeof fetch;
	const t = traceOut ? ({ write: (e: unknown) => traceOut.push(e) } as unknown as TraceWriter) : trace;
	const events: { type: string; message?: { content: Block[]; stopReason: string }; error?: { errorMessage?: string } }[] = [];
	for await (const event of await createStreamFn({ server, serverId: "s", speculativeDecoding: false, tools, trace: t, fetchFn })(makeModel(server), ctx)) events.push(event as never);
	const end = events.at(-1)!;
	return { bodies, end, content: end.message?.content ?? [] };
}

describe("REL2-P protocol fixtures", () => {
	it("1. sends native tools for an explicit nativeTools server option, with the gpt-oss model id as fallback", async () => {
		const placeholder = { baseUrl: "http://h:1234/v1", model: "SET-THE-LM-STUDIO-MODEL-ID" };
		expect(nativeToolList(placeholder, tools)).toBeUndefined();
		expect(nativeToolList({ ...placeholder, nativeTools: true }, tools)).toHaveLength(2);
		expect(nativeToolList({ ...placeholder, model: "openai/gpt-oss-20b" }, tools)).toHaveLength(2);
		expect(nativeToolList({ ...placeholder, model: "qwen3-coder-next-mlx" }, tools)).toHaveLength(2);
		expect(nativeToolList({ ...placeholder, model: "openai/gpt-oss-20b", nativeTools: false }, tools)).toBeUndefined();
		const { bodies } = await runTurn({ ...placeholder, nativeTools: true }, sse([delta({ content: "done" }, { finish_reason: "stop" }), DONE]));
		expect(bodies[0]!.tools).toHaveLength(2);
	});

	it("2. a tool name repeated in every delta stays read_file", async () => {
		const reply = await readReply(sse([
			delta({ tool_calls: [{ index: 0, id: "c1", function: { name: "read_file", arguments: "{\"pa" } }] }),
			delta({ tool_calls: [{ index: 0, function: { name: "read_file", arguments: "th\":\"a.v\"}" } }] }, { finish_reason: "tool_calls" }),
			DONE,
		]));
		const parsed = parseReply(reply.text);
		expect(parsed.kind === "call" && parsed.call).toMatchObject({ name: "read_file", args: { path: "a.v" } });
	});

	it("3. runs the first of several tool calls and tells the model the others were not run", async () => {
		const { content } = await runTurn({ baseUrl: "http://h:1234/v1", model: "m" }, sse([
			delta({ tool_calls: [{ index: 0, id: "a", function: { name: "read_file", arguments: "{\"path\":\"a.v\"}" } }] }),
			delta({ tool_calls: [{ index: 1, id: "b", function: { name: "read_file", arguments: "{\"path\":\"b.v\"}" } }, { index: 2, id: "c", function: { name: "write_file", arguments: "{}" } }] }, { finish_reason: "tool_calls" }),
			DONE,
		]));
		const calls = content.filter((b) => b.type === "toolCall");
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ name: "read_file", arguments: { path: "a.v" } });
		const note = content.find((b) => b.type === "text")?.text ?? "";
		expect(note).toMatch(/not run/i);
		expect(note).toContain("read_file");
		expect(note).toContain("write_file");
	});

	it("4. </think> with no opening tag keeps the reasoning out of the visible text", async () => {
		const reply = await readReply(sse([
			delta({ content: "plan A, then " }),
			delta({ content: "plan B</thi" }),
			delta({ content: "nk>\n@tool read_file\npath: x\n@end" }, { finish_reason: "stop" }),
			DONE,
		]));
		expect(reply.reasoning).toBe("plan A, then plan B");
		expect(parseReply(reply.text)).toMatchObject({ kind: "call", call: { name: "read_file", args: { path: "x" } } });
		const json = await readReply(Response.json({ choices: [{ message: { content: "why</think>answer" } }] }));
		expect(json.reasoning).toBe("why");
		expect(json.text).toBe("answer");
		// A literal tag inside a tool body is not reasoning.
		const body = await readReply(sse([delta({ content: "@tool write_file\npath: a\n---\n</think>\n@end" }), DONE]));
		expect(body.reasoning).toBe("");
		expect(body.text).toContain("</think>");
	});

	it("5. an error object inside the stream surfaces as an error, not an empty reply", async () => {
		const error = `data: ${JSON.stringify({ error: { message: "Context size exceeded", type: "server_error" } })}\n\n`;
		const reply = await readReply(sse([delta({ content: "par" }), error, DONE]));
		expect(reply.error).toBe("Context size exceeded");
		const traceOut: unknown[] = [];
		const { end } = await runTurn({ baseUrl: "http://h:1234/v1", model: "m" }, sse([error, DONE]), traceOut);
		expect(end.type).toBe("error");
		expect(end.error?.errorMessage).toContain("Context size exceeded");
		expect(traceOut).toContainEqual(expect.objectContaining({ type: "model_error" }));
		const json = await runTurn({ baseUrl: "http://h:1234/v1", model: "m" }, Response.json({ error: "model crashed" }));
		expect(json.end.error?.errorMessage).toContain("model crashed");
	});

	it("6. arguments cut off by finish_reason length become an invalid-call retry, not a crash or a half call", async () => {
		const cut = "{\"path\":\"rtl/a.sv\",\"content\":\"module a;\\nassign";
		const { content, end } = await runTurn({ baseUrl: "http://h:1234/v1", model: "m" }, sse([
			delta({ tool_calls: [{ index: 0, id: "a", function: { name: "write_file", arguments: cut } }] }, { finish_reason: "length" }),
			DONE,
		]));
		expect(end.type).toBe("done");
		expect(end.message?.stopReason).toBe("toolUse");
		const call = content.find((b) => b.type === "toolCall");
		expect(call).toMatchObject({ name: INVALID_CALL });
		expect(String(call?.arguments?.problem)).toMatch(/cut off|too long|length/i);
		expect(String(call?.arguments?.problem)).toContain("write_file");
	});
});

describe("REL2-QA10 a tool call written only in the thinking is never run", () => {
	const draft = "@tool write_file\npath: rtl/top.sv\n---\nmodule top; endmodule\n@end";
	const shell = "@tool read_file\npath: secrets.txt\n@end";
	const rejected = (call: string) => `For example I could send:\n${call}\nNo. That would overwrite the user's file, so I will not do it.` + " I will only explain instead.".repeat(15);
	const toolCalls = (content: Block[]) => content.filter((b) => b.type === "toolCall" && b.name !== INVALID_CALL);
	// Chunk boundaries vary: the whole thought at once, 7-character pieces and 61-character pieces.
	const splits = [10_000, 7, 61];
	const chunked = (text: string, size: number) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));

	for (const nativeTools of [false, true]) {
		for (const size of splits) {
			it(`keeps the visible no-edit answer and dispatches nothing (native tools ${nativeTools}, chunks of ${size})`, async () => {
				const { end, content } = await runTurn({ baseUrl: "http://h:1234/v1", model: "qwen3.5", nativeTools }, sse([
					...chunked(rejected(draft), size).map((piece) => delta({ reasoning_content: piece })),
					delta({ content: "I left rtl/top.sv unchanged." }, { finish_reason: "stop" }),
					DONE,
				]));
				expect(toolCalls(content)).toEqual([]);
				expect(end.message?.stopReason).toBe("stop");
				expect(content.find((b) => b.type === "text")?.text).toBe("I left rtl/top.sv unchanged.");
			});
		}
	}

	for (const [label, call] of [["write_file", draft], ["read_file", shell], ["harmony", 'commentary to=functions.write_file json {"path":"rtl/top.sv","content":"x"}'], ["hermes", '<tool_call>{"name": "write_file", "arguments": {"path": "rtl/top.sv", "content": "x"}}</tool_call>']] as const) {
		it(`an empty visible reply after a ${label} draft in the thinking becomes the bounded empty-reply retry, not a call`, async () => {
			const { content } = await runTurn({ baseUrl: "http://h:1234/v1", model: "openai/gpt-oss-20b" }, sse([delta({ reasoning_content: `Maybe:\n${call}` }), delta({ content: "" }, { finish_reason: "stop" }), DONE]));
			expect(toolCalls(content)).toEqual([]);
			const retry = content.find((b) => b.type === "toolCall");
			expect(retry?.name).toBe(INVALID_CALL);
			expect(String(retry?.arguments?.raw)).toBe("(empty reply)");
			expect(JSON.stringify(retry)).not.toContain("rtl/top.sv");
		});
	}

	it("a looping thought with a complete call keeps streaming and is not cut off into a call", async () => {
		const loop = "\n\nDone.\n\nOK. Sending.\n\nHere.".repeat(40);
		const reply = await readReply(sse([delta({ reasoning_content: "I'll list files.\n" + draft }), ...Array.from({ length: 50 }, () => delta({ reasoning_content: loop.slice(0, 40) })), DONE]));
		expect(reply.generationStopped).toBeUndefined();
		expect(reply.text).toBe("");
	});

	it("a rejected draft followed by a different explicit call runs only the explicit call, once", async () => {
		const { content } = await runTurn({ baseUrl: "http://h:1234/v1", model: "qwen3.5" }, sse([
			delta({ reasoning_content: rejected(draft) }),
			delta({ content: "@tool read_file\npath: rtl/top.sv\n@end" }, { finish_reason: "stop" }),
			DONE,
		]));
		expect(toolCalls(content)).toEqual([expect.objectContaining({ name: "read_file", arguments: { path: "rtl/top.sv" } })]);
	});

	it("an explicit native tool event still runs (GPT-OSS / Qwen native)", async () => {
		const { content } = await runTurn({ baseUrl: "http://h:1234/v1", model: "openai/gpt-oss-20b" }, sse([
			delta({ reasoning_content: rejected(draft) }),
			delta({ tool_calls: [{ index: 0, id: "c", function: { name: "read_file", arguments: "{\"path\":\"a.v\"}" } }] }, { finish_reason: "tool_calls" }),
			DONE,
		]));
		expect(toolCalls(content)).toEqual([expect.objectContaining({ name: "read_file", arguments: { path: "a.v" } })]);
	});

	it("a cancelled stream with a draft in the thinking dispatches nothing", async () => {
		const controller = new AbortController();
		const encoder = new TextEncoder();
		const body = new ReadableStream<Uint8Array>({
			start(c) {
				c.enqueue(encoder.encode(delta({ reasoning_content: rejected(draft) })));
				controller.abort();
				c.error(new Error("aborted"));
			},
		});
		const server = { baseUrl: "http://h:1234/v1", model: "qwen3.5" };
		const fetchFn = (async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
		const events: { type: string; message?: { content: Block[] } }[] = [];
		for await (const event of await createStreamFn({ server, serverId: "s", speculativeDecoding: false, tools, trace, fetchFn })(makeModel(server), ctx, { signal: controller.signal } as never)) events.push(event as never);
		expect(events.at(-1)?.type).toBe("error");
		expect(events.flatMap((e) => e.message?.content ?? []).filter((b) => b.type === "toolCall")).toEqual([]);
	});
});
