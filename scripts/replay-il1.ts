// IL1 replay, read-only. (1) Each saved Vivado log in <project>/.agentbench/logs is checked with scriptCrash. The command
// comes from the session trace when the trace ran it; otherwise every script the log's own traces name counts as sourced
// (the most a command could have passed), so a log without a crash cannot be called one by choosing the command.
// (2) The recorded turn is rebuilt from the trace: each step's status is the recorded one, except run_shell steps whose
// saved log is a crash under today's check. Every answer of the turn that makes a Vivado claim is judged at its point.
// Usage: npx tsx scripts/replay-il1.ts <trace.jsonl> <project> [--before]   (--before: recorded statuses only)
import fs from "node:fs";
import path from "node:path";
import { parseReply } from "../src/protocol.ts";
import { scriptCrash } from "../src/tools/xilinx_digest.ts";
import { checkVivadoClaims } from "../src/vivado-claims.ts";
import type { SessionEvent } from "../src/shared/api.ts";

type Step = Extract<SessionEvent, { type: "step" }>;
const [tracePath, project] = process.argv.slice(2) as [string, string];
const events = fs.readFileSync(tracePath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
const logsDir = path.join(project, ".agentbench", "logs");

// Commands the trace ran, by the log their result names.
const commandOfLog = new Map<string, string>();
let lastCall: { name: string; args: Record<string, string> } | undefined;
for (const e of events) {
	if (e.type === "response") {
		const parsed = parseReply(String(e.text ?? ""));
		lastCall = parsed.kind === "call" ? parsed.call : undefined;
	}
	if (e.type === "tool_result" && e.tool === "run_shell" && lastCall?.name === "run_shell") {
		const log = /log: (\.agentbench\/logs\/\S+\.log)/.exec(String(e.text ?? ""))?.[1];
		if (log) commandOfLog.set(path.basename(log), String(lastCall.args.command ?? ""));
	}
}

console.log("Saved logs:");
for (const name of fs.readdirSync(logsDir).filter((n) => n.endsWith(".log")).sort()) {
	const text = fs.readFileSync(path.join(logsDir, name), "utf8");
	const named = [...text.matchAll(/^\s*\(file "(.+)" line \d+\)\s*$/gm)].map((m) => m[1]!);
	const command = commandOfLog.get(name) ?? `vivado -mode batch ${named.map((n) => `-source "${n}"`).join(" ")}`;
	const crash = scriptCrash(command, text);
	console.log(`  ${name.padEnd(30)} ${crash ? `CRASH ${crash.script} line ${crash.line}, log line ${crash.outputLine}: ${crash.message.slice(0, 90)}` : "not a crash"}${commandOfLog.has(name) ? "" : ` (command not in the trace; traces in the log: ${named.length})`}`);
}

// The turns, rebuilt as steps.
console.log("\nClaims in the recorded turns:");
let steps: Step[] = [];
let turn = 0;
lastCall = undefined;
for (const e of events) {
	if (e.type === "run_end") { steps = []; turn++; continue; }
	if (e.type === "response") {
		const text = String(e.text ?? "");
		const parsed = parseReply(text);
		lastCall = parsed.kind === "call" ? parsed.call : undefined;
		const prose = parsed.kind === "call" ? text.slice(0, text.indexOf("@tool")) : text;
		for (const claim of checkVivadoClaims(prose, steps)) console.log(`  turn ${turn + 1} event ${String(e.n)}: ${claim.supported ? "SUPPORTED  " : "unsupported"} "${claim.sentence.slice(0, 110)}"`);
		continue;
	}
	if (e.type !== "tool_result") continue;
	const name = String(e.tool ?? "");
	const call = lastCall?.name === name ? Object.entries(lastCall.args).map(([k, v]) => `${k}: ${v}`).join("\n") : "";
	let ok = e.ok !== false;
	const log = /log: (\.agentbench\/logs\/\S+\.log)/.exec(String(e.text ?? ""))?.[1];
	if (!process.argv.includes("--before") && ok && name === "run_shell" && log && fs.existsSync(path.join(project, log))) ok = !scriptCrash(String(lastCall?.args.command ?? ""), fs.readFileSync(path.join(project, log), "utf8"));
	steps.push({ type: "step", id: String(e.n), tool: name, target: lastCall?.args.path ?? "", status: ok ? "ok" : "error", thinking: "", call, result: String(e.text ?? "") } as Step);
}
