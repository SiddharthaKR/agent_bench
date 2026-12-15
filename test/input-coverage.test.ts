import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

function fakeModel(replies: string[]) {
	let n = 0;
	const fetchFn = (async () => {
		const content = replies[n++] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { content, reasoning: "" }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn };
}

const passExec: Exec = async () => ({ code: 0, stdout: "PASS: 4 checks\n", stderr: "", timedOut: false, notFound: false });

function until(session: Session, test: (e: SessionEvent) => boolean): Promise<SessionEvent> {
	return new Promise((resolve) => {
		const off = session.subscribe((e) => { if (test(e)) { off(); resolve(e); } });
	});
}

let root: string;
let workspace: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "agentbench-cov-"));
	workspace = path.join(root, "work");
	await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
	await mkdir(workspace, { recursive: true });
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "replace_lines", "compile", "run_sim"] }));
	await writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an FPGA engineer.\n");
	await writeFile(path.join(workspace, "other.sv"), "module other; endmodule\n");
	await writeFile(path.join(workspace, "tb_other.sv"), "module tb_other; endmodule\n");
});
afterEach(() => rm(root, { recursive: true, force: true }));

it("session: editing dut.sv then simulating other files does not end with a passed verdict", async () => {
	const model = fakeModel([
		"@tool write_file\npath: dut.sv\n---\nmodule dut;\nendmodule\n@end",
		"@tool compile\nfiles: dut.sv\n@end",
		"@tool run_sim\nfiles: other.sv tb_other.sv\n@end",
		"Verified.", "Verified.",
	]);
	const session = await createSession({
		id: "cov", agentDir: path.join(root, "agents", "fpga"), workspace,
		server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog"], simulate: ["vvp"] },
		runsDir: path.join(root, "runs"), askFirst: false, verifyAfterEdit: true, exec: passExec, fetchFn: model.fetchFn,
	});
	let worked = false;
	const done = until(session, (e) => { if (e.type === "status" && e.state !== "idle") worked = true; return e.type === "status" && e.state === "idle" && worked; });
	session.send("Create dut and verify it.");
	await done;
	const walkthroughs = session.events.filter((e) => e.type === "walkthrough");
	expect(walkthroughs.length).toBeGreaterThan(0);
	expect(walkthroughs.at(-1)).not.toMatchObject({ verification: "passed" });
});

import { buildWalkthrough } from "../src/walkthrough.ts";

describe("R9 unknown inputs cover nothing", () => {
	const st = (id: string, tool: string, target: string, call = "", result = "ok"): SessionEvent => ({ type: "step", id, tool, target, status: "ok", thinking: "", call, result });
	const ed = (id: string, file: string): SessionEvent[] => [st(id, "write_file", file), { type: "proposal", id, path: file, isNew: false, diff: [{ kind: "add", text: "x", line: 1 }], state: "accepted" }];
	const walk = (events: SessionEvent[], extra: object = {}) => buildWalkthrough({ id: "w", events, modelCalls: 1, seconds: 1, ...extra })!;

	it("a shell iverilog run does not verify edited RTL", () => {
		const wt = walk([...ed("e1", "a.v"), ...ed("e2", "b.v"), st("sh", "run_shell", "iverilog other.v", "@tool run_shell\ncommand: iverilog other.v\n@end")]);
		expect(wt.verdict?.state).not.toBe("passed");
		expect(wt.verdict?.remaining).toContain("compile");
		expect(wt.verdict?.uncovered?.[0]?.files).toEqual(expect.arrayContaining(["a.v", "b.v"]));
	});

	it("a custom check tool with no recorded inputs does not verify edited RTL", () => {
		const wt = walk([...ed("e", "dut.sv"), st("c", "compile", "dut.sv", "@tool compile\nfiles: dut.sv\n@end"), st("x", "cocotb_sim", "")], { checkTools: new Set(["cocotb_sim"]) });
		expect(wt.verdict?.state).not.toBe("passed");
		expect(wt.verdict?.remaining).toContain("simulation");
	});

	it("a case-distinct file is not the edited file", () => {
		const wt = walk([...ed("e", "Top.v"), st("c", "compile", "top.v", "@tool compile\nfiles: top.v\n@end"), st("s", "run_sim", "top.v tb.v", "@tool run_sim\nfiles: top.v tb.v\n@end")]);
		expect(wt.verdict?.state).not.toBe("passed");
	});
});
