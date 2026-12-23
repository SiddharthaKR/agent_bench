// REL3-A6 check 4: in one Work session the static-lifetime warning is deduplicated per accepted turn,
// not per session (the session keeps one tool context, and specTexts, across turns).
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import { realExec } from "../src/tools/exec.ts";

const ICARUS = [path.join("C:", "iverilog", "bin", "iverilog.exe"), "iverilog"].find((c) => (path.isAbsolute(c) ? existsSync(c) : spawnSync(c, ["-V"]).status === 0));
const LIFETIME = "warning: Static variable initialization requires explicit lifetime in this context.";
const WRITE = (file: string, body: string) => `@tool write_file\npath: ${file}\n---\n${body}\n@end`;
const body = "module c (input logic clk, input logic rst, input logic up, output logic [3:0] q);\n\talways_ff @(posedge clk) begin\n\t\tif (rst) q <= '0;\n\t\telse begin\n\t\t\tlogic [3:0] d = 0;\n\t\t\tif (up) d = d + 1;\n\t\t\tq <= q + d;\n\t\tend\n\tend\nendmodule";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "lifetime-session-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe.skipIf(!ICARUS)("static-lifetime warning in a Work session (real Icarus)", () => {
	for (const [lang, first, second] of [["en", "Edit rtl/c.sv", "Edit rtl/c.sv again"], ["ja", "rtl/c.sv を編集してください。", "もう一度 rtl/c.sv を編集してください。"]] as const) {
		it(`[${lang}] one warning per accepted turn: once in turn 1 (two edits), again in turn 2`, async () => {
			const workspace = path.join(root, "work");
			await mkdir(path.join(workspace, "rtl"), { recursive: true });
			const agentDir = path.join(root, "agents", "fpga");
			await mkdir(agentDir, { recursive: true });
			await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["read_file", "write_file"] }));
			await writeFile(path.join(agentDir, "prompt.md"), "FPGA.\n");
			// Turn 1: edit, identical edit, done. Turn 2: identical edit, done.
			const replies = [WRITE("rtl/c.sv", body), WRITE("rtl/c.sv", body), "Done.", WRITE("rtl/c.sv", body), "Done."];
			const requests: { messages: { role: string; content: string }[] }[] = [];
			const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
				requests.push(JSON.parse(String(init?.body)));
				const content = replies[requests.length - 1] ?? "Done.";
				return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
			}) as unknown as typeof fetch;
			const session = await createSession({
				id: `s-${lang}`, agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" },
				commands: { compile: [ICARUS!, "-g2012", "-o", "{out}", "{files}"], simulate: [] }, runsDir: path.join(root, "runs"),
				askFirst: false, verifyAfterEdit: false, compileAfterEdit: true, exec: realExec, fetchFn,
			});
			const turn = (text: string) => new Promise<void>((resolve) => {
				let worked = false;
				const off = session.subscribe((event) => {
					if (event.type !== "status") return;
					if (event.state !== "idle") worked = true;
					else if (worked) { off?.(); resolve(); }
				});
				session.send(text);
			});
			await turn(first);
			await turn(second);
			const fed = (i: number) => requests[i]!.messages.at(-1)!.content;
			expect(fed(1)).toMatch(/Compile: PASS/);
			expect(fed(1)).toContain(`rtl/c.sv:5: ${LIFETIME}`);
			expect(fed(2)).toMatch(/Compile: PASS/);
			expect(fed(2)).not.toContain(LIFETIME);
			// Turn 2's write is byte-identical, so the turn changed nothing: Daily H8 asks once for the requested change.
			expect(requests.length).toBe(6);
			expect(fed(4)).toMatch(/Compile: PASS/);
			expect(fed(4)).toContain(`rtl/c.sv:5: ${LIFETIME}`);
			expect(fed(5)).toMatch(/no project file has been changed/);
		}, 60_000);
	}
});
