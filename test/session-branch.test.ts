import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { ServerConfig } from "../src/model.ts";
import type { SessionEvent } from "../src/shared/api.ts";

function hasGit(): boolean {
	try {
		execFileSync("git", ["--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

const gitAvailable = hasGit();
const tempDirs: string[] = [];

function makeTempDir(prefix = "ab-sess-branch-"): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function initRepo(): string {
	const dir = makeTempDir();
	execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
	execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
	execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
	writeFileSync(path.join(dir, "main.v"), "module main; endmodule\n", "utf8");
	execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
	execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
	return dir;
}

function fakeFetch(replies: string[]): typeof fetch {
	let idx = 0;
	return (async () => {
		const content = replies[idx++] ?? "done";
		return new Response(JSON.stringify({
			choices: [{ message: { content }, finish_reason: "stop" }],
			usage: { prompt_tokens: 10, completion_tokens: 5 },
		}), { status: 200, headers: { "content-type": "application/json" } });
	}) as typeof fetch;
}

async function waitForIdle(events: readonly SessionEvent[], session: { subscribe(fn: (e: SessionEvent) => void): () => void }, sendText: string, send: (t: string) => void): Promise<void> {
	await new Promise<void>((resolve) => {
		let sawWorking = false;
		const off = session.subscribe((e) => {
			if (e.type === "status" && e.state === "working") sawWorking = true;
			if (sawWorking && e.type === "status" && e.state === "idle") {
				off();
				resolve();
			}
		});
		send(sendText);
	});
	void events;
}

const server: ServerConfig = { baseUrl: "http://127.0.0.1:1/v1", model: "fake" };

function makeAgentDir(): string {
	const dir = makeTempDir("ab-agent-");
	writeFileSync(path.join(dir, "agent.json"), JSON.stringify({
		name: "Test Agent",
		tools: ["read_file", "write_file"],
	}), "utf8");
	writeFileSync(path.join(dir, "prompt.md"), "You are a test agent.\n{tools}\n", "utf8");
	return dir;
}

afterEach(() => {
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("session branch option", () => {
	it.skipIf(!gitAvailable)("is off by default and makes no git calls", async () => {
		const repo = initRepo();
		const runsDir = makeTempDir("ab-runs-");
		const agentDir = makeAgentDir();
		const session = await createSession({
			id: "sess-default-1",
			agentDir,
			workspace: repo,
			server,
			commands: { compile: ["iverilog"], simulate: ["vvp"] },
			runsDir,
			askFirst: false,
			fetchFn: fakeFetch([
				"@tool write_file\npath: sub.v\n---\nmodule sub; endmodule\n@end",
				"Created sub.v",
			]),
		});
		try {
			await waitForIdle(session.events, session, "create sub.v", (t) => session.send(t));
			const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
			expect(branch).toBe("main");
			const logCount = execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
			expect(logCount).toBe("1");
		} finally {
			await session.close();
		}
	});

	it.skipIf(!gitAvailable)("refuses a dirty working tree when branch is enabled", async () => {
		const repo = initRepo();
		const runsDir = makeTempDir("ab-runs-");
		const agentDir = makeAgentDir();
		writeFileSync(path.join(repo, "dirty.txt"), "uncommitted\n", "utf8");
		await expect(createSession({
			id: "sess-dirty-1",
			agentDir,
			workspace: repo,
			server,
			commands: { compile: ["iverilog"], simulate: ["vvp"] },
			runsDir,
			askFirst: false,
			branch: true,
			fetchFn: fakeFetch([]),
		})).rejects.toThrow(/commit or stash first/i);
	});

	it.skipIf(!gitAvailable)("creates agent/<short-id>, commits changing turns with walkthrough message, and skips no-op turns", async () => {
		const repo = initRepo();
		const runsDir = makeTempDir("ab-runs-");
		const agentDir = makeAgentDir();
		const session = await createSession({
			id: "abcdef1234567890",
			agentDir,
			workspace: repo,
			server,
			commands: { compile: ["iverilog"], simulate: ["vvp"] },
			runsDir,
			askFirst: false,
			branch: true,
			fetchFn: fakeFetch([
				"@tool write_file\npath: sub.v\n---\nmodule sub; endmodule\n@end",
				"Created sub.v",
				"Nothing to change",
			]),
		});
		try {
			const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
			expect(branch).toBe("agent/abcdef12");

			await waitForIdle(session.events, session, "create sub.v", (t) => session.send(t));
			const countAfterEdit = execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
			expect(countAfterEdit).toBe("2");
			const commitMsg = execFileSync("git", ["log", "-1", "--pretty=%B"], { cwd: repo, encoding: "utf8" });
			expect(commitMsg).toContain("1 file changed");

			const wt = session.events.find((e) => (e as { type: string }).type === "walkthrough") as { branch?: string } | undefined;
			expect(wt?.branch).toBe("agent/abcdef12");

			await waitForIdle(session.events, session, "say hi", (t) => session.send(t));
			const countAfterNoop = execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
			expect(countAfterNoop).toBe("2");
		} finally {
			await session.close();
		}
	});
});
