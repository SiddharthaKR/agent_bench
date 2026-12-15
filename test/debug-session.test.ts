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
const write = (n: number) => `@tool write_file\npath: dut.sv\n---\nmodule dut; // revision ${n}\nendmodule\n@end`;
const SIM = "@tool run_sim\nfiles: dut.sv tb.sv\n@end";
const FAIL = "FAIL check_count_3 time=36000 expected=3 got=4\nPASS check_count_1\n";

let root: string;
let workspace: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "agentbench-d4-"));
	workspace = path.join(root, "work");
	await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
	await mkdir(workspace, { recursive: true });
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "compile", "run_sim"] }));
	await writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an FPGA engineer.\n");
	await writeFile(path.join(workspace, "tb.sv"), "module tb; endmodule\n");
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function run(replies: string[], outputs: string[]): Promise<string[]> {
	let sims = 0;
	const exec: Exec = async (program) => ({ code: 0, stdout: /vvp/.test(program) ? (outputs[sims++] ?? "PASS: a\n") : "", stderr: "", timedOut: false, notFound: false });
	const session: Session = await createSession({
		id: "d4", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: false, exec, fetchFn: fakeModel(replies).fetchFn,
	});
	let worked = false;
	const done = new Promise<void>((resolve) => {
		const off = session.subscribe((e: SessionEvent) => {
			if (e.type === "status" && e.state !== "idle") worked = true;
			if (e.type === "status" && e.state === "idle" && worked) { off(); resolve(); }
		});
	});
	session.send("Fix the counter.");
	await done;
	return session.events.filter((e) => e.type === "step" && e.tool === "run_sim" && e.status !== "running").map((e) => (e as { result: string }).result);
}

describe("D4 in a chat session", () => {
	it("stops rewriting on the third identical failure across edits", async () => {
		const results = await run([write(1), SIM, write(2), SIM, write(3), SIM, "Done."], [FAIL, FAIL, FAIL]);
		expect(results).toHaveLength(3);
		expect(results[1]).not.toContain("Same failure");
		expect(results[2]).toContain("Same failure 3 times across 3 edits: check_count_3");
		expect(results[2]).not.toMatch(/rewrite it completely/);
	});
	it("reports a regression naming the last passing turn", async () => {
		const results = await run([write(1), SIM, write(2), SIM, "Done."], ["PASS: a\nPASS: b\n", FAIL]);
		expect(results[1]).toMatch(/Regression: sim dut\.sv tb\.sv passed at turn \d+/);
	});
});
