// RV4: accept clear edits (copied line numbers, a short separator, an unclosed call before a nested one) and never offer a
// "ready" call that another guard refuses. Synthetic files only.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editText } from "../src/tools/edit_text.ts";
import { writeFile as writeFileTool } from "../src/tools/write_file.ts";
import { planFileChanges } from "../src/tools/file_changes.ts";
import { sectionCompileRegression } from "../src/tools/tb_compile_guard.ts";
import { offeredCalls } from "../scripts/replay-edit-guards.ts";
import { parseReply } from "../src/protocol.ts";
import type { Exec, ToolContext } from "../src/types.ts";

let root: string;
let ctx: ToolContext;
const put = (rel: string, text: string) => writeFile(path.join(root, rel), text);
const get = (rel: string) => readFile(path.join(root, rel), "utf8");
const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
/** A stand-in compiler: a Verilog file that uses `clear` without declaring it does not compile. */
const fakeCompiler: Exec = async (_program, args) => {
	const files = args.filter((a) => /\.s?v$/.test(a));
	for (const file of files) {
		const text = await readFile(file, "utf8");
		const line = text.split("\n").findIndex((l) => /\bclear\b/.test(l) && !/\binput\b/.test(l));
		if (line >= 0 && !/\binput\s+wire\s+clear\b/.test(text)) return { code: 1, stdout: "", stderr: `${file}:${line + 1}: error: Unable to bind wire/reg/memory \`clear' in \`m'`, timedOut: false, notFound: false };
	}
	return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
};
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "rv4-"));
	ctx = { workspace: root, commands: { compile: [], simulate: [] }, exec: okExec } as ToolContext;
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const PORTS = "module m #(parameter W = 4)(\n    input wire clk,\n    input wire en,\n    output reg [W-1:0] q\n    );\n    always @(posedge clk)\n        if (en) q <= q + 1;\nendmodule\n";

/** Runs the call, and checks that the approval preview showed exactly what was written. */
async function applied(rel: string, args: Record<string, unknown>) {
	const preview = await planFileChanges("edit_text", { path: rel, ...args }, ctx);
	const result = await editText.run({ path: rel, ...args }, ctx);
	if (result.ok) expect((await get(rel)).replace(/\r\n/g, "\n")).toBe(preview![0]!.after);
	else expect(preview).toBeNull();
	return result;
}

describe("RV4a copied line numbers", () => {
	it("strips a strict copy in Tcl, Python and VHDL, keeping the indentation after the gutter, and a CRLF copy too", async () => {
		const cases: [string, string, string][] = [
			["t.tcl", " 1| set f [open r.rpt]\r\n 2|   gets $f line\r\n", "set f [open r.rpt]\n  gets $f line\n"],
			["p.py", " 9| def f(x):\n10|     return x\n", "def f(x):\n    return x\n"],
			["e.vhd", " 1| entity e is\n 2| end e;\n", "entity e is\nend e;\n"],
		];
		for (const [rel, content, want] of cases) {
			const r = await writeFileTool.run({ path: rel, content }, ctx);
			expect(r.ok).toBe(true);
			expect((await get(rel)).replace(/\r\n/g, "\n")).toBe(want);
		}
	});
	it("leaves text alone that only partly looks numbered, such as a comment that starts 1|", async () => {
		const content = "// 1| is the first lane\nmodule m;\nendmodule\n";
		expect((await writeFileTool.run({ path: "m.v", content }, ctx)).ok).toBe(true);
		expect(await get("m.v")).toBe(content);
	});
});

describe("RV4b short separator", () => {
	it("applies in Verilog, SystemVerilog, VHDL and Tcl, matching ignoring indentation where that carries no meaning", async () => {
		await put("a.v", "module a;\n    assign y = 1;\nendmodule\n");
		await put("b.sv", "logic [3:0] c;\n");
		await put("c.vhd", "  q <= '0';\n");
		await put("d.tcl", "set top m\n");
		expect((await applied("a.v", { content: "assign y = 1;\n===\nassign y = 0;" })).ok).toBe(true);
		// The tolerant match keeps the file's own indentation.
		expect(await get("a.v")).toBe("module a;\n    assign y = 0;\nendmodule\n");
		expect((await applied("b.sv", { content: "logic [3:0] c;\n====\nlogic [4:0] c;" })).ok).toBe(true);
		expect((await applied("c.vhd", { content: "  q <= '0';\n===\n  q <= '1';" })).ok).toBe(true);
		expect((await applied("d.tcl", { content: "set top m\n===\nset top n" })).ok).toBe(true);
		expect(await get("d.tcl")).toBe("set top n\n");
	});
	it("in Python applies only an exact match: a whitespace-tolerant one could change the indentation", async () => {
		await put("p.py", "def f():\n    return 1\n");
		const loose = await applied("p.py", { content: "def f():\nreturn 1\n===\ndef f():\nreturn 2" });
		expect(loose.ok).toBe(false);
		expect(loose.text).toContain("3 equals signs");
		expect((await applied("p.py", { content: "    return 1\n===\n    return 2" })).ok).toBe(true);
		expect(await get("p.py")).toBe("def f():\n    return 2\n");
	});
	it("keeps a CRLF file's line endings", async () => {
		await put("w.v", "module w;\r\nwire a;\r\nendmodule\r\n");
		expect((await applied("w.v", { content: "wire a;\n===\nwire b;" })).ok).toBe(true);
		expect(await get("w.v")).toBe("module w;\r\nwire b;\r\nendmodule\r\n");
	});
	it("never reads a line of === that is the file's own text, or one in Markdown", async () => {
		await put("s.tcl", "puts \"a\"\n===\nputs \"b\"\n");
		const own = await applied("s.tcl", { content: "puts \"a\"\n===\nputs \"b\"" });
		expect(own.ok).toBe(false);
		await put("r.md", "Title\n===\nbody\n");
		expect((await applied("r.md", { content: "body\n===\ntext" })).ok).toBe(false);
		expect(await get("r.md")).toBe("Title\n===\nbody\n");
	});
});

describe("RV4c unclosed call before a nested one", () => {
	it("applies the one complete change with the file's own indentation and never writes or runs the nested call", async () => {
		await put("m.v", PORTS);
		const content = "input wire clk,\ninput wire en,\noutput reg [W-1:0] q\n===\ninput wire clk,\ninput wire en,\ninput wire clear,\noutput reg [W-1:0] q\n---\n@tool replace_lines\npath: m.v\nfrom: 6\nto: 7\n---\n    always @(posedge clk) q <= 0;";
		const r = await applied("m.v", { content, replace_all: "true" });
		expect(r.ok).toBe(true);
		expect(r.text).toContain("another call (@tool replace_lines) before @end. That call was not run");
		const after = await get("m.v");
		expect(after).toContain("    input wire en,\n    input wire clear,\n    output reg [W-1:0] q\n");
		expect(after).not.toContain("@tool");
		expect(after).not.toContain("q <= 0;");
		expect(after).toContain("if (en) q <= q + 1;");
	});
	it("still refuses when the part before the nested call is no valid change", async () => {
		await put("rx.py", "class P:\n    def go(self):\n        pass\n");
		for (const content of ["    def send(self):\n        pass\n@tool run_shell\ncommand: pytest", "    def nothere(self):\n=======\n    def gone(self):\n@tool run_shell\ncommand: pytest"]) {
			const r = await applied("rx.py", { content });
			expect(r.ok).toBe(false);
			expect(r.text).toContain("was not run");
		}
		expect(await get("rx.py")).toBe("class P:\n    def go(self):\n        pass\n");
	});
});

describe("RV4d ready calls agree with the other guards", () => {
	const compiling = () => ({ ...ctx, exec: fakeCompiler, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: [] } }) as ToolContext;
	it("does not offer a change that uses a name the file does not declare; names it and shows the port list", async () => {
		await put("m.v", PORTS);
		const body = "        if (en) q <= q + 1;\n=======\n        if (en || clear) q <= q + 1;\n---\n    input wire en,\n=======\n    input wire en,\n    input wire clear,";
		ctx = compiling();
		const r = await editText.run({ path: "m.v", content: body }, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).not.toContain("ready to send");
		expect(offeredCalls(r.text)).toEqual([]);
		expect(r.text).toContain("uses `clear`, which m.v does not declare");
		expect(r.text).toContain("Add the declaration of `clear` first");
		expect(r.text).toMatch(/The port list now \(lines 1-5\):\n1\| module m/);
		expect(await get("m.v")).toBe(PORTS);
	});
	it("every call offered as ready applies when sent back unchanged, and passes the compile guard (general)", async () => {
		ctx = compiling();
		const bodies: [string, string, string][] = [
			["m.v", PORTS, "    input wire en,\n=======\n    input wire en,\n    input wire clear,\n---\n        if (en) q <= q + 1;\n=======\n        if (en || clear) q <= q + 1;"],
			["m.v", PORTS, "input wire clk,\n=======\ninput wire clk,\ninput wire rst,\n---\nif (en) q <= q + 1;\n=======\nif (en) q <= q + 2;"],
			["m.v", PORTS, "        if (en) q <= q + 1;\n=======\n        if (en) q <= q - 1;\n@tool run_sim\nfiles: m.v tb.v"],
			["p.py", "class P:\n    def go(self):\n        pass\n", "    def go(self):\n=======\n    def go(self, n):\n---\n        pass\n=======\n        return n"],
			["c.tcl", "set a 1\nset b 2\n", "set a 1\n=======\nset a 3\n---\nset b 2\n=======\nset b 4"],
		];
		let offered = 0;
		for (const [rel, source, content] of bodies) {
			await put(rel, source);
			const r = await editText.run({ path: rel, content }, ctx);
			for (const call of r.ok ? [] : offeredCalls(r.text)) {
				offered++;
				const parsed = parseReply(call);
				expect(parsed.kind).toBe("call");
				const args = parsed.kind === "call" ? { ...parsed.call.args, content: parsed.call.body } : {};
				const sent = await editText.run(args, ctx);
				expect(sent.ok).toBe(true);
				const after = await get(rel);
				expect(await sectionCompileRegression(ctx, { path: rel, before: source, after, isNew: false }, undefined, false, true)).toBeUndefined();
			}
			await put(rel, source);
		}
		expect(offered).toBeGreaterThan(0);
	});
});
