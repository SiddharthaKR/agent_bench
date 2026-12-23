import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import { isBlockDesignTcl, runShell, shellCommandText } from "../src/tools/run_shell.ts";
import { checkCall } from "../src/model.ts";
import { parseReply } from "../src/protocol.ts";
import type { Exec } from "../src/types.ts";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "ab-shell-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const ctx = () => ({ workspace: root, exec: (async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false })) as Exec, commands: { compile: ["iverilog"], simulate: ["vvp"] } });

it("runs a command in the project folder and reports its exit code and output", async () => {
	await writeFile(path.join(root, "hello.txt"), "hi\n");
	const result = await runShell.run({ command: process.platform === "win32" ? "type hello.txt" : "cat hello.txt" }, ctx());
	expect(result.ok).toBe(true);
	expect(result.text).toContain("Exit code: 0");
	expect(result.text).toContain("hi");
});

it("reports a failing command as not ok and refuses an empty one", async () => {
	const failed = await runShell.run({ command: "exit 3" }, ctx());
	expect(failed.ok).toBe(false);
	expect(failed.text).toContain("Exit code: 3");
	expect((await runShell.run({ command: "  " }, ctx())).ok).toBe(false);
});

it("accepts a script after --- alone or after a command line, and the parser lets it through", async () => {
	expect(shellCommandText({ content: "echo one\necho two\n" })).toBe("echo one\necho two");
	expect(shellCommandText({ command: "cd sub", content: "ls" })).toBe("cd sub\nls");
	const result = await runShell.run({ content: "echo first" }, ctx());
	expect(result.ok).toBe(true);
	expect(result.text).toContain("first");
	const parsed = parseReply("@tool run_shell\n---\necho a\necho b\n@end");
	expect(parsed.kind).toBe("call");
	if (parsed.kind === "call") expect(checkCall(parsed.call, [runShell]).ok).toBe(true);
});

it("keeps a command: value that runs over several lines (python3 -c with a quoted script)", () => {
	const parsed = parseReply("@tool run_shell\ncommand: python3 -c \"\nimport json\nfor k in [1]:\n    print(k)\n\" 2>&1 | head -40\n@end");
	expect(parsed.kind).toBe("call");
	if (parsed.kind !== "call") return;
	const checked = checkCall(parsed.call, [runShell]);
	expect(checked.ok).toBe(true);
	if (checked.ok) expect(shellCommandText(checked.args)).toBe("python3 -c \"\nimport json\nfor k in [1]:\n    print(k)\n\" 2>&1 | head -40");
});

function fakeModel(replies: string[]) {
	const requests: unknown[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

function until(session: Session, test: (event: SessionEvent) => boolean): Promise<SessionEvent> {
	return new Promise((resolve) => {
		const seen = session.events.find(test);
		if (seen) return resolve(seen);
		const off = session.subscribe((event) => { if (test(event)) { off(); resolve(event); } });
	});
}

it("asks before running a shell command when 'ask me before edits' is on, and a rejection stops it", async () => {
	const agentDir = path.join(root, "agents", "general");
	const workspace = path.join(root, "work");
	await mkdir(agentDir, { recursive: true });
	await mkdir(workspace);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "General", tools: ["run_shell"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are a helpful assistant.\n");
	const model = fakeModel(["@tool run_shell\ncommand: echo made > made.txt\n@end", "Stopped."]);
	const session = await createSession({ id: "s", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: true, exec: ctx().exec, fetchFn: model.fetchFn });
	session.send("make a file");
	const proposal = await until(session, (e) => e.type === "proposal" && e.state === "pending") as Extract<SessionEvent, { type: "proposal" }>;
	expect(proposal.path).toBe("run_shell: echo made > made.txt");
	expect(proposal).toMatchObject({ kind: "command", label: "Run command", command: "echo made > made.txt" });
	session.resolve(proposal.id, false);
	await until(session, (e) => e.type === "proposal" && e.state === "rejected");
	await until(session, (e) => e.type === "status" && e.state === "idle");
	const { existsSync } = await import("node:fs");
	expect(existsSync(path.join(workspace, "made.txt"))).toBe(false);
}, 30_000);

it("recognises block-design Tcl sent to the shell, but not a command that runs Vivado or mentions a command", async () => {
	for (const tcl of [
		"tcl\nset ila [create_bd_cell -type ip -vlnv vendor:ip:core:1.0 core_0]\nconnect_bd_intf_net [get_bd_intf_pins /a/M] [get_bd_intf_pins core_0/S]",
		"tcl\n# Connect the clock\nconnect_bd_net -object core_0 -pin clk\nvalidate_bd_design",
		"connect_bd_net [get_bd_pins /a/clk] [get_bd_pins /b/clk]",
	]) expect(isBlockDesignTcl(tcl)).toBe(true);
	for (const command of ["vivado -mode batch -source add_core.tcl", "echo connect_bd_net [get_bd_pins /a/clk]", "git status", "set_property is used in xdc files", "python make.py"]) expect(isBlockDesignTcl(command)).toBe(false);
	const en = await runShell.run({ command: "tcl", content: "connect_bd_net [get_bd_pins /a/clk] [get_bd_pins /b/clk]" }, ctx());
	expect(en).toEqual({ ok: false, text: "This is Vivado block-design Tcl, not a shell command, so run_shell cannot run it and nothing was run. Put this Tcl in the body of bd_apply (after ---)." });
	const ja = await runShell.run({ command: "connect_bd_net [get_bd_pins /a/clk] [get_bd_pins /b/clk]" }, { ...ctx(), ja: true });
	expect(ja.text).toBe("これは Vivado のブロックデザイン用 Tcl で、シェルのコマンドではありません。run_shell では実行できないので、何も実行していません。この Tcl は bd_apply の本文 (--- の後) に書いてください。");
});

it.each([undefined, "ja"] as const)("turns block-design Tcl back before asking the user to approve a shell command (%s)", async (responseLanguage) => {
	const agentDir = path.join(root, "agents", "general");
	const workspace = path.join(root, "work");
	await mkdir(agentDir, { recursive: true });
	await mkdir(workspace);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "General", tools: ["run_shell"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are a helpful assistant.\n");
	const model = fakeModel(["@tool run_shell\ncommand: tcl\n---\nconnect_bd_net [get_bd_pins /a/clk] [get_bd_pins /b/clk]\n@end", "Stopped."]);
	const session = await createSession({ id: "s", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: true, exec: ctx().exec, fetchFn: model.fetchFn, ...(responseLanguage ? { responseLanguage } : {}) });
	session.send("connect the clock");
	await until(session, (e) => e.type === "status" && e.state === "idle");
	expect(session.events.filter((e) => e.type === "proposal")).toEqual([]);
	expect(JSON.stringify(model.requests[1])).toContain(responseLanguage === "ja" ? "bd_apply の本文" : "Put this Tcl in the body of bd_apply");
}, 30_000);

it("ships a General agent with a plain prompt and edit + shell tools", async () => {
	const { readFile } = await import("node:fs/promises");
	const agent = JSON.parse(await readFile(new URL("../agents/general/agent.json", import.meta.url), "utf8")) as { name: string; tools: string[] };
	expect(agent.name).toBe("General");
	expect(agent.tools).toEqual(expect.arrayContaining(["read_file", "write_file", "replace_lines", "repo_map", "run_shell"]));
	const prompt = await readFile(new URL("../agents/general/prompt.md", import.meta.url), "utf8");
	expect(prompt).not.toMatch(/FPGA|Verilog/i);
});

it("YOLO accepts pending commands and later edits and disclosures while keeping validation and questions", async () => {
	const agentDir = path.join(root, "agent");
	await mkdir(agentDir);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "General", tools: ["run_shell", "write_file", "ask_cloud", "ask_user"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are a helpful assistant.");
	const model = fakeModel([
		"@tool run_shell\ncommand: exit 3\n@end",
		"@tool write_file\npath: made.txt\n---\nMade\n@end",
		"@tool ask_cloud\nquestion: How does this test work?\n@end",
		"@tool ask_user\nassumption: One\n---\nWhat value should I use?\n@end",
		"Done.",
	]);
	const exec: Exec = async () => ({ code: 0, stdout: "Fake cloud reply", stderr: "", timedOut: false, notFound: false });
	const session = await createSession({ id: "yolo", agentDir, workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: true, exec, fetchFn: model.fetchFn, cloud: { enabled: true, provider: "copilot-cli" } });
	try {
		session.send("Run the command, write the file and ask about the value");
		await until(session, (e) => e.type === "proposal" && e.state === "pending");
		session.setYolo(true);
		const question = await until(session, (e) => e.type === "question" && e.pending === true);
		expect(session.events).toContainEqual(expect.objectContaining({ type: "proposal", kind: "command", state: "accepted" }));
		expect(session.events).toContainEqual(expect.objectContaining({ type: "step", tool: "run_shell", status: "error", result: "Exit code: 3" }));
		expect(session.events).toContainEqual(expect.objectContaining({ type: "proposal", kind: "edit", path: "made.txt", state: "accepted" }));
		expect(session.events).toContainEqual(expect.objectContaining({ type: "question", kind: "cloud_preview", answer: "Send", pending: false }));
		expect(session.events).toContainEqual(expect.objectContaining({ type: "step", tool: "ask_cloud", status: "ok", result: "Fake cloud reply" }));
		expect(session.answer?.(question.type === "question" ? question.id : "", "Two")).toBe(true);
		await until(session, (e) => e.type === "status" && e.state === "idle");
	} finally { await session.close(); }
}, 10_000);

it("writes the approval and the session id into the trace", async () => {
	const { readFile, readdir } = await import("node:fs/promises");
	const agentDir = path.join(root, "agents", "general");
	const workspace = path.join(root, "work");
	await mkdir(agentDir, { recursive: true });
	await mkdir(workspace);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "General", tools: ["run_shell"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are a helpful assistant.\n");
	const model = fakeModel(["@tool run_shell\ncommand: echo made > made.txt\n@end", "Stopped."]);
	const runsDir = path.join(root, "runs");
	const session = await createSession({ id: "sid1", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir, askFirst: true, exec: ctx().exec, fetchFn: model.fetchFn });
	const dirOf = async () => path.join(runsDir, (await readdir(runsDir))[0]!);
	const summary = async () => JSON.parse(await readFile(path.join(await dirOf(), "summary.json"), "utf8")) as Record<string, unknown>;
	expect(await summary()).toMatchObject({ sessionId: "sid1", task: "" });
	session.send("make a file");
	const proposal = await until(session, (e) => e.type === "proposal" && e.state === "pending") as Extract<SessionEvent, { type: "proposal" }>;
	expect(await summary()).toMatchObject({ task: "make a file" });
	session.resolve(proposal.id, true);
	await until(session, (e) => e.type === "proposal" && e.state === "accepted");
	await until(session, (e) => e.type === "status" && e.state === "idle");
	const lines = (await readFile(path.join(await dirOf(), "trace.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
	const approvals = lines.filter((line) => line.type === "proposal");
	expect(approvals.map((line) => line.state)).toEqual(["pending", "accepted"]);
	expect(approvals[0]).toMatchObject({ kind: "command", command: "echo made > made.txt", isNew: true });
	expect(approvals[0]).not.toHaveProperty("diff");
	expect(await summary()).toMatchObject({ sessionId: "sid1", task: "make a file" });
}, 30_000);

it("limits output by characters as well as lines, keeping the end", async () => {
	const result = await runShell.run({ command: `node -e "process.stdout.write('x'.repeat(50000) + 'END')"` }, ctx());
	expect(result.ok).toBe(true);
	expect(result.text.startsWith("Exit code: 0")).toBe(true);
	expect(result.text.length).toBeLessThan(9000);
	expect(result.text).toContain("END");
	expect(result.text).toContain("characters");
});
