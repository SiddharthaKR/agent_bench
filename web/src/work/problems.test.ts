import { describe, expect, it } from "vitest";
import { parseProblems, problemsFromTools } from "./problems.ts";

it("extracts diagnostics from shell results while ignoring source text returned by read tools", () => {
	const step = { type: "step", status: "error", target: "", thinking: "", call: "" } as const;
	const result = "Exit code: 1\ntop.sv:4:2: error: bad syntax";
	expect(problemsFromTools([
		{ ...step, id: "shell", tool: "run_shell", result },
		{ ...step, id: "file", tool: "read_file", result },
	])).toEqual([{ file: "top.sv", line: 4, column: 2, severity: "error", message: "bad syntax", source: "run_shell" }]);
});

describe("parseProblems", () => {
	it("parses Icarus Verilog errors and warnings", () => {
		const out = [
			"rtl/a.sv:12: syntax error",
			"rtl/a.sv:15: warning: Port width mismatch.",
			"I give up.",
		].join("\n");
		expect(parseProblems(out, "compile")).toEqual([
			{ file: "rtl/a.sv", line: 12, severity: "error", message: "syntax error", source: "compile" },
			{ file: "rtl/a.sv", line: 15, severity: "warning", message: "Port width mismatch.", source: "compile" },
		]);
	});

	it("parses Verilator errors and warnings with columns", () => {
		const out = [
			"%Warning-UNUSED: rtl/a.sv:44:7: Signal is not used: 'x'",
			"%Error: rtl/a.sv:3:1: syntax error, unexpected IDENTIFIER",
			"%Error-WIDTH: rtl/b.sv:10: Operator ASSIGNW expects 8 bits",
		].join("\n");
		expect(parseProblems(out, "lint")).toEqual([
			{ file: "rtl/a.sv", line: 44, column: 7, severity: "warning", message: "UNUSED: Signal is not used: 'x'", source: "lint" },
			{ file: "rtl/a.sv", line: 3, column: 1, severity: "error", message: "syntax error, unexpected IDENTIFIER", source: "lint" },
			{ file: "rtl/b.sv", line: 10, severity: "error", message: "WIDTH: Operator ASSIGNW expects 8 bits", source: "lint" },
		]);
	});

	it("parses Yosys errors when a file and line are present", () => {
		const out = [
			"ERROR: Parser error in line rtl/a.v:12: syntax error",
			"ERROR: Module `top' not found.",
		].join("\n");
		expect(parseProblems(out, "terminal")).toEqual([
			{ file: "rtl/a.v", line: 12, severity: "error", message: "Parser error: syntax error", source: "terminal" },
		]);
	});

	it("parses Vivado errors and critical warnings", () => {
		const out = [
			"ERROR: [Synth 8-439] module 'x' not found [C:/p/a.v:10]",
			"CRITICAL WARNING: [Timing 38-282] The design failed to meet the timing requirements. [C:/p/b.xdc:4]",
			"WARNING: [Synth 8-3331] design top has unconnected port clk [C:/p/a.v:2]",
		].join("\n");
		expect(parseProblems(out, "terminal")).toEqual([
			{ file: "C:/p/a.v", line: 10, severity: "error", message: "[Synth 8-439] module 'x' not found", source: "terminal" },
			{ file: "C:/p/b.xdc", line: 4, severity: "warning", message: "[Timing 38-282] The design failed to meet the timing requirements.", source: "terminal" },
			{ file: "C:/p/a.v", line: 2, severity: "warning", message: "[Synth 8-3331] design top has unconnected port clk", source: "terminal" },
		]);
	});

	it("parses GCC and nvcc errors and warnings", () => {
		const out = [
			"a.cu(12): error: identifier \"foo\" is undefined",
			"a.cu(18): warning: variable \"x\" was declared but never referenced",
			"a.c:12:5: error: expected ';' before '}' token",
			"a.c:20:9: warning: unused variable 'y' [-Wunused-variable]",
		].join("\n");
		expect(parseProblems(out, "terminal")).toEqual([
			{ file: "a.cu", line: 12, severity: "error", message: "identifier \"foo\" is undefined", source: "terminal" },
			{ file: "a.cu", line: 18, severity: "warning", message: "variable \"x\" was declared but never referenced", source: "terminal" },
			{ file: "a.c", line: 12, column: 5, severity: "error", message: "expected ';' before '}' token", source: "terminal" },
			{ file: "a.c", line: 20, column: 9, severity: "warning", message: "unused variable 'y' [-Wunused-variable]", source: "terminal" },
		]);
	});

	it("parses Vivado simulator, elaboration, and synthesis messages without locations", () => {
		const out = [
			"ERROR: [VRFC 10-2989] 'foo' is not declared [C:/p/ip/a.sv:12]",
			"WARNING: [VRFC 10-3091] actual bit length 8 differs from formal bit length 4 for port 'x' [ip/top.sv:40]",
			"ERROR: [XSIM 43-3322] Static elaboration of top level Verilog design unit(s) in library work failed.",
			"ERROR: [Synth 8-439] module 'x' not found [ip/top.sv:10]",
			"CRITICAL WARNING: [Constraints 18-619] A clock with name 'clk' already exists.",
			"WARNING: [Synth 8-7129] Port y in module z is either unconnected or has no load",
		].join("\n");
		expect(parseProblems(out, "sim")).toEqual([
			{ file: "C:/p/ip/a.sv", line: 12, severity: "error", message: "[VRFC 10-2989] 'foo' is not declared", source: "sim" },
			{ file: "ip/top.sv", line: 40, severity: "warning", message: "[VRFC 10-3091] actual bit length 8 differs from formal bit length 4 for port 'x'", source: "sim" },
			{ file: "", line: 0, severity: "error", message: "[XSIM 43-3322] Static elaboration of top level Verilog design unit(s) in library work failed.", source: "sim" },
			{ file: "ip/top.sv", line: 10, severity: "error", message: "[Synth 8-439] module 'x' not found", source: "sim" },
			{ file: "", line: 0, severity: "warning", message: "[Constraints 18-619] A clock with name 'clk' already exists.", source: "sim" },
			{ file: "", line: 0, severity: "warning", message: "[Synth 8-7129] Port y in module z is either unconnected or has no load", source: "sim" },
		]);
	});

	it("parses negative WNS timing summary lines and ignores positive WNS", () => {
		const out = [
			"WNS(ns): -0.210  TNS(ns): -1.450",
			"WNS(ns): 0.350  TNS(ns): 0.000",
		].join("\n");
		expect(parseProblems(out, "timing")).toEqual([
			{ file: "", line: 0, severity: "error", message: "timing: WNS -0.210 ns", source: "timing" },
		]);
	});

	it("parses Vitis HLS errors and warnings", () => {
		const out = [
			"ERROR: [HLS 207-3776] use of undeclared identifier 'x' (src/conv.cpp:12:5)",
			"WARNING: [HLS 214-123] Loop cannot be pipelined (src/conv.cpp:20:3)",
			"WARNING: [HLS 214-200] General HLS warning without location",
		].join("\n");
		expect(parseProblems(out, "hls")).toEqual([
			{ file: "src/conv.cpp", line: 12, column: 5, severity: "error", message: "[HLS 207-3776] use of undeclared identifier 'x'", source: "hls" },
			{ file: "src/conv.cpp", line: 20, column: 3, severity: "warning", message: "[HLS 214-123] Loop cannot be pipelined", source: "hls" },
			{ file: "", line: 0, severity: "warning", message: "[HLS 214-200] General HLS warning without location", source: "hls" },
		]);
	});

	it("turns a Python traceback into one error at the innermost frame", () => {
		const out = [
			"Traceback (most recent call last):",
			'  File "scripts/plot.py", line 40, in <module>',
			"    main()",
			'  File "scripts/plot.py", line 23, in main',
			"    y = row['dout']",
			"KeyError: 'dout'",
		].join("\n");
		expect(parseProblems(out, "plot")).toEqual([
			{ file: "scripts/plot.py", line: 23, severity: "error", message: "KeyError: 'dout'", source: "plot" },
		]);
	});

	it("parses meson errors", () => {
		expect(parseProblems("meson.build:12:0: ERROR: Dependency \"libdpdk\" not found", "doca")).toEqual([
			{ file: "meson.build", line: 12, column: 0, severity: "error", message: 'Dependency "libdpdk" not found', source: "doca" },
		]);
	});
});
