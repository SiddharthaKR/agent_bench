import { describe, expect, it } from "vitest";
import { classifyCommandFailure, isJsSourceEcho, primaryDiagnostic } from "../src/command-failure.ts";
import { firstCommandDiagnostic } from "../src/workflow-evidence.ts";

const failure = /\b(?:fail|error|mismatch)/i;
const nodeThrow = [
	"file:///C:/work/checks/portable-hdl.mjs:11",
	'throw new Error("Fixture HDL must be standalone and use the fixture\'s public interface");',
	"^",
	"",
	"Error: Fixture HDL must be standalone and use the fixture's public interface",
	"    at checkPortableHdl (file:///C:/work/checks/portable-hdl.mjs:11:9)",
	"Node.js v22.1.0",
].map((line) => line.trim()).filter(Boolean);

describe("primaryDiagnostic", () => {
	it("prefers the Error line over the JavaScript throw statement it came from", () => {
		expect(nodeThrow.find((line) => failure.test(line))).toContain("throw new Error");
		expect(primaryDiagnostic(nodeThrow, (line) => failure.test(line))).toBe("Error: Fixture HDL must be standalone and use the fixture's public interface");
		expect(isJsSourceEcho(nodeThrow[1]!)).toBe(true);
		expect(firstCommandDiagnostic(nodeThrow)).toMatch(/^Error: Fixture HDL/);
	});
	it("prefers a simulator diagnostic over a later JavaScript error", () => {
		const lines = ["Error: spawnSync iverilog ETIMEDOUT", "rtl/a.sv:4: syntax error"];
		expect(primaryDiagnostic(lines, (line) => failure.test(line))).toBe("rtl/a.sv:4: syntax error");
		expect(firstCommandDiagnostic(lines)).toBe("rtl/a.sv:4: syntax error");
	});
	it("keeps the first simulator mismatch and ignores zero-count summaries", () => {
		const lines = ["VCD info: dumpfile opened", "ERROR: checks/tb.sv:27: time 85 ns: count expected 1, got 0", "FATAL: checks/tb.sv:29: stopping after 8 mismatches"];
		expect(primaryDiagnostic(lines, (line) => failure.test(line))).toBe(lines[1]);
	});
});

describe("classifyCommandFailure", () => {
	const kind = (lines: string[], extra: Partial<Parameters<typeof classifyCommandFailure>[0]> = {}) => classifyCommandFailure({ lines, ...extra }).kind;
	it("separates the seven classes", () => {
		expect(kind(["Unknown tool: run_sim"])).toBe("tool-protocol");
		expect(kind(["Missing project.json command: simulate_core"])).toBe("tool-protocol");
		expect(kind(nodeThrow)).toBe("checker");
		expect(kind(["Error: Unsupported simulator task in fixture HDL: $finish"])).toBe("checker");
		expect(kind(["rtl/a.sv:4: syntax error", "rtl/a.sv:4: error: Malformed statement"])).toBe("compiler");
		expect(kind(["board/top.sv:9: error: Unknown module type: press_counter"])).toBe("elaboration");
		expect(kind(["rtl/a.sv:7: error: Unable to bind wire/reg/memory `x' in `top'"])).toBe("elaboration");
		expect(kind(["ERROR: checks/tb.sv:27: time 85 ns: count expected 1, got 0"])).toBe("behavior");
		expect(kind(["FAIL: assertion failed"])).toBe("behavior");
		expect(kind(["Timed out after 35 s."], { timedOut: true })).toBe("timeout");
		expect(kind(["The program \"iverilog\" is not installed on this machine."], { notFound: true })).toBe("infrastructure");
		expect(kind(["Error: spawnSync iverilog ENOENT"])).toBe("infrastructure");
		expect(kind(["The command was cancelled or terminated before it completed."])).toBe("infrastructure");
	});
	it("reports an unclassifiable failure as unknown rather than guessing", () => {
		expect(kind(["something odd happened"])).toBe("unknown");
	});
	it("returns the diagnostic that decided the class", () => {
		expect(classifyCommandFailure({ lines: nodeThrow }).diagnostic).toMatch(/^Error: Fixture HDL/);
	});
});

describe("classification of V1 failures", () => {
	const kind = (lines: string[]) => classifyCommandFailure({ lines }).kind;
	it("calls the portable-HDL guard message a checker rejection", () => {
		expect(kind(["Error: Unsupported simulator construct in rtl/stream_capture.sv"])).toBe("checker");
		expect(kind(["Error: Unsupported simulator task in fixture HDL: $finish"])).toBe("checker");
	});
	it("calls a testbench $fatal text without expected and got a behavior failure", () => {
		expect(kind(["FATAL: checks/capture_tb.sv:24: Output changed after a stalled transfer", "(1 more lines not shown)"])).toBe("behavior");
	});
	it("calls Vivado write_bitstream and DRC errors an implementation failure", () => {
		const dsc = ["ERROR: [Common 17-39] 'write_bitstream' failed due to earlier errors.", "ERROR: [DRC IOSTDTYPE-1] IOStandard Type: I/O port clk_p is Single-Ended but has an IOStandard of DIFF_SSTL12"];
		expect(classifyCommandFailure({ lines: dsc }).kind).toBe("implementation");
		expect(kind(["ERROR: [Place 30-640] Place Check : This design requires more LUT as Logic cells"])).toBe("implementation");
		expect(kind(["Error: setup timing failed (-0.213 ns)"])).toBe("implementation");
	});
	it("names a syntax error as the compile error even when later lines mention module instantiation", () => {
		expect(classifyCommandFailure({ lines: ["rtl/stream_capture.sv:98: syntax error", "rtl/stream_capture.sv:98: error: Invalid module instantiation"] }).kind).toBe("compiler");
		expect(kind(["board/top.sv:11: error: Unknown module type: IBUFDS"])).toBe("elaboration");
		expect(kind(["rtl/a.sv:3: error: Unable to bind wire/reg/memory `x' in `top'"])).toBe("elaboration");
	});
	it("keeps behavior rows that mention an implementation word", () => {
		expect(kind(["ERROR: checks/press_tb.sv:36: time 85 ns: count expected 1, got 0 (edge=9, sampled=1, stable 3 samples now)"])).toBe("behavior");
	});
	it("prefers the DRC rule over the generic write_bitstream line as the diagnostic", () => {
		const lines = ["ERROR: [Common 17-39] 'write_bitstream' failed due to earlier errors.", "Number of Failed Nets = 44", "ERROR: [DRC IOSTDTYPE-1] IOStandard Type: I/O port clk_p is Single-Ended but has an IOStandard of DIFF_SSTL12"];
		expect(firstCommandDiagnostic(lines)).toMatch(/DRC IOSTDTYPE-1/);
	});
});
