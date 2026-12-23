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

// RFSoC board (all ten recorded cut-offs, t03 and t05): a call body that repeats one step dozens of times runs to the reply
// limit, about a minute each. The reader stops it once the repetition is clear; the call is then a cut-off call.
describe("a runaway repetition in a streamed call", () => {
	const stream = (head: string, line: (i: number) => string, n: number) => sse([delta({ content: head }), ...Array.from({ length: n }, (_, i) => delta({ content: line(i) })), delta({ content: "@end\n" }, { finish_reason: "stop" }), DONE]);
	it("stops a multi-line counting step and an exact repeat after 40, as cut off", async () => {
		const counting = await readReply(stream("@tool tb_checks\npath: tb.v\n---\n", (i) => `\td = ${i}; en = 1; tick;\n\tcheck_hex("q", q, ${i});\n`, 200));
		expect(counting).toMatchObject({ finish: "length", generationStopped: "repetition" });
		expect(counting.text.split("check_hex").length - 1).toBeLessThan(60);
		const exact = await readReply(stream("@tool edit_text\npath: tb.v\n---\n", () => "tick; check(\"q\", q, 0);\n", 200));
		expect(exact).toMatchObject({ finish: "length", generationStopped: "repetition" });
	});
	it("lets a one-line table of 100 entries, a data file and a plain answer run", async () => {
		const table = await readReply(stream("@tool write_file\npath: rom.v\n---\n", (i) => `\t8'd${i}: y = 8'd${(i * 7) % 256};\n`, 100));
		expect(table.finish).toBe("stop");
		expect(table.generationStopped).toBeUndefined();
		const data = await readReply(stream("@tool write_file\npath: init.mem\n---\n", () => "00\n", 200));
		expect(data.finish).toBe("stop");
		const answer = await readReply(sse([delta({ content: Array.from({ length: 80 }, (_, i) => `| reg${i} | 0x${i} |\n`).join("") }, { finish_reason: "stop" }), DONE]));
		expect(answer.finish).toBe("stop");
	});
	// Review 2026-12-22: legitimate HDL often repeats one shape: ROMs, coefficient tables, generated case items. Values that
	// do not move by a constant step are data, never a runaway, whatever the length or literal style.
	it("lets long lookup tables, hex ROMs and multi-line coefficient blocks run, and still stops counts and exact repeats", async () => {
		const sine = (i: number) => Math.round(127.5 + 127.5 * Math.sin((2 * Math.PI * i) / 256));
		const decimal = await readReply(stream("@tool write_file\npath: sine_rom.v\n---\n", (i) => `\t8'd${i}: y = 8'd${sine(i)};\n`, 256));
		expect(decimal).toMatchObject({ finish: "stop" });
		expect(decimal.generationStopped).toBeUndefined();
		const hex = await readReply(stream("@tool write_file\npath: rom.v\n---\n", (i) => `\t8'h${i.toString(16).padStart(2, "0")}: y = 16'h${((i * i * 2654435761) >>> 16).toString(16).padStart(4, "0")};\n`, 256));
		expect(hex.generationStopped).toBeUndefined();
		const coefficients = await readReply(stream("@tool write_file\npath: fir.v\n---\n", (i) => `\tassign tap[${i}] =\n\t\t18'sd${(i * i * 37) % 9001};\n`, 120));
		expect(coefficients.generationStopped).toBeUndefined();
		const vhdl = await readReply(stream("@tool edit_text\npath: lut.vhd\n---\n", (i) => `\t${i} => x"${((i * 2654435761) >>> 24).toString(16).padStart(2, "0")}",\n`, 200));
		expect(vhdl.generationStopped).toBeUndefined();
		// A plain count in hex and an exact clock toggle are still runaways.
		const hexCount = await readReply(stream("@tool tb_checks\npath: tb.v\n---\n", (i) => `\td = 8'h${i.toString(16)}; tick;\n\tcheck_hex("q", q, 8'h${i.toString(16)});\n`, 200));
		expect(hexCount.generationStopped).toBe("repetition");
		const clock = await readReply(stream("@tool write_file\npath: tb.v\n---\n", () => "\tclk = 1; #5;\n\tclk = 0; #5;\n", 200));
		expect(clock.generationStopped).toBe("repetition");
	});
	it("stops a long exact cycle and a repeat after a few opening cases, but not one instance block per channel", async () => {
		// t03 c7880aa4-s2: a 10-line cycle of five cases, repeated until the reply limit.
		const cases = [[0, 0, 0], [1, 1, 0], [0, 1, 5], [0, 0, 0], [1, 0, 0]];
		const cycle = cases.map(([reset, en, q]) => `\td = 5; en = ${en}; reset = ${reset}; tick;\n\tcheck_hex("q", q, ${q});\n`).join("");
		const cycled = await readReply(stream("@tool tb_checks\npath: tb.v\n---\n", () => cycle, 30));
		expect(cycled.generationStopped).toBe("repetition");
		// t03 r3: two different opening checks, then one 3-line step repeated.
		const opening = "\ttick;\n\tcheck(\"q\", q, 1'd0);\n\tcheck(\"q\", q, 1'd0);\n";
		const settled = await readReply(stream(`@tool tb_checks\npath: tb.v\n---\n${opening}`, () => "\ttick;\n\tcheck(\"q\", q, 1'd1);\n\tcheck(\"q\", q, 1'd1);\n", 100));
		expect(settled.generationStopped).toBe("repetition");
		// t05 c6d8-s3: a count written as 5'b22, 5'b23 ... that wraps from 31 to 0.
		const wrapped = await readReply(stream("@tool write_file\npath: tb.sv\n---\n", (i) => `\tcounter = 5'b${(i + 20) % 32};\n\t#10;\n`, 80));
		expect(wrapped.generationStopped).toBe("repetition");
		const channels = await readReply(stream("@tool write_file\npath: top.v\n---\n", (i) => [`\tadc_channel #(.ID(${i})) u_ch${i} (`, "\t\t.clk(clk),", "\t\t.rst(rst),", `\t\t.din(din[${16 * i + 15}:${16 * i}]),`, `\t\t.dout(dout_${i})`, "\t);", ""].join("\n"), 16));
		expect(channels.generationStopped).toBeUndefined();
	});
});
