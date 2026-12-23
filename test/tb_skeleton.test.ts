import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, readFile, writeFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pickTools, realExec } from "../src/tools/index.ts";
import type { ToolContext } from "../src/types.ts";

let workspace: string;
let ctx: ToolContext;
beforeEach(async () => {
	workspace = await mkdtemp(join(tmpdir(), "skeleton-"));
	ctx = { workspace, exec: realExec, commands: { compile: [], simulate: [] } };
});
afterEach(async () => { await rm(workspace, { recursive: true, force: true }); });
const run = (args: Record<string, string> = {}) => pickTools(["tb_skeleton"])[0]!.run({ design: "dut.v", path: "tb.v", ...args }, ctx);

it("creates a parameterized signed clocked skeleton with section line numbers and refuses overwrites", async () => {
	await writeFile(join(workspace, "dut.v"), "module dut #(parameter W=16, parameter N=W-1)(input clk_i, rst_n_i, input signed [N:0] din, output signed [W-1:0] dout); assign dout=din; endmodule");
	const result = await run();
	expect(result.ok).toBe(true);
	const text = await readFile(join(workspace, "tb.v"), "utf8");
	expect(text).toContain("localparam W=16;");
	expect(text).toContain("localparam N=W-1;");
	expect(text).toContain("reg signed [N:0] din;");
	expect(text).toContain("wire signed [W-1:0] dout;");
	expect(text).toContain("rst_n_i = 0;");
	expect(text).toContain("rst_n_i = 1;");
	expect(text).toContain("@(negedge clk_i);");
	const lines = text.split("\n");
	const start = lines.findIndex(line => line.includes("CHECKS BEGIN")) + 2;
	const end = lines.findIndex(line => line.includes("CHECKS END"));
	expect(result.text).toContain(`lines ${start}-${end}`);
	expect(result.text).toContain("tb_checks");
	expect((await run()).text).toContain("already exists, so nothing was created");
	expect(await readFile(join(workspace, "tb.v"), "utf8")).toBe(text);
});

it("selects a named module and uses a delay for combinational designs", async () => {
	await writeFile(join(workspace, "dut.v"), "module other(input clk); endmodule\nmodule dut(input [7:0] a, output [7:0] y); assign y=a; endmodule");
	expect((await run()).ok).toBe(false);
	expect((await run({ module: "dut" })).ok).toBe(true);
	const text = await readFile(join(workspace, "tb.v"), "utf8");
	expect(text).toContain("dut dut (");
	expect(text).toContain("#10;");
	expect(text).not.toContain("negedge");
	expect(text).toContain("a = 100; tick; tick; check(\"positive\", y, 100);");
});

const icarus = "C:/iverilog/bin/iverilog.exe";
const available = await access(icarus).then(() => true, () => false);
it.skipIf(!available)("runs signed and hex helpers with parameterized ports and a reset", async () => {
	await writeFile(join(workspace, "dut.v"), "module dut #(parameter W=16)(input clock, reset_n, input signed [W-1:0] din, output signed [W-1:0] dout); assign dout=din; endmodule");
	expect((await run()).ok).toBe(true);
	const text = await readFile(join(workspace, "tb.v"), "utf8");
	await writeFile(join(workspace, "tb.v"), text.replace(/\t\t\/\/ example:[^\n]*/, '\t\tdin = -100; tick; check("negative", dout, -100);\n\t\tcheck_hex("wide", 64\'hfedcba9876543210, 64\'hfedcba9876543210);\n\t\tcheck("reset released", reset_n, 1);'));
	const compiled = await realExec(icarus, ["-g2001", "-s", "tb", "-o", "sim.out", "dut.v", "tb.v"], { cwd: workspace, timeoutMs: 10000 });
	expect(compiled.stderr).toBe("");
	expect(compiled.code).toBe(0);
	const sim = await realExec("C:/iverilog/bin/vvp.exe", ["sim.out"], { cwd: workspace, timeoutMs: 10000 });
	expect(sim.stdout).toContain("PASS negative");
	expect(sim.stdout).toContain("PASS wide");
	expect(sim.stdout).toContain("ALL TESTS PASSED");
});

it("uses module body parameter defaults in port ranges", async () => {
	await writeFile(join(workspace, "dut.v"), "module dut(input [W-1:0] a, output [W-1:0] y); parameter W=8; assign y=a; endmodule");
	expect((await run()).ok).toBe(true);
	expect(await readFile(join(workspace, "tb.v"), "utf8")).toContain("localparam W=8;");
});

it("copies only the parameters needed by port ranges and their dependencies", async () => {
	await writeFile(join(workspace, "dut.v"), "module dut #(parameter BASE=8, W=BASE*2)(input [W-1:0] a, output [W-1:0] y); localparam UNUSED=helper(1); function integer helper; input integer v; begin helper=v; end endfunction assign y=a; endmodule");
	expect((await run()).ok).toBe(true);
	const text = await readFile(join(workspace, "tb.v"), "utf8");
	expect(text).toContain("localparam BASE=8;");
	expect(text).toContain("localparam W=BASE*2;");
	expect(text).not.toContain("UNUSED");
});

it("respects protected targets and rejects paths outside the workspace", async () => {
	await writeFile(join(workspace, "dut.v"), "module dut(input a, output y); assign y=a; endmodule");
	const protectedCtx = { ...ctx, protect: ["tb.v"] };
	expect((await pickTools(["tb_skeleton"])[0]!.run({ design: "dut.v", path: "tb.v" }, protectedCtx)).ok).toBe(false);
	expect((await run({ path: "../outside.v" })).ok).toBe(false);
	expect((await run({ design: "../outside.v" })).ok).toBe(false);
});

it.skipIf(!available).each([
	["counter", "module counter(input clk, input rst, input en, output reg [7:0] count); always @(posedge clk) if (rst) count <= 0; else if (en) count <= count + 1; endmodule"],
	["gain", "module gain #(parameter W = 12)(input clk, input rst, input signed [W-1:0] din, input signed [7:0] k, output reg signed [W-1:0] dout); always @(posedge clk) if (rst) dout <= 0; else dout <= din * k; endmodule"],
	["comb", "module comb(input [3:0] a, input [3:0] b, output [4:0] sum); assign sum = a + b; endmodule"],
])("compiles and runs the generated skeleton for %s", async (_name, source) => {
	await writeFile(join(workspace, "dut.v"), source);
	expect((await run()).ok).toBe(true);
	const compiled = await realExec(icarus, ["-g2001", "-s", "tb", "-o", "sim.out", "dut.v", "tb.v"], { cwd: workspace, timeoutMs: 10000 });
	expect(compiled.stderr).toBe("");
	expect(compiled.code).toBe(0);
	const sim = await realExec("C:/iverilog/bin/vvp.exe", ["sim.out"], { cwd: workspace, timeoutMs: 10000 });
	expect(sim.code).toBe(0);
	expect(sim.stdout).toContain("FAIL no checks ran");
	expect(sim.stdout).not.toContain("ALL TESTS PASSED");
});

// RFSoC board t03 (every graded round): the first tb_checks body was the template's own hint comments, then the model looped
// or rewrote the whole bench. The skeleton names the ports to drive and check and shows a section of real statements.
const DFF = "`timescale 1ns / 1ps\nmodule dff_en_reset_vector #(parameter SIZE = 4, DELAY = 3)(\n    input wire [SIZE-1:0] d,\n    input wire clk,\n    input wire en,\n    input wire reset,\n    output reg [SIZE-1:0] q\n    );\n    always @(posedge clk)\n    begin\n        if(reset)\n            q<= #DELAY 0;\n        else if(en)\n            q<= #DELAY d;\n    end\nendmodule\n";
it("names the ports to drive and check and shows statements for the section, also on a comment-only tb_checks", async () => {
	await writeFile(join(workspace, "dut.v"), DFF);
	const result = await run();
	expect(result.ok).toBe(true);
	const guide = "Inputs to drive: d, en, and reset, which the bench releases after 3 clocks. Outputs to check: q. Write 4 to 10 such steps, each a different case (for example reset, holding, loading), not a count through values. A step looks like this; use your own values, and give each check the value the design should have then:\n\td = 5; en = 1; tick;\n\tcheck_hex(\"q\", q, 5);";
	expect(result.text).toContain(guide);
	const checks = pickTools(["tb_checks"])[0]!;
	const comments = await checks.run({ path: "tb.v", content: "// Add stimulus and checks here\n// Example: tick; check(\"q\", q, 0);" }, ctx);
	expect(comments.ok).toBe(false);
	expect(comments.text).toContain("only comments");
	expect(comments.text).toContain(guide);
	// The guide's statements compile into the section as given.
	const section = await checks.run({ path: "tb.v", content: "d = 5; en = 1; tick;\ncheck_hex(\"q\", q, 5);" }, ctx);
	expect(section.ok).toBe(true);
	expect(section.text).toContain("with 1 checks");
});

// RFSoC board t05 c7880aa4-s1: the request reported LATCH_VALUE 8 and 16, the cases reminder asked for a bench that sets them,
// and tb_skeleton could neither set a parameter nor suggest a new file, so the model tried the protected bench and stopped.
it("sets parameter values on the design instance, and refuses names the module does not declare", async () => {
	await writeFile(join(workspace, "dut.v"), "module dut(clk, resetn, counter, latched);\nparameter LATCH_VALUE = 2**17-1;\nparameter COUNTER_WIDTH = $clog2(LATCH_VALUE);\ninput clk; input resetn;\noutput reg [COUNTER_WIDTH-1:0] counter; output reg latched;\nendmodule\n");
	const made = await run({ path: "tb_dut_cases.sv", parameters: "LATCH_VALUE=8" });
	expect(made.ok).toBe(true);
	const text = await readFile(join(workspace, "tb_dut_cases.sv"), "utf8");
	expect(text).toContain("dut #(.LATCH_VALUE(8)) dut (");
	expect(text).toMatch(/localparam LATCH_VALUE\s*=\s*8;/);
	expect(made.text).toContain("with LATCH_VALUE = 8");
	const wrong = await run({ path: "tb_other.sv", parameters: "LIMIT=8" });
	expect(wrong).toEqual({ ok: false, text: "dut declares no parameter LIMIT; its parameters are LATCH_VALUE, COUNTER_WIDTH. Nothing was created." });
	expect((await run({ path: "tb_bad.sv", parameters: "LATCH_VALUE=8); $finish; //" })).ok).toBe(false);
	await expect(access(join(workspace, "tb_bad.sv"))).rejects.toThrow();
	// An existing bench is not changed; the reply names a new path for another bench.
	const again = await run({ path: "tb_dut_cases.sv", parameters: "LATCH_VALUE=16" });
	expect(again.text).toBe("tb_dut_cases.sv already exists, so nothing was created. For another bench (for example other parameter values), give a new path such as tb_dut_cases_2.sv; to change this one, use tb_checks or edit_text.");
});

// Codex 23:28 (CR-17): a value with a comment marker or an unbound name must not reach the instance line.
it("refuses comment markers, unbound names and duplicate parameters before creating anything", async () => {
	await writeFile(join(workspace, "dut.v"), "module dut #(parameter WIDTH = 4, parameter DEPTH = 2)(input clk, input [WIDTH-1:0] d, output [WIDTH-1:0] q); assign q = d; endmodule");
	for (const parameters of ["WIDTH=8//comment", "WIDTH=8/*x*/", "WIDTH=FOO", "WIDTH=8, WIDTH=16", "WIDTH=8)", "WIDTH="]) {
		const r = await run({ path: "tb_bad.sv", parameters });
		expect(r.ok, parameters).toBe(false);
		expect(r.text, parameters).toContain("Nothing was created.");
		await expect(access(join(workspace, "tb_bad.sv")), parameters).rejects.toThrow();
	}
	// Numbers, sized literals and the module's own parameter names are constants.
	for (const parameters of ["WIDTH=8, DEPTH=16", "WIDTH=4'd8", "WIDTH=2*4, DEPTH=WIDTH+1"]) expect((await run({ path: `tb_${parameters.length}.sv`, parameters })).ok, parameters).toBe(true);
});

it.skipIf(!available)("compiles a bench with two parameter values on the instance", async () => {
	await writeFile(join(workspace, "dut.v"), "module dut #(parameter WIDTH = 4, parameter DEPTH = 2)(input clk, input [WIDTH-1:0] d, output reg [WIDTH-1:0] q); always @(posedge clk) q <= d + DEPTH; endmodule");
	expect((await run({ path: "tb_two.sv", parameters: "WIDTH=8, DEPTH=16" })).ok).toBe(true);
	const text = await readFile(join(workspace, "tb_two.sv"), "utf8");
	expect(text).toContain("dut #(.WIDTH(8), .DEPTH(16)) dut (");
	await writeFile(join(workspace, "tb_two.sv"), text.replace(/\t\t\/\/ example:[^\n]*/, '\t\td = 8\'d100; tick;\n\t\tcheck("sum", q, 116);'));
	const compiled = await realExec(icarus, ["-g2012", "-o", "sim.out", "dut.v", "tb_two.sv"], { cwd: workspace, timeoutMs: 10000 });
	expect(compiled.code, compiled.stderr).toBe(0);
	const sim = await realExec("C:/iverilog/bin/vvp.exe", ["sim.out"], { cwd: workspace, timeoutMs: 10000 });
	expect(sim.stdout).toContain("PASS sum");
});
