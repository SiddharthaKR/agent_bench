// A live check of one or more user messages in a fresh FPGA-agent session, with the app's own server, model and commands
// (read from the app's config folder), the app's defaults (ask first, project context, verify after edit) and the
// 40-call limit. Every proposal is approved, so run it only on a disposable copy of a project. Events go to <out.jsonl>;
// a summary (tool calls, statuses, final answers) is printed.
// Usage: npx tsx scripts/session-check.ts <workspace> <out.jsonl> --message "..." [--message "..."] [--ja]
//        [--config-root <app folder with config.json>] [--server local]
import fs from "node:fs";
import path from "node:path";
import { createSession } from "../src/session.ts";
import { globalSkillDirsForAgents } from "../src/skills.ts";
import { loadConfig } from "../src/config.ts";
import type { SessionEvent } from "../src/shared/api.ts";

const argv = process.argv.slice(2);
const [workspace, out] = [path.resolve(argv[0]!), path.resolve(argv[1]!)];
const opt = (name: string) => argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
const messages = argv.flatMap((a, i) => (a === "--message" ? [argv[i + 1]!] : []));
const ja = argv.includes("--ja");
const harness = path.resolve(import.meta.dirname, "..");
const config = await loadConfig(path.resolve(opt("--config-root") ?? "C:/Users/siddh/Documents/Personal/Harness"));
const serverId = opt("--server") ?? "local";
const server = config.servers[serverId];
if (!server) throw new Error(`no server ${serverId}`);
const agentsDirs = [path.join(harness, "agents")];
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, "");
const session = await createSession({
	id: `check-${Date.now()}`, agentDir: path.join(harness, "agents/fpga"), agentsDirs, globalSkillDirs: globalSkillDirsForAgents(agentsDirs), workspace,
	server, serverName: serverId, commands: config.commands, runsDir: path.join(path.dirname(out), "sessions"), askFirst: true, projectContext: true,
	verifyAfterEdit: true, loadNotes: true, mode: "act", ...(config.vivado?.root ? { vivadoRoot: config.vivado.root } : {}), ...(ja ? { responseLanguage: "ja" as const } : {}),
});
const start = Date.now();
const events: SessionEvent[] = [];
let resolveIdle: (() => void) | undefined;
let busy = false;
session.subscribe((e: SessionEvent) => {
	events.push(e);
	fs.appendFileSync(out, `${JSON.stringify({ ms: Date.now() - start, ...e })}\n`);
	if (e.type === "proposal" && (e as { state?: string }).state === "pending") setTimeout(() => session.resolve((e as { id: string }).id, true), 0);
	if (e.type === "status") { if (e.state !== "idle") busy = true; else if (busy) { busy = false; resolveIdle?.(); } }
});
const timer = setTimeout(() => { console.error("timeout after 40 min"); process.exit(2); }, 40 * 60_000);
for (const message of messages) {
	const idle = new Promise<void>((r) => { resolveIdle = r; });
	session.send(message, message);
	await idle;
}
clearTimeout(timer);
let calls = 0;
for (const e of events) {
	if (e.type === "step" && e.status !== "running" && e.status !== "waiting") { calls++; console.log(`  ${e.tool.padEnd(14)} ${e.status.padEnd(6)} ${String(e.call).replace(/\s+/g, " ").slice(0, 90)} => ${String(e.result).split("\n")[0]!.slice(0, 140)}`); }
	if (e.type === "agent") console.log(`ANSWER: ${String(e.text).replace(/\s+/g, " ").slice(0, 700)}`);
	if (e.type === "guard" || e.type === "note") console.log(`  [${e.type}] ${JSON.stringify(e).slice(0, 200)}`);
}
console.log(`tool calls: ${calls}; seconds: ${Math.round((Date.now() - start) / 1000)}`);
process.exit(0);
