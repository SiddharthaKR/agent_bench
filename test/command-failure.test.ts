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
