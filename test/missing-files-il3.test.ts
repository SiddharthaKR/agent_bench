// IL3a: a compile whose only errors are modules left out of the file list is not a design error. The result names every
// project file to add, following what those files need in turn. Synthetic project only.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyFailure } from "../src/debug-failure.ts";
import { compile } from "../src/tools/compile.ts";
import { realExec } from "../src/tools/exec.ts";
import { runSim } from "../src/tools/run_sim.ts";
import type { ExecResult, ToolContext } from "../src/types.ts";

const IVERILOG = "C:/iverilog/bin";
const haveIcarus = existsSync(`${IVERILOG}/iverilog.exe`) || process.platform !== "win32";
const bin = (name: string) => existsSync(`${IVERILOG}/${name}.exe`) ? `${IVERILOG}/${name}.exe` : name;

const FILES: Record<string, string> = {
	"rtl/top_m.v": "module top_m(input clk, output [7:0] q);\n  wire [7:0] r;\n  bus_if u_bus(.clk(clk), .r(r));\n  core_m #(.N(2)) u_core(.clk(clk), .r(r), .q(q));\nendmodule\n",
	"rtl/bus_if.v": "module bus_if(input clk, output reg [7:0] r);\n  always @(posedge clk) r <= r + 8'd1;\nendmodule\n",
	"rtl/core_m.v": "module core_m #(parameter N = 1) (input clk, input [7:0] r, output [7:0] q);\n  lane_m u_lane(.clk(clk), .d(r), .q(q));\nendmodule\n",
	"rtl/lane_m.v": "module lane_m(input clk, input [7:0] d, output [7:0] q);\n  mem_m u_mem(.clk(clk), .d(d), .q(q));\nendmodule\n",
	"rtl/mem_m.v": "module mem_m(input clk, input [7:0] d, output reg [7:0] q);\n  always @(posedge clk) q <= d;\nendmodule\n",
	"tb/tb_top.sv": "module tb_top;\n  reg clk = 0;\n  wire [7:0] q;\n  always #5 clk = ~clk;\n  top_m dut(.clk(clk), .q(q));\n  initial begin #40 $display(\"PASS q\"); $finish; end\nendmodule\n",
};
const ADD = "rtl/bus_if.v, rtl/core_m.v, rtl/lane_m.v, rtl/mem_m.v";

let ws: string;
beforeEach(async () => {
	ws = await mkdtemp(join(tmpdir(), "il3-missing-"));
	await mkdir(join(ws, "rtl"));
	await mkdir(join(ws, "tb"));
	for (const [rel, text] of Object.entries(FILES)) await writeFile(join(ws, rel), text);
});
afterEach(() => rm(ws, { recursive: true, force: true }));

const icarus = (ja = false) => ({ workspace: ws, exec: realExec, ja, commands: { compile: [bin("iverilog"), "-g2012", "-o", "{out}", "{files}"], simulate: [bin("vvp"), "{out}"] } }) as unknown as ToolContext;
const fake = (stderr: string) => ({ workspace: ws, commands: { compile: ["compiler"], simulate: [] }, exec: async (): Promise<ExecResult> => ({ code: 1, stdout: "", stderr, notFound: false, timedOut: false }) }) as unknown as ToolContext;

describe.skipIf(!haveIcarus)("IL3a missing files with real Icarus", () => {
	it("names every file to add, once, and does not call it a design error; adding exactly those compiles", async () => {
		for (const tool of [compile, runSim]) {
			const out = await tool.run({ files: "rtl/top_m.v tb/tb_top.sv" }, icarus());
			expect(out.ok).toBe(false);
			expect(out.text).not.toContain("Fix only the design");
			expect(out.text.split("\n")[0]).toBe(`Not a design error: modules used here are defined in files that were not given. Add these files: ${ADD}. Then rerun; do not edit the design for this.`);
		}
		const fixed = await runSim.run({ files: `rtl/top_m.v ${ADD.replace(/,/g, "")} tb/tb_top.sv` }, icarus());
		expect(fixed.ok).toBe(true);
	});
	it("says it in Japanese", async () => {
		const out = await compile.run({ files: "rtl/top_m.v tb/tb_top.sv" }, icarus(true));
		expect(out.text.split("\n")[0]).toBe(`設計の誤りではありません: 使われているモジュールが、渡されていないファイルにあります。次のファイルを追加してください: ${ADD}。そのうえで再実行してください。このために設計を編集しないでください。`);
	});
	it("lists every file that defines a module twice instead of choosing, and says a module defined nowhere may be vendor IP", async () => {
		await mkdir(join(ws, "alt"));
		await writeFile(join(ws, "alt/mem_m.v"), FILES["rtl/mem_m.v"]!);
		await writeFile(join(ws, "rtl/top_m.v"), FILES["rtl/top_m.v"]!.replace("endmodule", "  vendor_fifo u_v(.clk(clk));\nendmodule"));
		const out = await compile.run({ files: "rtl/top_m.v tb/tb_top.sv" }, icarus());
		const first = out.text.split("\n").slice(0, 3).join("\n");
		expect(first).toContain("Add these files: rtl/bus_if.v, rtl/core_m.v, rtl/lane_m.v.");
		expect(first).toContain("mem_m is defined in more than one file (alt/mem_m.v, rtl/mem_m.v): add the one this design uses.");
		expect(first).toContain("vendor_fifo is not defined in any HDL file of the project; it may be vendor IP, which needs its simulation model.");
	});
});

describe("IL3a other errors keep today's advice", () => {
	it("a real design error next to a missing module is still attributed, and the missing file is still named", async () => {
		const stderr = ["rtl/top_m.v:3: error: Unknown module type: bus_if", "rtl/top_m.v:4: error: Unable to bind wire/reg/memory `zz' in `tb_top.dut'", "2 error(s) during elaboration."].join("\n");
		const out = await compile.run({ files: "rtl/top_m.v rtl/core_m.v rtl/lane_m.v rtl/mem_m.v tb/tb_top.sv" }, fake(stderr));
		expect(out.text).toContain("Add these files: rtl/bus_if.v.");
		expect(out.text).not.toContain("Not a design error");
		expect(out.text).toContain("The testbench compiled; the errors are in the design rtl/top_m.v. Fix only the design.");
	});
	it("classifyFailure calls only-missing-modules a missing-files failure, not a design defect", () => {
		const only = classifyFailure({ status: "compile-error", output: "rtl/top_m.v:3: error: Unknown module type: bus_if\n1 error(s) during elaboration.\n*** These modules were missing:\n        bus_if referenced 1 times.\n***", benchFiles: ["tb/tb_top.sv"], benchText: {} });
		expect(only.kind).toBe("missing-files");
		expect(only.advice).toBe("Add the files the compile result names and rerun; the design needs no edit for this.");
		expect(classifyFailure({ status: "compile-error", output: "rtl/top_m.v:3: error: Unknown module type: bus_if\nrtl/top_m.v:9: syntax error", benchFiles: ["tb/tb_top.sv"], benchText: {} }).kind).toBe("rtl-defect");
		expect(classifyFailure({ status: "compile-error", output: "rtl/top_m.v:3: error: Unknown module type: bus_if", benchFiles: [], benchText: {}, ja: true }).advice).toBe("コンパイル結果が挙げたファイルを追加して再実行してください。このために設計を編集する必要はありません。");
	});
});
