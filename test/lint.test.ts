import { describe, expect, it } from "vitest";
import { lintVerilog } from "../src/tools/lint.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { lintBackendOf, rtlLint } from "../src/tools/rtl_lint.ts";
import { parseVivadoLint, VIVADO_LINT_TCL, vivadoLintVerdict } from "../src/fpga/vivado-lint.ts";
import { readFileSync } from "node:fs";
import type { Exec, ToolContext } from "../src/types.ts";

const undriven = "Hint: output dout is never assigned, so it reads x. Assign dout itself.";

describe("lintVerilog", () => {
	// Daily H5, RFSoC board t03: replace_lines 1-5 put a whole testbench above the rest of the skeleton. The syntax error at
	// line 63 was the old text after endmodule; the model toggled that one line for twelve calls.
	it("says when text follows endmodule, outside any module", () => {
		const tb = ["`timescale 1ns / 1ps", "module tb;", "  reg clk;", "  initial begin", "    $display(\"PASS\");", "    $finish;", "  end", "endmodule", "    end", "\t// TODO: add stimulus", "\tlocalparam SIZE=4;", "endmodule", ""].join("\n");
		expect(lintVerilog(tb)[0]).toBe("Hint: lines 9-12 come after endmodule on line 8, outside any module (an earlier edit may have left part of the old file there). Delete them, or rewrite the whole file with write_file.");
		const rtl = "module a(input x, output y);\n  assign y = x;\nendmodule\n  assign z = 1;\n";
		expect(lintVerilog(rtl)).toContain("Hint: line 4 comes after endmodule on line 3, outside any module (an earlier edit may have left part of the old file there). Delete it, or rewrite the whole file with write_file.");
		// Two modules, labels, directives and comments after endmodule are fine.
		const ok = "module a(input x, output y);\n  assign y = x;\nendmodule : a\n// next\n/* block\n comment */\n`ifdef SIM\nmodule b;\nendmodule\n`endif\n";
		expect(lintVerilog(ok).filter((h) => h.includes("after endmodule"))).toEqual([]);
	});
	it("gives no hints for clean synchronous Verilog", () => {
		const clean = `module counter(input clk, input rst, output reg [7:0] count);
			always @(posedge clk) begin
				if (rst) count <= 8'd0;
				else count <= count + 8'd1;
			end
		endmodule`;
		expect(lintVerilog(clean)).toEqual([]);
	});
	it("explains unsigned saturation limits", () => {
		const source = `module m(input clk, output reg signed [15:0] dout);
		localparam [15:0] MAX_16 = 16'd32767;
		localparam [15:0] MIN_16 = 16'h8000;
		wire signed [31:0] shifted_val;
		always @(posedge clk) begin
			if (shifted_val > MAX_16) dout <= MAX_16;
			else if (shifted_val < MIN_16) dout <= MIN_16;
			else dout <= shifted_val[15:0];
		end endmodule`;
		expect(lintVerilog(source)).toEqual(["MAX_16", "MIN_16"].map((name) => `Hint: ${name} is unsigned, so the comparison with it is unsigned and wrong for negative values. Declare it as localparam signed [..] ${name}.`));
		expect(lintVerilog(source.replace("wire signed", "wire"))).toEqual([]);
		expect(lintVerilog(source.replaceAll("localparam [", "localparam signed ["))).toEqual([]);
	});
	it.each(["x > LIMIT", "LIMIT <= x", "x >= LIMIT", "x < LIMIT"])("checks ternary condition %s", (condition) => {
		expect(lintVerilog(`module m(input signed [15:0] x, output y); parameter LIMIT = 16'h8000; assign y = ${condition} ? 1 : 0; endmodule`)[0]).toContain("LIMIT is unsigned");
	});
	it("ignores assignments and uncertain operands", () => {
		expect(lintVerilog("module m(output reg y); parameter [15:0] LIMIT=2; always @* begin y <= LIMIT; if (unknown > LIMIT) y=0; end endmodule")).toEqual([]);
	});
	it("accepts parenthesized operands and skips compound operands with unknown signedness", () => {
		const source = (condition: string) => `module m(input signed [15:0] x, output y); parameter [15:0] LIMIT=2; assign y = ${condition} ? 1 : 0; endmodule`;
		expect(lintVerilog(source("(x) > (LIMIT)"))).toHaveLength(1);
		expect(lintVerilog(source("x > LIMIT + unknown"))).toEqual([]);
		expect(lintVerilog(source("unknown + x > LIMIT"))).toEqual([]);
	});
	it("names the shadow register in a parameterized ANSI module", () => {
		expect(lintVerilog(`module gain #(parameter W = 16) (
			input wire clk, input wire rst, input wire signed [W-1:0] din,
			output reg signed [W-1:0] dout
		);
		reg signed [W-1:0] dout_reg;
		always @(posedge clk) begin
			if (rst) dout_reg <= {W{1'b0}};
			else dout_reg <= din;
		end
		endmodule`)).toEqual([`${undriven} You assign dout_reg instead; an output reg is already a register, so drop dout_reg and assign dout.`]);
	});
	it.each([
		"module m(output reg dout); endmodule",
		"module m(dout); output reg dout; endmodule",
		"module m(output reg dout); always @* if (dout <= 3) $display(dout); endmodule",
		"module m(output reg dout); // dout = 1;\n/* assign dout = 0; */ endmodule",
		"module m(output reg dout); wire x; assign x = dout <= 3; endmodule",
		"module m(output reg dout); always @* if ((dout == 0) || (dout != 1 && dout >= 2)) $display(dout); endmodule",
		"module m(output reg dout); child c(.result(dout_reg)); endmodule",
		"module m(output reg dout); initial $display(\"dout = 1;\"); endmodule",
	])("reports an undriven output in %s", (source) => {
		expect(lintVerilog(source)).toEqual([undriven]);
	});
	it.each([
		"assign dout = a;",
		"always @(posedge clk) dout <= a;",
		"always @* dout = a;",
		"always @* for (integer i = 0; i < 4; i = i + 1) dout[i] = a;",
		"assign dout[3:0] = a;",
		"always @* dout[0] <= a;",
		"assign {other, dout[1:0]} = a;",
		"assign {{dout[0], other}, dout[1]} = a;",
		"child c(.result(dout));",
		"child c(.result({other, dout[0]}));",
		"always @* if (a != 0 && a >= 1 && a == 2) dout <= a;",
	])("recognizes a driver: %s", (body) => {
		expect(lintVerilog(`module m(input a, output reg [3:0] dout); ${body} endmodule`)).toEqual([]);
	});
	it("recognizes output declaration initializers", () => {
		expect(lintVerilog("module m(input a, b, output wire y = a & b, z = a); endmodule")).toEqual([]);
		expect(lintVerilog("module m(y); output wire y = 1; endmodule")).toEqual([]);
	});
	it("collects multiple names without collecting inputs or ranges", () => {
		expect(lintVerilog("module m(output logic signed [W-1:0] a, b, input c, output d); assign b = c; endmodule")).toEqual([
			"Hint: output a is never assigned, so it reads x. Assign a itself.",
			"Hint: output d is never assigned, so it reads x. Assign d itself.",
		]);
		expect(lintVerilog("module m(a, b); output reg [3:0] a, b; assign a = 1; endmodule")).toEqual([
			"Hint: output b is never assigned, so it reads x. Assign b itself.",
		]);
	});
	it("checks testbench completion and keeps module drivers separate", () => {
		expect(lintVerilog("module tb; reg dout; endmodule module empty(); endmodule")).toHaveLength(2);
		expect(lintVerilog("module a(output reg dout); endmodule module b(output reg dout); always @* dout = 1; endmodule")).toEqual([undriven]);
	});
	it("returns at most three hints", () => {
		expect(lintVerilog("module m(output a, b, c, d); endmodule")).toHaveLength(3);
	});
});

// REL3-H lint: the FPGA Agent's lint tool runs only the trusted lint command, never compile, simulation or synthesis.
describe("rtl_lint tool", () => {
	const run = async (body: (cwd: string) => Promise<void>) => {
		const cwd = await mkdtemp(path.join(os.tmpdir(), "rtl-lint-"));
		try { await body(cwd); } finally { await rm(cwd, { recursive: true, force: true }); }
	};
	const ctx = (workspace: string, exec: Exec): ToolContext => ({ workspace, exec, commands: { compile: ["iverilog", "{files}"], simulate: ["vvp"], lint: ["verilator", "--lint-only", "{files}"], synth: ["yosys", "{files}"] } as ToolContext["commands"] });
	it("launches only the configured linter and keeps raw diagnostics", () => run(async (cwd) => {
		await writeFile(path.join(cwd, "m.v"), "module m(input a, output reg y); always @* if(a) y=a; endmodule");
		const calls: string[][] = [];
		const exec: Exec = async (command, args) => { calls.push([command, ...args]); return { code: 0, stdout: "", stderr: "%Warning-LATCH: m.v:1:33: Latch inferred for signal 'm.y'", timedOut: false, notFound: false }; };
		const out = await rtlLint.run({ files: "m.v" }, ctx(cwd, exec));
		expect(calls).toEqual([["verilator", "--lint-only", "m.v"]]);
		expect(out.ok).toBe(false);
		expect(out.text).toContain("m.v:1: verilator:LATCH: Latch inferred for signal 'm.y'");
		expect(out.text).toContain("Lint only: nothing was compiled, simulated, synthesized, implemented or changed.");
	}));
	it("runs built-in checks alone, refuses paths outside the project and reports a missing linter", () => run(async (cwd) => {
		await writeFile(path.join(cwd, "ok.v"), "module ok(input a, output y); assign y=a; endmodule");
		const calls: string[] = [];
		const exec: Exec = async (command) => { calls.push(command); return { code: null, stdout: "", stderr: "", timedOut: false, notFound: true }; };
		expect((await rtlLint.run({ files: "ok.v", checks: "builtin" }, ctx(cwd, exec))).ok).toBe(true);
		expect(calls).toEqual([]);
		expect((await rtlLint.run({ files: "../x.v" }, ctx(cwd, exec))).text).toMatch(/outside the project folder/);
		const missing = await rtlLint.run({ files: "ok.v" }, ctx(cwd, exec));
		expect(missing.ok).toBe(false);
		expect(missing.text).toContain("Unavailable: verilator");
		expect(calls).toEqual(["verilator"]);
	}));
});

// REL3-H lint: the native Vivado linter, parsed from real Vivado 2025.2 transcripts captured on disposable projects.
describe("native Vivado lint", () => {
	const transcript = (name: string) => readFileSync(path.join(import.meta.dirname, "fixtures", "vivado-lint", `${name}.log`), "utf8");
	it("runs only the linter: read-only project, synth_design -lint, no build, simulation or project writes", () => {
		expect(VIVADO_LINT_TCL).toContain("open_project -read_only $xpr");
		expect(VIVADO_LINT_TCL).toMatch(/^synth_design -top \$top -part \$part -lint$/m);
		for (const forbidden of ["launch_runs", "opt_design", "place_design", "route_design", "write_bitstream", "launch_simulation", "generate_target", "save_project", "-rtl"]) expect(VIVADO_LINT_TCL).not.toContain(forbidden);
	});
	it("reads clean and violating transcripts with rule, severity, hierarchy, signal, file and line", () => {
		const clean = parseVivadoLint(transcript("clean"));
		expect(clean).toMatchObject({ finished: true, total: 0, findings: [], version: "2025.2", fileset: "rtl_main", part: "xcku5p-ffvb676-2-e" });
		expect(vivadoLintVerdict(0, clean)).toEqual({ status: "clean" });
		const faulty = parseVivadoLint(transcript("faulty"));
		expect(faulty.findings).toEqual([{ rule: "ASSIGN-6", severity: "WARNING", message: "Signal 'narrow' was assigned but not read.", rtlName: "narrow", hierarchy: "sync_fifo", file: "{XPRDIR}/../../rtl/sync_fifo.sv", line: 34 }]);
		expect(vivadoLintVerdict(0, faulty)).toEqual({ status: "findings" });
	});
	it("never calls an unfinished, uncounted or failed run clean", () => {
		const clean = transcript("clean");
		expect(vivadoLintVerdict(0, parseVivadoLint(clean.replace(/^.*Linter Run Finished!.*$/m, ""))).status).toBe("inconclusive");
		expect(vivadoLintVerdict(0, parseVivadoLint(clean.replace(/^.*Total of 0 linter.*$/m, ""))).status).toBe("inconclusive");
		expect(vivadoLintVerdict(0, parseVivadoLint(transcript("faulty").replace(/^WARNING: \[Synth 37-93\].*$/m, ""))).status).toBe("inconclusive");
		expect(vivadoLintVerdict(1, parseVivadoLint(clean)).status).toBe("inconclusive");
		expect(vivadoLintVerdict(0, parseVivadoLint("")).status).toBe("inconclusive");
	});
	it("chooses the engine the request names", () => {
		expect(lintBackendOf("Lint sync_fifo with Verilator only.")).toBe("verilator");
		expect(lintBackendOf("Run Vivado lint only.")).toBe("vivado");
		expect(lintBackendOf("組み込みチェックで lint してください。")).toBe("builtin");
		expect(lintBackendOf("Lint sync_fifo only.")).toBeUndefined();
	});
});
