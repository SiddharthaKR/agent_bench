import { describe, expect, it } from "vitest";
import { parseProblems } from "./problems.ts";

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
});
