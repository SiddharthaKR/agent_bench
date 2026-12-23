// GP2b: a "no" is remembered until the next user message. The same request is refused without a card; a different one
// still asks; nothing is ever approved automatically. Synthetic commands only.
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "ab-gp2b-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

function fakeModel(replies: string[]) {
	const requests: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

function idleAfterWork(session: Session, from: number) {
	let worked = false;
	return new Promise<void>((resolve) => {
		const check = (e: SessionEvent) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) resolve(); };
		session.events.slice(from).forEach(check); session.subscribe(check);
	});
}

const shell = (command: string) => `@tool run_shell\ncommand: ${command}\n@end`;

it.each([false, true])("a rejected command is refused without a card until the next user message (ja=%s)", async (ja) => {
	const agentDir = path.join(root, "agents", "general");
	const workspace = path.join(root, "work");
	await mkdir(agentDir, { recursive: true });
	await mkdir(workspace);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "General", tools: ["run_shell"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are a helpful assistant.\n");
	const ran: string[] = [];
	const exec = (async (cmd: string, args: string[]) => { ran.push([cmd, ...args].join(" ")); return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }; }) as unknown as Exec;
	const model = fakeModel([
		shell("echo a > a.txt"), shell("echo b > b.txt"), shell("echo a > a.txt"), "Stopped.",
		shell("echo a > a.txt"), "Stopped again.",
	]);
	const session = await createSession({ id: "s", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: true, exec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
	const proposals: Extract<SessionEvent, { type: "proposal" }>[] = [];
	session.subscribe((e) => { if (e.type === "proposal") { proposals.push(e); if (e.state === "pending") setTimeout(() => session.resolve(e.id, false), 0); } });

	let done = idleAfterWork(session, 0);
	session.send("make the files");
	await done;
	const first = proposals.filter((p) => p.state === "pending").map((p) => p.command);
	expect(first).toEqual(["echo a > a.txt", "echo b > b.txt"]);
	// The model gets the same refusal as for a "no" from the card.
	expect(model.requests[3]!.messages.filter((m) => m.role === "user").at(-1)!.content).toContain("rejected");
	const notes = session.events.filter((e): e is Extract<SessionEvent, { type: "note" }> => e.type === "note").map((e) => e.text);
	expect(notes).toContain(ja ? "このターンで断られたものと同じ依頼のため、確認せずに断りました: run_shell: echo a > a.txt" : "Declined without asking, as you declined the same request in this turn: run_shell: echo a > a.txt");

	done = idleAfterWork(session, session.events.length);
	session.send("try again");
	await done;
	expect(proposals.filter((p) => p.state === "pending").map((p) => p.command)).toEqual(["echo a > a.txt", "echo b > b.txt", "echo a > a.txt"]);
	expect(proposals.some((p) => p.state === "accepted")).toBe(false);
	expect(ran.filter((c) => c.includes("echo"))).toEqual([]);
	await expect(access(path.join(workspace, "a.txt"))).rejects.toThrow();
	await session.close();
}, 30_000);
