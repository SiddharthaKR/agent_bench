// REL3-A6 check 3: a passing post-edit compile must still deliver Icarus's static-lifetime warning
// for the edited file (the D early-full slip at d318015 was dropped by passHints on PASS).
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { runAgent } from "../src/agent.ts";
import { realExec } from "../src/tools/exec.ts";
import type { Exec, ExecResult } from "../src/types.ts";

const LIFETIME = "warning: Static variable initialization requires explicit lifetime in this context.";
const WRITE = (file: string, body: string) => `@tool write_file\npath: ${file}\n---\n${body}\n@end`;
const hasIcarus = spawnSync("iverilog", ["-V"], { env: withIcarusOnPath() }).status === 0;

const header = "module c (input logic clk, input logic rst, input logic up, output logic [3:0] q);\n";
const staticInit = `${header}\talways_ff @(posedge clk) begin\n\t\tif (rst) q <= '0;\n\t\telse begin\n\t\t\tlogic [3:0] d = 0;\n\t\t\tif (up) d = d + 1;\n\t\t\tq <= q + d;\n\t\tend\n\tend\nendmodule`;
const separate = staticInit.replace("logic [3:0] d = 0;", "logic [3:0] d;\n\t\t\td = 0;");
const explicitStatic = staticInit.replace("logic [3:0] d = 0;", "static logic [3:0] d = 0;");
const moved = staticInit.replace("\t\tif (rst) q <= '0;\n", "\t\tif (rst) q <= '0; // reset\n\n");

let root: string;
let workspace: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "edit-lifetime-"));
	workspace = path.join(root, "work");
	await mkdir(path.join(workspace, "rtl"), { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function fakeModel(replies: string[]) {
	const requests: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

async function run(replies: string[], exec: Exec, task = "Fix rtl/c.sv") {
	const agentDir = path.join(root, "fpga");
	await mkdir(agentDir, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "t", tools: ["read_file", "write_file"], smallFileLines: 0 }));
	await writeFile(path.join(agentDir, "prompt.md"), "Edit the file.\n");
	const model = fakeModel(replies);
	await runAgent({
		agentDir, workspace, task, server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: [] },
		runsDir: path.join(root, "runs"), compileAfterEdit: true, exec, fetchFn: model.fetchFn,
	});
	// Tool result i is the user message fed with request i+1.
	return (i: number) => model.requests[i + 1]!.messages.at(-1)!.content;
}

// realExec takes no env: put Icarus on this process's PATH, as the D3 runner does.
for (const [k, v] of Object.entries(withIcarusOnPath(process.env as Record<string, string>))) if (typeof v === "string") process.env[k] = v;
const icarus: Exec = realExec;

describe.skipIf(!hasIcarus)("passing compile keeps the static-lifetime warning (real Icarus 12)", () => {
	for (const task of ["Fix rtl/c.sv", "rtl/c.sv を修正してください。"]) {
		it(`[${/[\u3040-\u30ff]/.test(task) ? "ja" : "en"}] delivers the located warning once, verbatim, with PASS`, async () => {
			const fed = await run([WRITE("rtl/c.sv", staticInit), WRITE("rtl/c.sv", staticInit)], icarus, task);
			const first = fed(0);
			expect(first).toMatch(/Compile: PASS/);
			expect(first).toContain(`rtl/c.sv:5: ${LIFETIME}`);
			// The identical edit again: same evidence, no repeat.
			expect(fed(1)).toMatch(/Compile: PASS/);
			expect(fed(1)).not.toContain(LIFETIME);
		});
	}
	it("controls stay silent: separate assignment and explicit static", async () => {
		const fed = await run([WRITE("rtl/c.sv", separate), WRITE("rtl/c.sv", explicitStatic)], icarus);
		expect(fed(0)).toMatch(/Compile: PASS/);
		expect(fed(0)).not.toContain(LIFETIME);
		expect(fed(1)).toMatch(/Compile: PASS/);
		expect(fed(1)).not.toContain(LIFETIME);
	});
	it("changed evidence (the warning moves to another line) is delivered again; a new task starts clean", async () => {
		const fed = await run([WRITE("rtl/c.sv", staticInit), WRITE("rtl/c.sv", moved)], icarus);
		expect(fed(0)).toContain(`rtl/c.sv:5: ${LIFETIME}`);
		expect(fed(1)).toContain(`rtl/c.sv:6: ${LIFETIME}`);
		const fresh = await run([WRITE("rtl/c.sv", staticInit)], icarus);
		expect(fresh(0)).toContain(`rtl/c.sv:5: ${LIFETIME}`);
	});
});

describe("passing compile lifetime warning, scripted compiler output", () => {
	const ok = (stderr: string): ExecResult => ({ code: 0, stdout: "", stderr, timedOut: false, notFound: false });
	const at = (file: string) => path.join(workspace, file);
	it("keeps the lifetime warning when it is second behind an unrelated warning", async () => {
		const exec: Exec = async () => ok(`${at("rtl/c.sv")}:2: warning: Port 3 (q) of c expects 4 bits, got 1.\n${at("rtl/c.sv")}:5: ${LIFETIME}`);
		const fed = await run([WRITE("rtl/c.sv", staticInit)], exec);
		expect(fed(0)).toMatch(/Compile: PASS/);
		expect(fed(0)).toContain(`rtl/c.sv:5: ${LIFETIME}`);
	});
	it("ignores a lifetime warning located in an unrelated file and repeated identical lines", async () => {
		await writeFile(at("rtl/other.sv"), "module other; endmodule\n");
		const exec: Exec = async () => ok(`${at("rtl/other.sv")}:3: ${LIFETIME}\n${at("rtl/other.sv")}:3: ${LIFETIME}`);
		const fed = await run([WRITE("rtl/c.sv", staticInit)], exec);
		expect(fed(0)).toMatch(/Compile: PASS/);
		expect(fed(0)).not.toContain(LIFETIME);
	});
	it("synthetic automatic control: a compiler that accepts automatic without the warning adds nothing", async () => {
		const exec: Exec = async () => ok("");
		const fed = await run([WRITE("rtl/c.sv", staticInit.replace("logic [3:0] d = 0;", "automatic logic [3:0] d = 0;"))], exec);
		expect(fed(0)).toMatch(/Compile: PASS/);
		expect(fed(0)).not.toContain(LIFETIME);
	});
	it("repeated warnings in the edited file are listed once each, at most two", async () => {
		const exec: Exec = async () => ok([5, 5, 6, 7].map((n) => `${at("rtl/c.sv")}:${n}: ${LIFETIME}`).join("\n"));
		const fed = await run([WRITE("rtl/c.sv", staticInit)], exec);
		const lines = fed(0).split("\n").filter((l) => l.includes(LIFETIME));
		expect(lines).toEqual([`rtl/c.sv:5: ${LIFETIME}`, `rtl/c.sv:6: ${LIFETIME}`]);
	});
});

it("source under test is untouched by the probe", async () => {
	await writeFile(path.join(workspace, "rtl/c.sv"), staticInit);
	expect(await readFile(path.join(workspace, "rtl/c.sv"), "utf8")).toBe(staticInit);
});

describe.skipIf(!hasIcarus)("Factory repair worker path (factoryOutputs, real Icarus)", () => {
	for (const task of ["Repair rtl/c.sv", "rtl/c.sv を修復してください。"]) {
		it(`[${/[\u3040-\u30ff]/.test(task) ? "ja" : "en"}] a factory step owning the HDL file gets the located warning on PASS`, async () => {
			const agentDir = path.join(root, "factory-rtl");
			await mkdir(agentDir, { recursive: true });
			await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "factory-rtl", tools: ["read_file", "write_file"], smallFileLines: 0 }));
			await writeFile(path.join(agentDir, "prompt.md"), "Repair the assigned file.\n");
			const model = fakeModel([WRITE("rtl/c.sv", staticInit)]);
			await runAgent({
				agentDir, workspace, task, server: { baseUrl: "http://fake/v1", model: "fake" },
				commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: [] },
				runsDir: path.join(root, "runs"), factoryOutputs: ["rtl/c.sv"], exec: icarus, fetchFn: model.fetchFn,
			});
			const fed = model.requests[1]!.messages.at(-1)!.content;
			expect(fed).toMatch(/Compile: PASS/);
			expect(fed).toContain(`rtl/c.sv:5: ${LIFETIME}`);
		});
	}
});
