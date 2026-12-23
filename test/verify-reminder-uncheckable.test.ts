import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

// RV1c (t08 and t09, nine firings in chains 10 and 11): after a .py or .tcl edit the reminder asked for a check that no
// tool here can run. The model ran a pointless vivado_build or a declined pip install, then ended on a question. With no
// built-in check for any changed file and no project check listed, the extra model call is skipped and the answer says
// plainly that the change was not checked. HDL edits keep the reminder.
function fakeModel(replies: string[]) {
	const requests: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}
const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
const idle = (session: Session) => new Promise<void>((resolve) => {
	let worked = false;
	const off = session.subscribe((e) => {
		if (e.type !== "status") return;
		if (e.state !== "idle") worked = true;
		if (worked && e.state === "idle") { off(); resolve(); }
	});
});

let root: string;
let workspace: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "rv1c-"));
	workspace = path.join(root, "work");
	await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
	await mkdir(workspace, { recursive: true });
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "compile", "run_sim", "vivado_build"] }));
	await writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an FPGA engineer.\n");
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function run(write: string, ja = false) {
	const model = fakeModel([write, "Done.", "Done again."]);
	const session = await createSession({
		id: "rv1c", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: false, verifyAfterEdit: true,
		exec: okExec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
	});
	const done = idle(session);
	session.send("Update the script.");
	await done;
	const answer = session.events.filter((e): e is Extract<SessionEvent, { type: "agent" }> => e.type === "agent").at(-1)?.text ?? "";
	const reminded = model.requests.some((r) => r.messages.some((m) => m.role === "user" && /no successful check ran|has not run after the last edit/.test(m.content)));
	return { calls: model.requests.length, answer, reminded };
}
const write = (file: string, body: string) => `@tool write_file\npath: ${file}\n---\n${body}\n@end`;
const TCL = write("scripts/report.tcl", "set fd [open report.rpt r]\nputs [gets $fd]\nclose $fd");
const PY = write("tools/gen.py", "def main():\n    print('ok')\n");

describe("RV1c verification reminder with no available check", () => {
	it.each([["Tcl", TCL], ["Python", PY]])("skips the reminder after a %s edit and says the change was not checked (EN)", async (_kind, call) => {
		const { calls, answer, reminded } = await run(call);
		expect(reminded).toBe(false);
		expect(calls).toBe(2);
		expect(answer).toContain("Done.");
		expect(answer).toMatch(/\(Status: no check available here covers (scripts\/report\.tcl|tools\/gen\.py), so this change was not run or checked\.\)/);
	});
	it("says so in Japanese", async () => {
		const { calls, answer, reminded } = await run(TCL, true);
		expect(reminded).toBe(false);
		expect(calls).toBe(2);
		expect(answer).toContain("（状況: scripts/report.tcl を確認できるチェックがここにはないため、この変更は実行も確認もされていません。）");
	});
	it("keeps the reminder for an HDL edit, and when HDL changed alongside a script", async () => {
		expect((await run(write("rtl/a.v", "module a;\nendmodule"))).reminded).toBe(true);
		const both = `@tool write_file\npath: rtl/b.v\n---\nmodule b;\nendmodule\n@end`;
		const model = fakeModel([TCL, both, "Done.", "Done again."]);
		const session = await createSession({ id: "rv1c-mixed", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: false, verifyAfterEdit: true, exec: okExec, fetchFn: model.fetchFn });
		const done = idle(session);
		session.send("Update both.");
		await done;
		expect(model.requests.some((r) => r.messages.some((m) => m.role === "user" && /no successful check ran/.test(m.content)))).toBe(true);
	});
	it("keeps the reminder when the project lists a check of its own", async () => {
		await writeFile(path.join(workspace, "project.json"), JSON.stringify({ commands: { test: { run: "echo ok", label: "Tests", seconds: 60 } }, agentTools: ["test"] }));
		const { reminded, answer } = await run(PY);
		expect(reminded).toBe(true);
		expect(answer).not.toContain("not run or checked");
	});
});
