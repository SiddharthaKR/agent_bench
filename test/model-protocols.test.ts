import { describe, expect, it, vi } from "vitest";
import { completeCallInReasoning, createStreamFn, makeModel, nativeToolList, readReply } from "../src/model.ts";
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

describe("a tool call written only in the thinking", () => {
	const tools = [{ name: "run_shell", summary: "", args: [{ name: "command", type: "string" as const, required: false, help: "" }], body: { help: "" } }];
	const call = "@tool run_shell\ncommand: ls -la\n@end";
	const loop = "\n\nDone.\n\nOK. Sending.\n\nHere.".repeat(40);

	it("runs the call once the model keeps thinking well past it, without waiting for the loop to end", async () => {
		let read = 0;
		const chunks = [delta({ reasoning_content: "I'll list files.\n" + call }), ...Array.from({ length: 200 }, () => delta({ reasoning_content: loop.slice(0, 40) }))];
		const reply = await readReply(sse(chunks), () => { read++; }, undefined, (reasoning) => completeCallInReasoning(reasoning, tools));
		expect(reply.generationStopped).toBe("reasoning_tool");
		expect(parseReply(reply.text)).toMatchObject({ kind: "call", call: { name: "run_shell", args: { command: "ls -la" } } });
		expect(read).toBeLessThan(200);
	});

	it("leaves a call that is still being drafted, a broken call, or a visible answer alone", () => {
		expect(completeCallInReasoning("draft:\n" + call + "\nhmm", tools)).toBeUndefined();
		expect(completeCallInReasoning("@tool nope\nx: 1\n@end" + loop, tools)).toBeUndefined();
		expect(completeCallInReasoning(call + loop, tools)).toBe(call);
	});
});
