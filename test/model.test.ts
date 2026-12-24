import { describe, expect, it, vi } from "vitest";
import { checkCall, createStreamFn, makeModel, readReply, toChatMessages } from "../src/model.ts";
import { INVALID_CALL, parseReply } from "../src/protocol.ts";
import { clearSpeculativeCache } from "../src/speculative.ts";
import type { ToolHelp } from "../src/types.ts";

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

describe("readReply", () => {
	it("joins streamed text, thinking, usage and finish reason", async () => {
		const reply = await readReply(
			sse([
				delta({ reasoning: "Read the " }),
				delta({ reasoning: "spec first." }),
				delta({ content: "@tool read_file\n" }),
				delta({ content: "path: spec.md\n@end" }, { finish_reason: "stop" }),
				`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 9, total_tokens: 49 } })}\n\n`,
				"data: [DONE]\n\n",
			]),
		);
		expect(reply.text).toBe("@tool read_file\npath: spec.md\n@end");
		expect(reply.reasoning).toBe("Read the spec first.");
		expect(reply.finish).toBe("stop");
		expect(reply.usage).toEqual({ prompt_tokens: 40, completion_tokens: 9, total_tokens: 49 });
	});

	it.each([
		["gpt-oss", [delta({ reasoning_content: "Inspect spec.md." }), delta({ content: "@tool read_file\npath: spec.md\n@end" })]],
		["Qwen", [" <th", "ink>Inspect spec.md.</th", "ink>\n@tool read_file\npath: spec.md\n@end"].map(content => delta({ content }))],
	] as const)("parses the %s tool call after reasoning", async (_, chunks) => {
		const reply = await readReply(sse([...chunks]));
		expect(reply.reasoning).toBe("Inspect spec.md.");
		expect(parseReply(reply.text)).toMatchObject({ kind: "call", notes: "", call: { name: "read_file", args: { path: "spec.md" } } });
	});

	it("extracts the Qwen raw answer after a draft in its think block", async () => {
		const draft = "[BEGIN]\nmodule draft; endmodule\n[DONE]";
		const answer = "[BEGIN]\nmodule TopModule; endmodule\n[DONE]";
		const reply = await readReply(Response.json({ choices: [{ message: { content: "<think>" + draft + "</think>\n" + answer } }] }));
		expect(reply.reasoning).toBe(draft);
		expect(reply.text.trim()).toBe(answer);
	});

	it("handles an event split across network chunks and a missing final newline", async () => {
		const whole = delta({ content: "hello " }) + delta({ content: "world" }).trimEnd();
		const cut = Math.floor(whole.length / 3);
		const reply = await readReply(sse([whole.slice(0, cut), whole.slice(cut, cut * 2), whole.slice(cut * 2)]));
		expect(reply.text).toBe("hello world");
	});

	it("ignores comment lines and lines that are not JSON", async () => {
		const reply = await readReply(sse([": keep-alive\n\n", "data: not json\n\n", delta({ content: "ok" })]));
		expect(reply.text).toBe("ok");
	});

	it("accepts a plain JSON answer", async () => {
		const response = new Response(
			JSON.stringify({ choices: [{ message: { content: "Done.", reasoning_content: "thinking" }, finish_reason: "stop" }], usage: { prompt_tokens: 5 } }),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
		expect(await readReply(response)).toEqual({ text: "Done.", reasoning: "thinking", usage: { prompt_tokens: 5 }, finish: "stop" });
	});
});

describe("checkCall", () => {
	const tools: ToolHelp[] = [
		{
			name: "replace_lines",
			summary: "",
			args: [
				{ name: "path", type: "string", required: true, help: "" },
				{ name: "from", type: "number", required: true, help: "" },
				{ name: "to", type: "number", required: true, help: "" },
			],
			body: { help: "" },
		},
		{ name: "read_file", summary: "", args: [{ name: "path", type: "string", required: true, help: "" }] },
	];

	it("converts number arguments and passes the text as content", () => {
		expect(checkCall({ name: "replace_lines", args: { path: "a.v", from: "3", to: "5" }, body: "x" }, tools)).toEqual({
			ok: true,
			args: { path: "a.v", from: 3, to: 5, content: "x" },
		});
	});

	it("names the missing argument", () => {
		expect(checkCall({ name: "replace_lines", args: { path: "a.v", from: "3" } }, tools)).toEqual({
			ok: false,
			problem: 'replace_lines needs a "to: ..." line.',
		});
	});

	it("rejects a number that is not a number", () => {
		const result = checkCall({ name: "replace_lines", args: { path: "a.v", from: "three", to: "5" } }, tools);
		expect(result).toEqual({ ok: false, problem: 'replace_lines: "from" must be a number, got "three".' });
	});

	it("lists the real tools when the name is unknown", () => {
		const result = checkCall({ name: "open_file", args: {} }, tools);
		expect(result).toEqual({ ok: false, problem: 'There is no tool named "open_file". The tools are: replace_lines, read_file.' });
	});

	it("says a block-design Tcl command written as a tool call goes in bd_apply's body, only when bd_apply is offered", () => {
		const withBd = [...tools, { name: "bd_apply", args: [] }] as typeof tools;
		expect(checkCall({ name: "get_bd_pins", args: {} }, withBd)).toEqual({ ok: false, problem: 'There is no tool named "get_bd_pins". get_bd_pins is a Vivado Tcl command, not a tool: write it inside the Tcl body of bd_apply (after ---). The tools are: replace_lines, read_file, bd_apply.' });
		expect(checkCall({ name: "get_bd_pins", args: {} }, tools)).toEqual({ ok: false, problem: 'There is no tool named "get_bd_pins". The tools are: replace_lines, read_file.' });
		expect((checkCall({ name: "open_file", args: {} }, withBd) as { problem: string }).problem).not.toContain("Vivado Tcl");
		// SE4: with bd_edit offered, the list comes first.
		const withEdit = [...tools, { name: "bd_edit", args: [] }, { name: "bd_apply", args: [] }] as typeof tools;
		expect((checkCall({ name: "connect_bd_net", args: {} }, withEdit) as { problem: string }).problem).toContain("connect_bd_net is a Vivado Tcl command, not a tool: write the change as a bd_edit list (add, set, connect, disconnect), or put the Tcl inside the body of bd_apply (after ---).");
	});

	it("ignores an empty --- section on a tool without text but rejects real text", () => {
		expect(checkCall({ name: "read_file", args: { path: "a.v" }, body: "\n" }, tools)).toEqual({ ok: true, args: { path: "a.v" } });
		expect(checkCall({ name: "read_file", args: { path: "a.v" }, body: "module" }, tools).ok).toBe(false);
	});
});

describe("toChatMessages", () => {
	it("merges two user messages in a row so roles always alternate", () => {
		const out = toChatMessages([
			{ role: "system", content: "sys", timestamp: 0 },
			{ role: "user", content: "first", timestamp: 0 },
			{ role: "user", content: "second", timestamp: 0 },
		]);
		expect(out).toEqual([
			{ role: "system", content: "sys" },
			{ role: "user", content: "first\n\nsecond" },
		]);
	});
});

describe("native tool calls", () => {
	// Gemma on Ollama/LM Studio sometimes answers with the server's own tool_calls instead of an @tool
	// block (finish_reason "tool_calls"); that call used to be dropped and the turn ended.
	it("turns a streamed native tool call into an @tool block", async () => {
		const reply = await readReply(sse([
			delta({ content: "I will read it.\n" }),
			delta({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read_file", arguments: "" } }] }),
			delta({ tool_calls: [{ index: 0, function: { arguments: "{\"path\": \"docs/" } }] }),
			delta({ tool_calls: [{ index: 0, function: { arguments: "ARCHITECTURE.md\"}" } }] }, { finish_reason: "tool_calls" }),
			"data: [DONE]\n\n",
		]));
		expect(reply.finish).toBe("tool_calls");
		const parsed = parseReply(reply.text);
		expect(parsed.kind).toBe("call");
		expect(parsed.kind === "call" && parsed.call).toMatchObject({ name: "read_file", args: { path: "docs/ARCHITECTURE.md" } });
	});

	it("puts multi-line text in the --- body and handles a plain JSON reply", async () => {
		const json = new Response(JSON.stringify({ choices: [{ message: { content: "", tool_calls: [{ function: { name: "write_file", arguments: JSON.stringify({ path: "a.txt", content: "one\ntwo" }) } }] }, finish_reason: "tool_calls" }] }), { headers: { "content-type": "application/json" } });
		const parsed = parseReply((await readReply(json)).text);
		expect(parsed.kind === "call" && parsed.call).toMatchObject({ name: "write_file", args: { path: "a.txt" }, body: "one\ntwo" });
	});

	it("keeps an @tool block the model wrote itself and ignores the native call then", async () => {
		const reply = await readReply(sse([
			delta({ content: "@tool read_file\npath: a.v\n@end" }),
			delta({ tool_calls: [{ index: 0, function: { name: "read_file", arguments: "{\"path\":\"b.v\"}" } }] }),
			"data: [DONE]\n\n",
		]));
		expect(reply.text).toBe("@tool read_file\npath: a.v\n@end");
	});
});

describe("createStreamFn speculative decoding", () => {
	const trace = { write: () => {} } as unknown as import("../src/types.ts").TraceWriter;
	const ctx = { messages: [{ role: "user" as const, content: "hi", timestamp: 0 }] } as unknown as Parameters<ReturnType<typeof createStreamFn>>[1];

	async function drain(stream: ReturnType<ReturnType<typeof createStreamFn>>): Promise<void> {
		for await (const _ of await stream) { /* drain */ }
	}

	it("turns gpt-oss Harmony and Qwen native calls into real tool calls, but never a reasoning-only draft (REL2-QA10)", async () => {
		const tools = [{ name: "read_file", summary: "Read a file.", args: [{ name: "path", type: "string", required: true, help: "file path" }] }] as unknown as import("../src/types.ts").ToolHelp[];
		const server = { baseUrl: "http://localhost:1234/v1", model: "openai/gpt-oss-120b" };
		const replies = [
			sse([delta({ content: "<|channel|>commentary to=functions.read_file <|constrain|>json<|message|>{\"path\":\"rtl/a.sv\"}<|call|>" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]),
			sse([delta({ reasoning: "Read it first.\n@tool read_file\npath: rtl/b.sv\n@end" }), delta({ content: "" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]),
			sse([delta({ content: "<tool_call>\n{\"name\": \"read_file\", \"arguments\": {\"path\": \"rtl/c.sv\"}}\n</tool_call>" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]),
			sse([delta({ content: "<tool_call>\n<function=read_file>\n<parameter=path>\nrtl/d.sv\n</parameter>\n</function>\n</tool_call>" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]),
		];
		// The reasoning-only draft (rtl/b.sv) is the bounded empty-reply retry, not a read.
		const paths = ["rtl/a.sv", undefined, "rtl/c.sv", "rtl/d.sv"];
		for (const [i, response] of replies.entries()) {
			const fetchFn = vi.fn(async () => response) as unknown as typeof fetch;
			const streamFn = createStreamFn({ server, serverId: "oss", speculativeDecoding: false, tools, trace, fetchFn });
			const messages: unknown[] = [];
			for await (const event of await streamFn(makeModel(server), ctx)) messages.push((event as { message?: unknown; partial?: unknown }).message ?? (event as { partial?: unknown }).partial);
			const last = messages.filter(Boolean).at(-1) as { content: { type: string; name?: string; arguments?: Record<string, unknown> }[] };
			const call = last.content.find((c) => c.type === "toolCall");
			if (paths[i]) expect(call).toMatchObject({ name: "read_file", arguments: { path: paths[i] } });
			else expect(call).toMatchObject({ name: INVALID_CALL, arguments: { raw: "(empty reply)" } });
		}
	});

	it("lists the tools natively for gpt-oss only, and reads its call back from tool_calls", async () => {
		const tools = [
			{ name: "read_file", summary: "Read a file.", args: [{ name: "path", type: "string", required: true, help: "file path" }] },
			{ name: "write_file", summary: "Write a file.", args: [{ name: "path", type: "string", required: true, help: "file path" }], body: { help: "the full file text" } },
		] as unknown as import("../src/types.ts").ToolHelp[];
		const bodies: Record<string, unknown>[] = [];
		const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
			bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			// LM Studio with tools listed: an empty reply text and the call in tool_calls.
			return sse([delta({ reasoning: "Use read_file." }), delta({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "rtl/TopModule.sv", content: "module TopModule;\nendmodule" }) } }] }, { finish_reason: "tool_calls" }), "data: [DONE]\n\n"]);
		}) as unknown as typeof fetch;
		const oss = { baseUrl: "http://localhost:1234/v1", model: "gpt-oss-120b" };
		const messages: unknown[] = [];
		for await (const event of await createStreamFn({ server: oss, serverId: "mac", speculativeDecoding: false, tools, trace, fetchFn })(makeModel(oss), ctx)) messages.push((event as { message?: unknown }).message);
		const last = messages.filter(Boolean).at(-1) as { content: { type: string; name?: string; arguments?: Record<string, unknown> }[] };
		expect(last.content.find((c) => c.type === "toolCall")).toMatchObject({ name: "write_file", arguments: { path: "rtl/TopModule.sv", content: "module TopModule;\nendmodule" } });
		expect(bodies[0]!.tools).toEqual([
			{ type: "function", function: { name: "read_file", description: "Read a file.", parameters: { type: "object", properties: { path: { type: "string", description: "file path" } }, required: ["path"] } } },
			{ type: "function", function: { name: "write_file", description: "Write a file.", parameters: { type: "object", properties: { path: { type: "string", description: "file path" }, content: { type: "string", description: "the full file text" } }, required: ["path", "content"] } } },
		]);

		const gemma = { baseUrl: "http://localhost:1234/v1", model: "gemma-4-31b-it" };
		await drain(createStreamFn({ server: gemma, serverId: "mac", speculativeDecoding: false, tools, trace, fetchFn })(makeModel(gemma), ctx));
		expect(bodies[1]).not.toHaveProperty("tools");
	});

	it("never probes and never sends draft_model when speculativeDecoding is off", async () => {
		clearSpeculativeCache();
		const bodies: Record<string, unknown>[] = [];
		const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
			if (init?.body) bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
			return sse([delta({ content: "hello" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]);
		}) as unknown as typeof fetch;

		const server = { baseUrl: "http://localhost:1234/v1", model: "qwen2.5-coder-32b", draftModel: "qwen2.5-coder-1.5b" };
		const streamFn = createStreamFn({ server, serverId: "mac", speculativeDecoding: false, tools: [], trace, fetchFn });
		await drain(streamFn(makeModel(server), ctx));

		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(bodies[0]).not.toHaveProperty("draft_model");
	});

	it("caps the reply at 4096 tokens on local Ollama unless configured, never on other servers", async () => {
		const sent = async (server: { baseUrl: string; model: string; maxTokens?: number; extra?: Record<string, unknown> }) => {
			const bodies: Record<string, unknown>[] = [];
			const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
				bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
				return sse([delta({ content: "ok" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]);
			}) as unknown as typeof fetch;
			await drain(createStreamFn({ server, serverId: "s", speculativeDecoding: false, tools: [], trace, fetchFn })(makeModel(server), ctx));
			return bodies[0];
		};
		expect((await sent({ baseUrl: "http://localhost:11434/v1", model: "gemma" }))?.max_tokens).toBe(4096);
		expect((await sent({ baseUrl: "http://127.0.0.1:11434/v1", model: "gemma" }))?.max_tokens).toBe(4096);
		expect((await sent({ baseUrl: "http://localhost:11434/v1", model: "gemma", maxTokens: 2000 }))?.max_tokens).toBe(2000);
		expect((await sent({ baseUrl: "http://localhost:11434/v1", model: "gemma", extra: { max_tokens: 1500 } }))?.max_tokens).toBe(1500);
		expect(await sent({ baseUrl: "http://localhost:1234/v1", model: "gemma" })).not.toHaveProperty("max_tokens");
		expect(await sent({ baseUrl: "https://api.example.com/v1", model: "big" })).not.toHaveProperty("max_tokens");
	});

	it("sends think false only when the model profile opts out", async () => {
		const bodies: Record<string, unknown>[] = [];
		const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
			bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			return sse([delta({ content: "ok" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]);
		}) as unknown as typeof fetch;
		const server = { baseUrl: "http://localhost:1234/v1", model: "qwen3", think: false };
		await drain(createStreamFn({ server, serverId: "local", speculativeDecoding: false, tools: [], trace, fetchFn })(makeModel(server), ctx));
		expect(bodies[0]).toMatchObject({think:false});
		expect(bodies[0]).not.toHaveProperty("reasoning_effort");
	});

	it("REL3-A6: also sends reasoning_effort none to Ollama, whose OpenAI endpoint ignores think", async () => {
		const sent = async (server: { baseUrl: string; model: string; think?: boolean; lmStudio?: boolean; extra?: Record<string, unknown> }) => {
			const bodies: Record<string, unknown>[] = [];
			const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
				bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
				return sse([delta({ content: "ok" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]);
			}) as unknown as typeof fetch;
			await drain(createStreamFn({ server, serverId: "s", speculativeDecoding: false, tools: [], trace, fetchFn })(makeModel(server), ctx));
			return bodies[0];
		};
		expect(await sent({ baseUrl: "http://localhost:11434/v1", model: "qwen3-8b-ctx16k", think: false })).toMatchObject({ think: false, reasoning_effort: "none" });
		expect(await sent({ baseUrl: "http://gpu-box.lan:11434/v1", model: "gemma4:12b", think: false })).toMatchObject({ reasoning_effort: "none" });
		// An explicit setting in extra wins; without think: false nothing is added.
		expect(await sent({ baseUrl: "http://localhost:11434/v1", model: "gpt-oss:20b", think: false, extra: { reasoning_effort: "low" } })).toMatchObject({ reasoning_effort: "low" });
		expect(await sent({ baseUrl: "http://localhost:11434/v1", model: "qwen3:8b" })).not.toHaveProperty("reasoning_effort");
		// Other servers keep the existing body.
		expect(await sent({ baseUrl: "https://api.example.com/v1", model: "big", think: false })).not.toHaveProperty("reasoning_effort");
		// REL3-LM1: an explicit LM Studio hint wins over an Ollama-looking URL, so no Ollama-only field reaches LM Studio.
		expect(await sent({ baseUrl: "http://gpu-box.lan/ollama-migrated/v1", lmStudio: true, model: "openai/gpt-oss-20b", think: false })).not.toHaveProperty("reasoning_effort");
	});

	it("sends draft_model only when compatible and reports status once when incompatible", async () => {
		clearSpeculativeCache();
		const bodies: Record<string, unknown>[] = [];
		const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
			if (String(url).endsWith("/models")) {
				return new Response(JSON.stringify({ data: [{ id: "qwen2.5-coder-32b" }, { id: "qwen2.5-coder-1.5b" }] }), { status: 200 });
			}
			const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
			if (parsed.max_tokens === 1) return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
			bodies.push(parsed);
			return sse([delta({ content: "hello" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]);
		}) as unknown as typeof fetch;

		const statuses: { active: boolean; draftModel?: string; statusLine?: string }[] = [];
		const server = { baseUrl: "http://localhost:1234/v1", model: "qwen2.5-coder-32b", draftModel: "qwen2.5-coder-1.5b" };
		const streamFn = createStreamFn({
			server,
			serverId: "mac",
			speculativeDecoding: true,
			onSpeculativeStatus: (s) => statuses.push(s),
			tools: [],
			trace,
			fetchFn,
		});
		await drain(streamFn(makeModel(server), ctx));
		expect(bodies[0]?.draft_model).toBe("qwen2.5-coder-1.5b");
		expect(statuses[0]).toEqual({ active: true, draftModel: "qwen2.5-coder-1.5b" });

		// Incompatible server falls back without draft_model and logs statusLine only once.
		clearSpeculativeCache();
		const badFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
			if (String(url).endsWith("/models")) return new Response("nope", { status: 500 });
			bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			return sse([delta({ content: "ok" }, { finish_reason: "stop" }), "data: [DONE]\n\n"]);
		}) as unknown as typeof fetch;
		const badStatuses: { active: boolean; statusLine?: string }[] = [];
		const badStream = createStreamFn({
			server,
			serverId: "mac-bad",
			speculativeDecoding: true,
			onSpeculativeStatus: (s) => badStatuses.push(s),
			tools: [],
			trace,
			fetchFn: badFetch,
		});
		await drain(badStream(makeModel(server), ctx));
		await drain(badStream(makeModel(server), ctx));
		expect(bodies[1]).not.toHaveProperty("draft_model");
		expect(badStatuses[0]?.statusLine).toBe("Draft model off: not compatible with qwen2.5-coder-32b");
		expect(badStatuses[1]?.statusLine).toBeUndefined();
	});
});
