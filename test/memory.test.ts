import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.ts";
import { createSession } from "../src/session.ts";
import { readTree } from "../src/server/files.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";
import { updateNotes } from "../src/tools/update_notes.ts";

const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
const testCommands = { compile: ["iverilog"], simulate: ["vvp"] };

function fakeModel(replies: string[]) {
	const requests: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 5 } }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

function idleAfterWork(session: Awaited<ReturnType<typeof createSession>>) {
	let worked = false;
	return new Promise<void>((resolve) => {
		const off = session.subscribe((event: SessionEvent) => {
			if (event.type !== "status") return;
			if (event.state !== "idle") worked = true;
			if (worked && event.state === "idle") {
				off();
				resolve();
			}
		});
	});
}

let root: string;
let workspace: string;
let agentDir: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "agentbench-memory-"));
	workspace = path.join(root, "work");
	agentDir = path.join(root, "agents", "helper");
	await mkdir(workspace, { recursive: true });
	await mkdir(agentDir, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Helper", tools: ["read_file"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are a helper.\n");
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

describe("project memory", () => {
	it("loads AGENTS.md and .agentbench/NOTES.md into session system prompt with 6000-char caps", async () => {
		await writeFile(path.join(workspace, "AGENTS.md"), "Rule one.\n" + "x".repeat(6500));
		await mkdir(path.join(workspace, ".agentbench"), { recursive: true });
		await writeFile(path.join(workspace, ".agentbench", "NOTES.md"), "Note one.\n" + "y".repeat(6500));

		const model = fakeModel(["Done."]);
		const session = await createSession({
			id: "mem-1",
			agentDir,
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: testCommands,
			runsDir: path.join(root, "runs"),
			askFirst: false,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		const done = idleAfterWork(session);
		session.send("Hi");
		await done;

		const system = model.requests[0]!.messages.find((m) => m.role === "system")?.content ?? "";
		expect(system).toContain("## Project instructions\nRule one.");
		expect(system).toContain("## Project notes\nNote one.");
		expect(system).toContain("truncated");
		expect(system.length).toBeLessThan(14000);
	});

	it("handles missing AGENTS.md and .agentbench/NOTES.md without error", async () => {
		const model = fakeModel(["Done."]);
		const session = await createSession({
			id: "mem-2",
			agentDir,
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: testCommands,
			runsDir: path.join(root, "runs"),
			askFirst: false,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		const done = idleAfterWork(session);
		session.send("Hi");
		await done;

		const system = model.requests[0]!.messages.find((m) => m.role === "system")?.content ?? "";
		expect(system).not.toContain("Project instructions");
		expect(system).not.toContain("Project notes");
	});

	it("ignores AGENTS.md and .agentbench/NOTES.md in runAgent (workflow and eval runs)", async () => {
		await writeFile(path.join(workspace, "AGENTS.md"), "Secret session rule");
		await mkdir(path.join(workspace, ".agentbench"), { recursive: true });
		await writeFile(path.join(workspace, ".agentbench", "NOTES.md"), "Secret session note");

		const model = fakeModel(["Done."]);
		await runAgent({
			agentDir,
			workspace,
			task: "Solve task",
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: testCommands,
			runsDir: path.join(root, "runs"),
			exec: okExec,
			fetchFn: model.fetchFn,
		});

		const system = model.requests[0]!.messages.find((m) => m.role === "system")?.content ?? "";
		expect(system).not.toContain("Secret session rule");
		expect(system).not.toContain("Secret session note");
	});

	it("update_notes writes only .agentbench/NOTES.md and refuses more than 4000 characters", async () => {
		expect(updateNotes.summary).toContain("facts, decisions and open items");
		const ctx = { workspace, exec: okExec, commands: testCommands };
		const tooLong = await updateNotes.run({ content: "a".repeat(4001) }, ctx);
		expect(tooLong.ok).toBe(false);

		const ok = await updateNotes.run({ content: "Goal: done\n" }, ctx);
		expect(ok.ok).toBe(true);
		const saved = await readFile(path.join(workspace, ".agentbench", "NOTES.md"), "utf8");
		expect(saved).toBe("Goal: done\n");

		const tree = await readTree(workspace);
		const folder = tree.find((node) => node.name === ".agentbench");
		expect(folder?.children?.some((child) => child.name === "NOTES.md")).toBe(true);
	});

	it("opens a proposal for update_notes when askFirst is on and writes on accept", async () => {
		const model = fakeModel([
			"@tool update_notes\n---\nDecided to use pipelining.\n@end",
			"Notes updated.",
		]);
		const session = await createSession({
			id: "mem-3",
			agentDir,
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: testCommands,
			runsDir: path.join(root, "runs"),
			askFirst: true,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		const done = idleAfterWork(session);
		session.send("Save notes");

		const proposal = await new Promise<Extract<SessionEvent, { type: "proposal" }>>((resolve) => {
			const off = session.subscribe((event) => {
				if (event.type === "proposal" && event.state === "pending") {
					off();
					resolve(event);
				}
			});
		});
		expect(proposal.path).toBe(".agentbench/NOTES.md");
		session.resolve(proposal.id, true);
		await done;

		const saved = await readFile(path.join(workspace, ".agentbench", "NOTES.md"), "utf8");
		expect(saved).toBe("Decided to use pipelining.");
		expect(session.events).toContainEqual(expect.objectContaining({ type: "step", tool: "update_notes", status: "ok" }));
	});

	it("omits Project notes from system prompt when loadNotes is false", async () => {
		await mkdir(path.join(workspace, ".agentbench"), { recursive: true });
		await writeFile(path.join(workspace, ".agentbench", "NOTES.md"), "Remembered decision.");

		const model = fakeModel(["Done."]);
		const session = await createSession({
			id: "mem-off",
			agentDir,
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: testCommands,
			runsDir: path.join(root, "runs"),
			askFirst: false,
			loadNotes: false,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		const done = idleAfterWork(session);
		session.send("Hi");
		await done;

		const system = model.requests[0]!.messages.find((m) => m.role === "system")?.content ?? "";
		expect(system).not.toContain("## Project notes");
		expect(system).not.toContain("Remembered decision.");
	});

	it("reads notes and allows update_notes up to notesLimit", async () => {
		const longNote = "N".repeat(5000);
		await mkdir(path.join(workspace, ".agentbench"), { recursive: true });
		await writeFile(path.join(workspace, ".agentbench", "NOTES.md"), longNote);

		const newNote = "U".repeat(5000);
		const model = fakeModel([
			`@tool update_notes\n---\n${newNote}\n@end`,
			"Updated.",
		]);
		const session = await createSession({
			id: "mem-limit",
			agentDir,
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: testCommands,
			runsDir: path.join(root, "runs"),
			askFirst: false,
			notesLimit: 8000,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		const done = idleAfterWork(session);
		session.send("Update notes");
		await done;

		const system = model.requests[0]!.messages.find((m) => m.role === "system")?.content ?? "";
		expect(system).toContain(longNote);
		expect(system).not.toContain("truncated to");
		expect(system).toContain("at most 8000 characters");
		expect(session.events).toContainEqual(expect.objectContaining({ type: "step", tool: "update_notes", status: "ok" }));
		const saved = await readFile(path.join(workspace, ".agentbench", "NOTES.md"), "utf8");
		expect(saved).toBe(newNote);
	});
});
