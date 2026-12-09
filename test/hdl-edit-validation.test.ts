import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.ts";
import { checkHdlStructure } from "../src/tools/hdl_check.ts";
import { parseReply } from "../src/protocol.ts";
import { replaceLines } from "../src/tools/replace_lines.ts";
import { writeFile as writeFileTool } from "../src/tools/write_file.ts";
import type { Exec, ExecResult } from "../src/types.ts";

const GOOD = "// header\n`timescale 1ns/1ps\nmodule a(input x, output y); // end of module\n  assign y = x; /* endmodule */ wire [7:0] s = \"endmodule\";\nendmodule\n\nmodule b; endmodule : b\n";

describe("lexical HDL structure check", () => {
	it("accepts comments, strings, directives, multiple modules, packages and interfaces", () => {
		expect(checkHdlStructure(GOOD)).toBeUndefined();
		expect(checkHdlStructure("package p; localparam W = 8; endpackage\ninterface i; logic v; endinterface\nimport p::*;\n`define X(a) \\\n  a + 1\nmodule m; endmodule\n")).toBeUndefined();
	});
	it("rejects prose pasted after a module, with line and construct", () => {
		const problem = checkHdlStructure("module a;\nendmodule\n\nThis design registers the input and outputs it.\n");
		expect(problem).toMatchObject({ kind: "text-outside-module", line: 4 });
		expect(problem!.construct).toContain("This design registers");
	});
	it("rejects a duplicate endmodule and a missing one", () => {
		expect(checkHdlStructure("module a;\nendmodule\nendmodule\n")).toMatchObject({ kind: "extra-end", line: 3, construct: "endmodule" });
		expect(checkHdlStructure("module a;\nassign x = 1;\n")).toMatchObject({ kind: "unclosed", line: 1 });
		expect(checkHdlStructure("module a;\nmodule b;\nendmodule\n")).toMatchObject({ kind: "unclosed", line: 2 });
		expect(checkHdlStructure("module a;\nendpackage\n")).toMatchObject({ kind: "mismatched-end" });
	});
	it("rejects a pasted tool call and empty text", () => {
		expect(checkHdlStructure("@tool write_file\npath: a.v\nmodule a; endmodule")).toMatchObject({ kind: "text-outside-module", line: 1 });
		expect(checkHdlStructure("  \n")).toMatchObject({ kind: "empty" });
	});
});

describe("malformed tool bodies", () => {
	it("keeps the body exactly as sent so the check, not the parser, decides", () => {
		const reply = parseReply("@tool write_file\npath: rtl/a.sv\n---\nmodule a;\nendmodule\nHere is the fixed design.\n@end");
		expect(reply.kind === "call" && reply.call.body).toBe("module a;\nendmodule\nHere is the fixed design.");
		expect(checkHdlStructure(reply.kind === "call" ? reply.call.body! : "")).toMatchObject({ kind: "text-outside-module", line: 3 });
	});
});

let ws: string;
beforeEach(async () => { ws = await mkdtemp(path.join(os.tmpdir(), "hdl-edit-")); });
afterEach(async () => { await rm(ws, { recursive: true, force: true }); });
const ctx = (outputs?: string[]) => ({ workspace: ws, exec: (async () => { throw new Error("no exec"); }) as unknown as Exec, commands: { compile: [], simulate: [] }, ...(outputs ? { factoryOutputs: outputs } : {}) });
const get = (name: string) => readFile(path.join(ws, name), "utf8");

describe("declared complete HDL outputs", () => {
	it("leaves bytes unchanged when write_file content is malformed, and accepts the corrected call", async () => {
		await writeFile(path.join(ws, "a.sv"), "module a; endmodule\n");
		const bad = await writeFileTool.run({ path: "a.sv", content: "module a;\nendmodule\nThe change adds a reset.\n" }, ctx(["a.sv"]));
		expect(bad.ok).toBe(false);
		expect(bad.text).toMatch(/a\.sv was not changed.*line 3.*The change adds a reset.*write_file/s);
		expect(await get("a.sv")).toBe("module a; endmodule\n");
		const dup = await writeFileTool.run({ path: "a.sv", content: "module a;\nendmodule\nendmodule\n" }, ctx(["a.sv"]));
		expect(dup.ok).toBe(false);
		expect(await get("a.sv")).toBe("module a; endmodule\n");
		const good = await writeFileTool.run({ path: "a.sv", content: "module a;\n  wire r;\nendmodule\n" }, ctx(["a.sv"]));
		expect(good.ok).toBe(true);
		expect(await get("a.sv")).toBe("module a;\n  wire r;\nendmodule\n");
	});
	it("validates the resulting file of a partial edit", async () => {
		await writeFile(path.join(ws, "a.v"), "module a;\n  wire r;\nendmodule\n");
		const bad = await replaceLines.run({ path: "a.v", from: 2, to: 2, content: "  wire r;\nendmodule" }, ctx(["a.v"]));
		expect(bad.ok).toBe(false);
		expect(bad.text).toMatch(/extra-end.*line 4.*replace_lines/s);
		expect(await get("a.v")).toBe("module a;\n  wire r;\nendmodule\n");
		const good = await replaceLines.run({ path: "a.v", from: 2, to: 2, content: "  wire q;" }, ctx(["a.v"]));
		expect(good.ok).toBe(true);
		expect(await get("a.v")).toBe("module a;\n  wire q;\nendmodule\n");
	});
	it("behaves as before for undeclared HDL, non-HDL files and runs without declared outputs", async () => {
		const prose = "just some words\n";
		expect((await writeFileTool.run({ path: "notes.md", content: prose }, ctx(["a.sv", "notes.md"]))).ok).toBe(true);
		expect((await writeFileTool.run({ path: "x.v", content: prose }, ctx())).ok).toBe(true);
		expect((await writeFileTool.run({ path: "defs.vh", content: "`define W 8\nparameter P = 1;\n" }, ctx(["defs.vh"]))).ok).toBe(true);
		expect(await get("x.v")).toBe(prose);
	});
});

const pass: ExecResult = { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
const WRITE = (file: string, body: string) => `@tool write_file\npath: ${file}\n---\n${body}\n@end`;

async function run(replies: string[], outputs: string[], files: Record<string, string> = {}) {
	const dir = path.join(ws, "agent");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "factory-rtl", tools: ["read_file", "write_file", "replace_lines"], smallFileLines: 0, maxTurns: 40 }));
	await writeFile(path.join(dir, "prompt.md"), "Edit the assigned file.\n");
	const work = path.join(ws, "work");
	await mkdir(work, { recursive: true });
	for (const [name, text] of Object.entries(files)) await writeFile(path.join(work, name), text);
	const requests: string[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
		requests.push(body.messages.at(-1)!.content);
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	const result = await runAgent({ agentDir: dir, workspace: work, task: "Fix a.sv", server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(ws, "runs"), factoryOutputs: outputs, exec: (async () => pass) as Exec, fetchFn });
	return { result, requests, read: (name: string) => readFile(path.join(work, name), "utf8") };
}

describe("repeated denials", () => {
	it("stops a loop of writes to an unowned path even when the text changes each time", async () => {
		const replies = Array.from({ length: 12 }, (_, i) => WRITE("rtl/other.sv", `module other_${i}; endmodule`));
		const out = await run(replies, ["a.sv"], { "a.sv": "module a; endmodule\n" });
		expect(out.result.reason).toBe("loop");
		expect(out.requests.length).toBeLessThanOrEqual(5);
		expect(out.requests.join("\n")).toContain("Permitted files for this step: a.sv");
		await expect(out.read("rtl/other.sv")).rejects.toThrow();
	});
	it("stops repeated malformed writes to an owned file and keeps its bytes", async () => {
		const replies = Array.from({ length: 12 }, (_, i) => WRITE("a.sv", `module a;\nendmodule\nNote number ${i}.`));
		const out = await run(replies, ["a.sv"], { "a.sv": "module a; endmodule\n" });
		expect(out.result.reason).toBe("loop");
		expect(out.requests.length).toBeLessThanOrEqual(5);
		expect(await out.read("a.sv")).toBe("module a; endmodule\n");
	});
	it("still accepts a valid corrected call after denials", async () => {
		const out = await run([WRITE("rtl/other.sv", "x"), WRITE("rtl/other.sv", "y"), WRITE("a.sv", "module a; wire q; endmodule"), "Done."], ["a.sv"], { "a.sv": "module a; endmodule\n" });
		expect(out.result.reason).not.toBe("loop");
		expect(await out.read("a.sv")).toBe("module a; wire q; endmodule\n");
	});
});
