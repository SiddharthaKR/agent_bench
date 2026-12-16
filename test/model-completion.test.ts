import { expect, it } from "vitest";
import { createStreamFn, makeModel } from "../src/model.ts";
import type { ToolHelp } from "../src/types.ts";

const tools: ToolHelp[] = [{ name: "read_file", summary: "Read", args: [{ name: "path", type: "string", required: true, help: "file" }] }];
async function run(first: string, native = false) {
	let cancelled = false, pulls = 0;
	const chunks = [
		`data: ${JSON.stringify({ choices: [{ delta: { content: first } }] })}\n\n`,
		`data: ${JSON.stringify({ choices: [{ delta: { content: "\n@result invented success\n@tool read_file\npath: invented\n@end\n" } }] })}\n\n`,
		`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 200, completion_tokens: 100 } })}\n\ndata: [DONE]\n\n`,
	];
	const response = new Response(new ReadableStream({
		pull(c) { if (pulls === chunks.length) c.close(); else c.enqueue(new TextEncoder().encode(chunks[pulls++])); },
		cancel() { cancelled = true; },
	}, { highWaterMark: 0 }), { headers: { "content-type": "text/event-stream" } });
	const server = { baseUrl: "http://localhost:11434/v1", model: "fixture", nativeTools: native };
	const traces: any[] = [];
	const stream = createStreamFn({ server, tools, trace: { dir: ".", close() {}, write: e => { traces.push(e); } }, fetchFn: async () => response });
	const events: any[] = [];
	for await (const e of await stream(makeModel(server), { messages: [{ role: "user", content: "read top.sv", timestamp: 0 }] } as any)) events.push(e);
	return { cancelled, pulls, traces, message: events.at(-1)?.message };
}

it("stops local plain-tool generation after the validated complete call, without fabricating exact usage", async () => {
	const r = await run("@tool read_file\npath: top.sv\n@end\n");
	expect(r.cancelled).toBe(true);
	expect(r.pulls).toBe(1);
	expect(r.message.content.find((b: any) => b.type === "toolCall")).toMatchObject({ name: "read_file", arguments: { path: "top.sv" } });
	expect(r.traces.find(e => e.type === "response")).toMatchObject({ generationStopped: "complete_tool", usageEstimated: true });
});

it.each(["@tool read_file\n@end\n", "@tool unknown\npath: top.sv\n@end\n"])("keeps incomplete or invalid calls on the existing recovery path: %s", async text => {
	expect((await run(text)).cancelled).toBe(false);
});

it("does not mistake an @endless line for a complete call boundary", async () => {
	expect((await run("@tool read_file\npath: top.sv\n@endless\n")).pulls).toBeGreaterThan(1);
});

it("does not apply the local plaintext cutoff to native-tool providers", async () => {
	expect((await run("@tool read_file\npath: top.sv\n@end\n", true)).cancelled).toBe(false);
});
