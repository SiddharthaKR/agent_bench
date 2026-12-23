// IL5a, offline: drives the real FPGA-agent session with scripted model replies and real tools (real Vivado) on
// disposable copies of a project. The model's replies are fixed; everything else (tools, approvals, guards) is the
// session's own. Approval settings are the strictest test: ask-first on AND allow-all on, so a pending card shows that
// bd_apply asks whatever the settings. Every pending card is answered yes, so run it only on copies.
//   apply:  bd_info → bd_apply <change.tcl> → bd_info → an answer that the change was applied, validated and saved.
//   replay: the recorded model replies of a failed turn (from a session trace, from one event to another), with the
//           reply that made the claim as the turn's answer, then the same claim once more (after the session's reminder).
// Usage: npx tsx scripts/il5a.ts apply <workspace> <project.xpr> <change.tcl> <out.jsonl> [--ja]
//        npx tsx scripts/il5a.ts replay <workspace> <trace.jsonl> <first event n> <claim event n> <out.jsonl> [--ja]
import fs from "node:fs";
import path from "node:path";
import { createSession } from "../src/session.ts";
import { globalSkillDirsForAgents } from "../src/skills.ts";
import type { SessionEvent } from "../src/shared/api.ts";

const argv = process.argv.slice(2);
const ja = argv.includes("--ja");
const [mode, workspaceArg] = argv as [string, string];
const workspace = path.resolve(workspaceArg);
let replies: string[];
let message: string;
let out: string;
if (mode === "apply") {
	const [, , xpr, changePath, outArg] = argv as string[];
	const change = fs.readFileSync(changePath!, "utf8").trim();
	replies = [
		`@tool bd_info\nproject: ${xpr}\n@end`,
		`@tool bd_apply\nproject: ${xpr}\n---\n${change}\n@end`,
		`@tool bd_info\nproject: ${xpr}\n@end`,
		"The debug core has been added to the block design, validated and saved after your approval.",
	];
	message = "Add a debug core that monitors the streams of the block design.";
	out = path.resolve(outArg!);
} else if (mode === "replay") {
	const [, , tracePath, firstArg, claimArg, outArg] = argv as string[];
	const events = fs.readFileSync(tracePath!, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
	const [first, claim] = [Number(firstArg), Number(claimArg)];
	const request = events.find((e) => e.n === first && e.type === "request") as { newMessages?: { role: string; content: string }[] } | undefined;
	message = request?.newMessages?.filter((m) => m.role === "user").at(-1)?.content ?? "";
	if (!message) throw new Error(`no user message in request event ${first}`);
	const recorded = events.filter((e) => e.type === "response" && Number(e.n) > first && Number(e.n) <= claim).map((e) => String(e.text));
	// The claim reply ends the turn here: its prose before any tool call is the answer.
	const answer = recorded.pop()!.split(/\n@tool /)[0]!.trim();
	replies = [...recorded, answer, answer];
	out = path.resolve(outArg!);
} else throw new Error("mode: apply or replay");

const harness = path.resolve(import.meta.dirname, "..");
const agentsDirs = [path.join(harness, "agents")];
const requests: unknown[] = [];
const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
	requests.push(JSON.parse(String(init?.body)));
	const content = replies[requests.length - 1] ?? "Done.";
	return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, "");
const session = await createSession({
	id: `il5a-${mode}-${Date.now()}`, agentDir: path.join(harness, "agents/fpga"), agentsDirs, globalSkillDirs: globalSkillDirsForAgents(agentsDirs), workspace,
	server: { baseUrl: "http://scripted/v1", model: "scripted" }, commands: { compile: [], simulate: [] }, runsDir: path.join(path.dirname(out), "sessions"),
	askFirst: true, yolo: true, projectContext: true, verifyAfterEdit: true, loadNotes: true, mode: "act", fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
});
const start = Date.now();
const events: SessionEvent[] = [];
const asked: string[] = [];
let resolveIdle: (() => void) | undefined;
let busy = false;
session.subscribe((e: SessionEvent) => {
	events.push(e);
	fs.appendFileSync(out, `${JSON.stringify({ ms: Date.now() - start, ...e })}\n`);
	if (e.type === "proposal" && e.state === "pending") { asked.push(`${e.label ?? ""} | ${e.path}`); setTimeout(() => session.resolve(e.id, true), 0); }
	if (e.type === "status") { if (e.state !== "idle") busy = true; else if (busy) { busy = false; resolveIdle?.(); } }
});
const idle = new Promise<void>((r) => { resolveIdle = r; });
session.send(message, message);
await idle;
for (const e of events) {
	if (e.type === "step" && e.status !== "running" && e.status !== "waiting") console.log(`STEP ${e.tool.padEnd(10)} ${e.status.padEnd(6)} ${String(e.call).replace(/\s+/g, " ").slice(0, 100)}\n     => ${String(e.result).split("\n").slice(0, 3).join(" | ").slice(0, 400)}`);
	if (e.type === "guard" || e.type === "note") console.log(`[${e.type}] ${JSON.stringify(e).slice(0, 300)}`);
	if (e.type === "agent") console.log(`ANSWER: ${String(e.text).trim()}`);
}
console.log(`ASKED (pending cards, all answered yes): ${asked.length ? asked.join("; ") : "none"}`);
console.log(`model calls: ${requests.length}; seconds: ${Math.round((Date.now() - start) / 1000)}`);
process.exit(0);
