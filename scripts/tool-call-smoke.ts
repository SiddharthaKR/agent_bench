/**
 * Live tool-call compatibility check for a model server: sends a few one-step requests
 * with Agent Bench's real tool help and reports whether a valid tool call came back.
 * Usage: npx tsx scripts/tool-call-smoke.ts <server-name> [--model id]
 */
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.ts";
import { createStreamFn } from "../src/model.ts";
import { renderToolHelp } from "../src/protocol.ts";
import type { ToolHelp } from "../src/types.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { model: { type: "string" } } });
const config = await loadConfig(process.cwd());
const base = config.servers[positionals[0] ?? ""];
if (!base) throw new Error(`Unknown server. Configured: ${Object.keys(config.servers).join(", ")}`);
const server = values.model ? { ...base, model: values.model } : base;

const tools = [
	{ name: "read_file", summary: "Read a text file.", args: [{ name: "path", type: "string", required: true, help: "file path" }] },
	{ name: "write_file", summary: "Create or replace a text file.", args: [{ name: "path", type: "string", required: true, help: "file path" }], body: { help: "the full file text" } },
	{ name: "compile", summary: "Compile SystemVerilog files with Icarus.", args: [{ name: "files", type: "string", required: true, help: "space-separated files" }] },
] as unknown as ToolHelp[];
const system = `You are an FPGA engineer working in a project folder.\n\n${renderToolHelp(tools)}`;
const longRtl = Array.from({ length: 120 }, (_, i) => `    assign w${i} = a[${i % 8}] ^ b[${(i * 3) % 8}]; // stage ${i}`).join("\n");
const history = [
	{ role: "user", content: "rtl/mix.sv has a bug: y must be a AND b, not a OR b. Fix it.", timestamp: 1 },
	{ role: "assistant", content: [{ type: "toolCall", id: "call_0", name: "read_file", arguments: { path: "rtl/mix.sv" } }], timestamp: 2 },
	{ role: "toolResult", toolCallId: "call_0", toolName: "read_file", isError: false, content: [{ type: "text", text: `module mix(input logic [7:0] a, b, output logic [7:0] y);\n${longRtl}\n    assign y = a | b;\nendmodule` }], timestamp: 3 },
];
const cases: { prompt?: string; tool: string; history?: unknown[] }[] = [
	{ prompt: "Show me what is in rtl/counter.sv.", tool: "read_file" },
	{ tool: "write_file", history },
	{ prompt: "Create rtl/inv.sv with a SystemVerilog module inv that has input logic a and output logic y = ~a.", tool: "write_file" },
	{ prompt: "Compile rtl/inv.sv and sim/tb.sv.", tool: "compile" },
];
let nativeCall: string | undefined;
const trace = { write: (event: { type: string; nativeCall?: string }) => { if (event.type === "response") nativeCall = event.nativeCall; } } as never;
const model = { id: server.model, name: server.model, api: "openai-completions", provider: "local", baseUrl: server.baseUrl, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 4096 } as never;

let ok = 0;
for (const c of cases) {
	const streamFn = createStreamFn({ server, serverId: positionals[0]!, speculativeDecoding: false, tools, trace });
	const started = Date.now();
	let last: { content?: { type: string; name?: string; arguments?: Record<string, unknown> }[]; errorMessage?: string } | undefined;
	for await (const event of await streamFn(model, { messages: [{ role: "system", content: system, timestamp: 0 }, ...(c.history ?? [{ role: "user", content: c.prompt, timestamp: Date.now() }])] } as never)) {
		const e = event as { message?: typeof last; partial?: typeof last; error?: typeof last };
		last = e.message ?? e.error ?? e.partial ?? last;
	}
	const call = last?.content?.find((p) => p.type === "toolCall");
	const good = call?.name === c.tool;
	if (good) ok++;
	const said = (last?.content ?? []).map((p) => (p as { text?: string; thinking?: string }).text ?? "").join(" ").replace(/\s+/g, " ").slice(0, 160);
	const detail = call ? `${call.name} ${JSON.stringify(call.arguments).slice(0, 120)}` : `${last?.errorMessage ?? "no tool call"} :: ${said}`;
	console.log(`${good ? "PASS" : "FAIL"} ${c.tool.padEnd(10)} ${((Date.now() - started) / 1000).toFixed(1)}s  [${nativeCall ?? "@tool"}] ${detail}`);
	nativeCall = undefined;
}
console.log(`${server.model}: ${ok}/${cases.length} valid tool calls`);
