import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createStreamFn, makeModel } from "../src/model.ts";
import { createSession } from "../src/session.ts";
import type { TraceEvent, TraceWriter } from "../src/types.ts";

const server = { baseUrl: "http://fake/v1", model: "gemma4-test" };
const emptyTranscript = { messages: [] } as unknown as Parameters<ReturnType<typeof createStreamFn>>[1];
const parseMessage = "expected '{' in tool call";
const parseError = () => Response.json({ error: { message: parseMessage } }, { status: 500 });
const reply = (content: string) => Response.json({
	choices: [{ message: { content }, finish_reason: "stop" }],
	usage: { prompt_tokens: 30, completion_tokens: 10 },
});

it("recovers a malformed native call through Work chat and applies the approved edit once", async () => {
	const workspace = await mkdtemp(path.join(tmpdir(), "c3-parser-"));
	const agentDir = path.join(workspace, "agent");
	await mkdir(agentDir);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["write_file", "compile"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Follow the user's specification.");
	const bodies: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn: typeof fetch = async (_url, init) => {
		bodies.push(JSON.parse(String(init?.body)));
		if (bodies.length === 1) return parseError();
		if (bodies.length === 2) return reply("@tool write_file\npath: rtl.v\n---\nmodule rtl; endmodule\n@end");
		if (bodies.length === 3) return reply("@tool compile\nfiles: rtl.v\n@end");
		return reply("Done.");
	};
	const session = await createSession({
		id: "c3-parser",
		agentDir,
		workspace,
		server,
		commands: { compile: ["iverilog"], simulate: [] },
		runsDir: path.join(workspace, "runs"),
		askFirst: true,
		verifyAfterEdit: true,
		fetchFn,
		exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
	});
	try {
		const approvals: string[] = [];
		const complete = new Promise<void>((resolve) => {
			let working = false;
			const off = session.subscribe((event) => {
				if (event.type === "proposal" && event.state === "pending") {
					approvals.push(event.id);
					session.resolve(event.id, true);
				}
				if (event.type === "status" && event.state === "working") working = true;
				if (event.type === "status" && event.state === "idle" && working) {
					off();
					resolve();
				}
			});
		});
		session.send("Write module rtl.");
		await complete;
		expect(bodies).toHaveLength(5);
		const [before, retry, next] = bodies.map(({ messages }) => messages.filter(({ role }) => role === "user"));
		expect(before?.at(-1)?.content).toContain("Write module rtl.");
		expect(retry?.at(-1)?.content).toContain("@tool");
		expect(retry).toHaveLength(before!.length);
		expect(next?.map(({ content }) => content).join("\n")).not.toContain("could not parse your previous tool call");
		expect(bodies.at(-1)?.messages.at(-1)?.content).toMatch(/Required simulation has not run/);
		expect(approvals).toHaveLength(1);
		expect(await readFile(path.join(workspace, "rtl.v"), "utf8")).toContain("module rtl;");
		expect(session.events).toContainEqual(expect.objectContaining({ type: "step", tool: "compile", status: "ok" }));
		expect(session.events).toContainEqual(expect.objectContaining({ type: "walkthrough", verification: "incomplete" }));
	} finally {
		await session.close();
		await rm(workspace, { recursive: true, force: true });
	}
});

it.each([
	{ label: "repeated parser rejection", model: server.model, status: 500, message: parseMessage, count: 3 },
	{ label: "alternate parser wording", model: server.model, status: 500, message: "unexpected EOF in tool call", count: 3 },
	{ label: "invalid tool-call arguments", model: server.model, status: 500, message: "invalid arguments in call to tool read_file", count: 3 },
	{ label: "call prefix wording", model: server.model, status: 500, message: "expected 'call:' prefix", count: 3 },
	{ label: "unrelated HTTP 500", model: server.model, status: 500, message: "model unavailable", count: 1 },
	{ label: "another HTTP status", model: server.model, status: 400, message: parseMessage, count: 1 },
	{ label: "native tool schema enabled", model: "gpt-oss-120b", status: 500, message: parseMessage, count: 1 },
	{ label: "no tools to retry", model: server.model, status: 500, message: parseMessage, count: 1, noTools: true },
])("bounds retry attempts for $label", async ({ model, status, message, count, noTools }) => {
	const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ error: { message } }, { status }));
	const trace: TraceWriter = { dir: "unused", write: vi.fn<(event: TraceEvent) => void>(), close() {} };
	const onSend = vi.fn();
	const config = { ...server, model };
	const tools = noTools ? [] : [{ name: "read_file", summary: "Read a file", args: [] }];
	const stream = createStreamFn({ server: config, tools, trace, fetchFn, onSend });
	const { signal } = new AbortController();
	const events = [];
	for await (const event of await stream(makeModel(config), emptyTranscript, { signal })) events.push(event);
	expect(fetchFn).toHaveBeenCalledTimes(count);
	for (const [, init] of fetchFn.mock.calls) expect(init?.signal).toBe(signal);
	expect(onSend.mock.calls).toEqual(Array.from({ length: count }, (_, i) => [i + 1]));
	if (count > 1) expect(trace.write).toHaveBeenCalledWith(expect.objectContaining({ type: "request", request: 2, retryOf: 1, retryReason: "native_tool_parse" }));
	if (count === 3) {
		expect(trace.write).toHaveBeenCalledWith(expect.objectContaining({ type: "request", request: 3, retryOf: 2, retryReason: "native_tool_parse" }));
		const last = JSON.parse(String(fetchFn.mock.calls[2]?.[1]?.body)).messages.at(-1).content;
		expect(last).toContain("Reply with plain text only, no tool call, if you cannot form a valid @tool block");
		expect(events.at(-1)).toMatchObject({ type: "error", reason: "error", error: { errorMessage: "The local model produced a tool call the server could not parse. Send your message again." } });
	} else {
		expect(events.at(-1)).toMatchObject({ type: "error", reason: "error" });
	}
});

it("honors cancellation before issuing the recovery request", async () => {
	const controller = new AbortController();
	const fetchFn = vi.fn<typeof fetch>(async () => {
		controller.abort();
		return parseError();
	});
	const trace: TraceWriter = { dir: "unused", write() {}, close() {} };
	const stream = createStreamFn({ server, tools: [{ name: "read_file", summary: "Read a file", args: [] }], trace, fetchFn });
	const events = [];
	for await (const event of await stream(makeModel(server), emptyTranscript, { signal: controller.signal })) events.push(event);
	expect(fetchFn).toHaveBeenCalledOnce();
	expect(events.at(-1)).toMatchObject({ type: "error", reason: "aborted" });
});
