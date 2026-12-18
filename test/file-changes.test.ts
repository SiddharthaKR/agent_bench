import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changedSince, planFileChanges, snapshotFiles } from "../src/tools/file_changes.ts";
import { tbSkeleton } from "../src/tools/tb_skeleton.ts";
import { replaceLines } from "../src/tools/replace_lines.ts";
import { writeFile as writeFileTool } from "../src/tools/write_file.ts";
import { editText } from "../src/tools/edit_text.ts";

let ws: string;
const ctx = () => ({ workspace: ws, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }), commands: { compile: ["iverilog"], simulate: ["vvp"] } });
beforeEach(async () => {
	ws = await fs.mkdtemp(path.join(os.tmpdir(), "file-changes-"));
	await fs.writeFile(path.join(ws, "dut.sv"), "module dut(input clk, output y); endmodule\n");
});
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

describe("planned and actual file changes", () => {
	it("tb_skeleton plans the bench and its helper, never the design input", async () => {
		const plan = await planFileChanges("tb_skeleton", { design: "dut.sv", path: "tb.sv" }, ctx());
		expect(plan?.map((f) => f.path)).toEqual(["tb.sv", "dump_vcd.tcl"]);
		expect(await fs.readdir(ws)).toEqual(["dut.sv"]);
	});

	it("a plan that would fail is null and writes nothing", async () => {
		expect(await planFileChanges("tb_skeleton", { design: "dut.sv", path: "dut.sv" }, ctx())).toBeNull();
		expect(await planFileChanges("tb_checks", { path: "missing.sv", content: "check(1,1,\"x\");" }, ctx())).toBeNull();
	});

	it("changedSince reports only the files the tool really wrote", async () => {
		const before = await snapshotFiles(ctx(), ["tb.sv", "dump_vcd.tcl", "dut.sv"]);
		const out = await tbSkeleton.run({ design: "dut.sv", path: "tb.sv" }, ctx());
		expect(out.ok).toBe(true);
		expect((await changedSince(ctx(), before)).sort()).toEqual(["dump_vcd.tcl", "tb.sv"]);
		const again = await snapshotFiles(ctx(), ["tb.sv"]);
		expect(await changedSince(ctx(), again)).toEqual([]);
	});
});

describe("REL2-QA12 the approved preview is exactly what is written", () => {
	const tools = { replace_lines: replaceLines, write_file: writeFileTool, edit_text: editText } as const;
	const lf = (text: string) => text.replace(/\r\n?/g, "\n");
	const cases: { name: string; file: string; start?: string; tool: keyof typeof tools; args: Record<string, unknown> }[] = [
		{ name: "flush-left line into a tab-indented Verilog body", file: "top.sv", start: "module top;\n\tassign a = b;\nendmodule\n", tool: "replace_lines", args: { from: 2, to: 2, content: "assign a = c;" } },
		{ name: "flush-left Python block keeps relative indentation", file: "a.py", start: "def f():\n    if x:\n        return 1\n    return 0\n", tool: "replace_lines", args: { from: 2, to: 3, content: "if y:\n    return 2\n" } },
		{ name: "Tcl block with a blank line", file: "run.tcl", start: "proc go {} {\n  open_run impl_1\n  report_timing\n}\n", tool: "replace_lines", args: { from: 2, to: 3, content: "open_run impl_1\n\nreport_timing_summary\n" } },
		{ name: "already indented replacement is kept", file: "a.py", start: "def f():\n    return 0\n", tool: "replace_lines", args: { from: 2, to: 2, content: "        return 1\n" } },
		{ name: "deletion", file: "top.sv", start: "module top;\n  wire a;\n  wire b;\nendmodule\n", tool: "replace_lines", args: { from: 2, to: 3, content: "" } },
		{ name: "file without a final newline", file: "notes.txt", start: "one\n  two", tool: "replace_lines", args: { from: 2, to: 2, content: "three" } },
		{ name: "CRLF file", file: "top.sv", start: "module top;\r\n    wire a;\r\nendmodule\r\n", tool: "replace_lines", args: { from: 2, to: 2, content: "wire b;\r\n" } },
		{ name: "HDL autofix in a replaced line", file: "top.sv", start: "module top;\n  localparam P = 0;\nendmodule\n", tool: "replace_lines", args: { from: 2, to: 2, content: "localparam P = 4'd-1;" } },
		{ name: "write_file without a final newline", file: "new.sv", tool: "write_file", args: { content: "module n;\nendmodule" } },
		{ name: "write_file with trailing blank lines and CRLF", file: "new.py", tool: "write_file", args: { content: "x = 1\r\n\r\n\r\n" } },
		{ name: "write_file HDL autofix", file: "new.sv", tool: "write_file", args: { content: "module n;\n  localparam P = 4'd-1;\nendmodule\n" } },
		{ name: "edit_text in a CRLF file", file: "a.tcl", start: "set a 1\r\nset b 2\r\n", tool: "edit_text", args: { old_text: "set b 2", new_text: "set b 3" } },
	];
	for (const c of cases) {
		it(c.name, async () => {
			if (c.start !== undefined) await fs.writeFile(path.join(ws, c.file), c.start);
			const args = { path: c.file, ...c.args };
			const planned = await planFileChanges(c.tool, args, ctx());
			expect(planned).not.toBeNull();
			const out = await tools[c.tool].run(args, ctx());
			expect(out.ok).toBe(true);
			expect(lf(await fs.readFile(path.join(ws, c.file), "utf8"))).toBe(planned![0]!.after);
		});
	}
});
