import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

// Daily H5, RFSoC board t02 (b711-s2): the model repeated one search until the loop guard stopped the turn, with the
// register file's parameters already in hand, and the user got no answer at all.
describe("after the loop guard stops a turn", { timeout: 30_000 }, () => {
	let root: string;
	const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
	const open = async (replies: string[], ja = false) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "stop-final-"));
		const workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(workspace, { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "search_code"], smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "regs.v"), "module regs;\nreg [31:0] slv_reg0; // gpio_sel0\nreg [31:0] slv_reg1; // gpio_sel1\nendmodule\n");
		const requests: { system: string; tools: boolean }[] = [];
		let n = 0;
		const fetchFn = (async (_url: unknown, init: { body: string }) => {
			const body = JSON.parse(init.body) as { messages: { role: string; content: string }[]; tools?: unknown[] };
			requests.push({ system: body.messages.find((m) => m.role === "system")?.content ?? "", tools: Boolean(body.tools?.length) });
			return new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		const session = createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir: path.join(root, "runs"), askFirst: false, exec: okExec, fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
		return { session: await session, requests };
	};
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const idle = (session: Session) => new Promise<void>((resolve) => {
		let worked = false;
		const off = session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) { off(); resolve(); } });
	});
	const agentText = (session: Session) => (session.events.filter((e) => e.type === "agent").pop() as Extract<SessionEvent, { type: "agent" }> | undefined)?.text ?? "";
	const search = "@tool search_code\npattern: slv_reg\npath: regs.v\n@end";

	it("asks once, without tools, for an answer from what the tools returned", async () => {
		const { session, requests } = await open([search, search, search, search, search, "regs.v:2 slv_reg0 at 0x00 is gpio_sel0; regs.v:3 slv_reg1 at 0x04 is gpio_sel1."]);
		const done = idle(session);
		session.send("List the registers of regs.v and their offsets.");
		await done;
		expect(agentText(session)).toBe("regs.v:2 slv_reg0 at 0x00 is gpio_sel0; regs.v:3 slv_reg1 at 0x04 is gpio_sel1.");
		const last = requests[5]!;
		expect(last.system).toContain("Your tool calls were stopped");
		expect(last.system).not.toContain("@tool search_code");
		expect(requests.filter((r) => r.system.includes("Your tool calls were stopped"))).toHaveLength(1);
	});
	it("ends with the stop reason when that answer is empty or asks for a tool again", async () => {
		const { session, requests } = await open([search, search, search, search, search, search, search, search]);
		const done = idle(session);
		session.send("List the registers of regs.v and their offsets.");
		await done;
		expect(requests.filter((r) => r.system.includes("Your tool calls were stopped"))).toHaveLength(1);
		expect(requests).toHaveLength(6);
		expect(session.events.some((e) => e.type === "step" && e.status === "ok" && e.tool === "search_code")).toBe(true);
	});
});
