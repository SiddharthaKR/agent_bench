import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 90_000 });
import { loadAgent } from "../src/agent.ts";
import { resolveCocotb } from "../src/autonomous/cocotb-backend.ts";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

const agentsRoot = path.resolve(import.meta.dirname, "../agents");
const available = !("error" in resolveCocotb());
const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });

function fakeModel(replies: string[]) {
	const requests: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}
function idleAfterWork(session: Session) {
	let worked = false;
	return new Promise<void>((resolve) => {
		const check = (e: SessionEvent) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) resolve(); };
		session.events.forEach(check); session.subscribe(check);
	});
}

let root: string;
let workspace: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "agentbench-cocotb-chat-")); workspace = path.join(root, "work"); await mkdir(workspace); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const BUGGY = "module cnt(input clk, input rst, output reg [3:0] q);\nalways @(posedge clk) if (rst) q <= 0; else q <= q + 2;\nendmodule\n";
const FIXED = BUGGY.replace("q + 2", "q + 1");
const BENCH = `import cocotb
from cocotb.triggers import RisingEdge, Timer
from bench_contract import check, start_clock

@cocotb.test()
async def count(dut):
    start_clock(dut.clk)
    dut.rst.value = 1
    await RisingEdge(dut.clk); await RisingEdge(dut.clk)
    dut.rst.value = 0
    for i in range(1, 6):
        await RisingEdge(dut.clk)
        await Timer(1, "ns")
        check("COUNT", int(dut.q.value) == i, "q=%s expected %d" % (dut.q.value, i))
`;
const call = (name: string, args: Record<string, string>, body?: string) => `@tool ${name}\n${Object.entries(args).map(([k, v]) => `${k}: ${v}`).join("\n")}${body === undefined ? "" : `\n---\n${body}`}\n@end`;

describe("cocotb in a Work chat session (opt-in agent)", () => {
	it("keeps cocotb_sim out of the default FPGA agent's advertised tools", async () => {
		const def = await loadAgent(path.join(agentsRoot, "fpga"), { chat: true });
		expect(def.specs.map((s) => s.name)).not.toContain("cocotb_sim");
		expect(def.systemPrompt).not.toMatch(/cocotb/i);
		const opt = await loadAgent(path.join(agentsRoot, "fpga-cocotb"), { chat: true });
		expect(opt.specs.map((s) => s.name)).toContain("cocotb_sim");
		const strip = (names: string[]) => names.filter((n) => n !== "cocotb_sim");
		expect(strip(opt.specs.map((s) => s.name)).sort()).toEqual(def.specs.map((s) => s.name).sort());
	});

	it.skipIf(!available)("writes a bench, runs it, sees the real failure, fixes the RTL and reports the real pass", async () => {
		await writeFile(path.join(workspace, "cnt.sv"), BUGGY);
		const model = fakeModel([
			call("write_file", { path: "tb_cnt.py" }, BENCH),
			call("cocotb_sim", { bench: "tb_cnt.py", files: "cnt.sv", top: "cnt" }),
			call("write_file", { path: "cnt.sv" }, FIXED),
			call("cocotb_sim", { bench: "tb_cnt.py", files: "cnt.sv", top: "cnt" }),
			"The counter now passes: 5 of 5 checks.",
		]);
		const session = await createSession({
			id: "c1", agentDir: path.join(agentsRoot, "fpga-cocotb"), workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] },
			runsDir: path.join(root, "runs"), askFirst: false, exec: okExec, fetchFn: model.fetchFn,
		});
		const done = idleAfterWork(session);
		session.send("Write a testbench for cnt.sv using cocotb, run it, and fix the RTL if it fails.");
		await done;
		const toolResults = model.requests.flatMap((r) => r.messages).filter((m) => m.role === "user" && /cocotb simulation/.test(m.content)).map((m) => m.content);
		expect(toolResults.some((t) => /cocotb simulation FAILED: [1-9]\d* of \d+ checks failed/.test(t))).toBe(true);
		expect(toolResults.some((t) => /cocotb simulation PASSED: 5 checks/.test(t))).toBe(true);
		expect(await readFile(path.join(workspace, "cnt.sv"), "utf8")).toContain("q + 1");
	}, 90_000);
});
