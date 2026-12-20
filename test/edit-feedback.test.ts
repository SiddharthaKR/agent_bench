// REL3-A6 D3: the shared post-edit hook reports what an RTL edit lost, in the same worker turn, before any simulation.
// Replays d2-4 round 3 exactly: the worker's replace_lines 19-20 fixed `full` and deleted `assign rd_data`.
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runAgent } from "../src/agent.ts";
import type { ChatMessage } from "../src/model.ts";
import type { Exec } from "../src/types.ts";
import { detectEngine } from "../src/tools/edit_lint.ts";
import { realExec } from "../src/tools/index.ts";

const replay = path.join(import.meta.dirname, "..", "evals", "d3", "replay");
const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "edit-feedback-")); });
afterEach(() => rm(root, { recursive: true, force: true }));

async function replayEdit(options: { editIntegrity?: boolean; editLint?: boolean }, exec: Exec = okExec) {
	const agentDir = path.join(root, "agents", "fpga");
	const workspace = path.join(root, "work");
	await mkdir(agentDir, { recursive: true });
	await mkdir(path.join(workspace, "hw", "rtl"), { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "replace_lines"], maxTurns: 6 }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are an FPGA engineer.\n");
	await writeFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), await readFile(path.join(replay, "d2-4-r3-before.sv"), "utf8"));
	const requests: { messages: ChatMessage[] }[] = [];
	const replies = [
		"@tool replace_lines\npath: hw/rtl/sync_fifo.sv\nfrom: 19\nto: 20\n---\nassign full = (wr_ptr[AW] != rd_ptr[AW]) && (wr_ptr[AW-1:0] == rd_ptr[AW-1:0]);\n@end",
		"Done.",
	];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		const body = JSON.parse(String(init?.body));
		requests.push(body);
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: replies[requests.length - 1] ?? "Done." }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	const result = await runAgent({ agentDir, workspace, task: "Fix full.", server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [], lint: ["verilator", "--lint-only", "-Wall", "{files}"] } as never, runsDir: path.join(root, "runs"), exec, fetchFn, ...options });
	const after = await readFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), "utf8");
	return { result, toolResult: requests[1]!.messages.at(-1)!.content, after };
}

it("tells the worker in the same turn that its edit deleted the rd_data driver (d2-4 round 3)", async () => {
	const on = await replayEdit({ editIntegrity: true });
	// The scripted edit reproduces the saved revision exactly.
	expect(on.after.replace(/\r\n/g, "\n")).toBe((await readFile(path.join(replay, "d2-4-r3-after.sv"), "utf8")).replace(/\r\n/g, "\n"));
	expect(on.toolResult).toMatch(/Integrity: rd_data \(output\) had a driver before this edit and has none now\./);
	expect(on.toolResult).toMatch(/Integrity: Removed and not re-added: 20\| assign rd_data = mem\[rd_ptr\[AW-1:0\]\];/);
	expect(on.result.features?.editIntegrity).toEqual({ enabled: true, findings: 2 });
});

it("adds nothing when the switch is off", async () => {
	const off = await replayEdit({});
	expect(off.toolResult).not.toMatch(/had a driver|Removed and not re-added/);
	expect(off.result.features?.editIntegrity).toBeUndefined();
});

const engine = await detectEngine(realExec, os.tmpdir());
it.skipIf(engine.engine === "builtin")("adds the new Verilator UNDRIVEN warning for rd_data when lint is on", async () => {
	const on = await replayEdit({ editLint: true }, realExec);
	expect(on.toolResult).toMatch(/Lint: .*%Warning-UNDRIVEN: .*rd_data/);
	expect(on.result.features?.editLint?.enabled).toBe(true);
	expect(on.result.features?.editLint?.findings).toBeGreaterThan(0);
	expect(on.toolResult).not.toMatch(/Integrity:/);
}, 60_000);
