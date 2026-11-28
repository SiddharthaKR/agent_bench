// Checks context compaction against a real model server.
// Usage: npx tsx scripts/check_compaction.ts -s <server> [-f 0.85]
// Builds a coding-session transcript from this repository's own files until it fills the given
// fraction of the server's contextTokens, asks the model for the compaction summary, and prints:
// the chars/4 estimate against the server's real prompt token count, the reply, its time, and
// whether it follows the summary format. Nothing is written to disk.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { loadConfig } from "../src/config.ts";
import { createSummarizer, DEFAULT_CONTEXT_TOKENS, estimateMessagesTokens } from "../src/context.ts";

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const option = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const serverId = option("-s");
const fraction = Number(option("-f") ?? "0.85");
if (!serverId) throw new Error("Usage: npx tsx scripts/check_compaction.ts -s <server> [-f 0.85]");

const config = await loadConfig(root);
const server = config.servers[serverId];
if (!server) throw new Error(`Unknown server ${serverId}. Known: ${Object.keys(config.servers).join(", ")}`);
const budget = server.contextTokens ?? DEFAULT_CONTEXT_TOKENS;

// A realistic transcript: the user's task, then read_file calls and their results (real code), then edits.
const files = readdirSync(path.join(root, "src"), { recursive: true }).map(String).filter((name) => name.endsWith(".ts")).sort();
const messages: AgentMessage[] = [{ role: "user", content: "Add back-pressure to the conv PE, keep the testbench, and make the compile and lint pass.", timestamp: 0 } as AgentMessage];
let n = 0;
while (estimateMessagesTokens(messages) < budget * fraction && n < files.length * 2) {
	const file = files[n % files.length]!;
	const text = readFileSync(path.join(root, "src", file), "utf8").slice(0, 6000);
	const id = `call-${n}`;
	messages.push({ role: "assistant", content: [{ type: "toolCall", id, name: "read_file", arguments: { path: `src/${file}` } }], timestamp: n } as AgentMessage);
	messages.push({ role: "toolResult", toolCallId: id, toolName: "read_file", content: [{ type: "text", text }], isError: false, timestamp: n } as AgentMessage);
	if (n % 5 === 4) messages.push({ role: "user", content: `Also keep ${file} unchanged unless the compile needs it.`, timestamp: n } as AgentMessage);
	n++;
}

let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
const recording: typeof fetch = async (url, init) => {
	const response = await fetch(url, init);
	const copy = response.clone();
	try { usage = ((await copy.json()) as { usage?: typeof usage }).usage; } catch { /* no usage reported */ }
	return response;
};

const estimate = estimateMessagesTokens(messages);
console.log(`Server ${serverId}: ${server.model}, contextTokens ${budget}${server.contextTokens ? "" : " (default; set contextTokens for this server)"}`);
console.log(`Transcript: ${messages.length} messages, estimate ${estimate} tokens (${Math.round(100 * estimate / budget)} % of budget)`);
const started = Date.now();
try {
	const summary = await createSummarizer(server, recording)(messages);
	const seconds = (Date.now() - started) / 1000;
	const real = usage?.prompt_tokens;
	console.log(`Summary request: ${seconds.toFixed(1)} s; real prompt tokens ${real ?? "not reported"}${real ? ` (estimate is ${Math.round(100 * estimate / real)} % of real)` : ""}; reply tokens ${usage?.completion_tokens ?? "?"}`);
	if (real) console.log(`Context use of the summary request: ${Math.round(100 * (real + (usage?.completion_tokens ?? 0)) / budget)} % of budget`);
	const words = summary.split(/\s+/).filter(Boolean).length;
	const headings = ["goal", "decisions", "files changed", "open problems"].filter((h) => summary.toLowerCase().includes(h));
	console.log(`Format: starts right ${summary.startsWith("Summary of earlier work:")}, ${words} words (limit 300), headings ${headings.length}/4 [${headings.join(", ")}]`);
	console.log("---\n" + summary);
} catch (error) {
	console.log(`Summary failed after ${((Date.now() - started) / 1000).toFixed(1)} s: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
}
