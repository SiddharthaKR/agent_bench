import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyFailure, FailureDebugger } from "../src/debug-failure.ts";
import { compile } from "../src/tools/compile.ts";
import { realExec } from "../src/tools/exec.ts";
import { portMismatches } from "../src/tools/port_mismatch.ts";
import { runSim } from "../src/tools/run_sim.ts";
import type { ExecResult, ToolContext } from "../src/types.ts";

const IVERILOG = "C:/iverilog/bin";
const haveIcarus = existsSync(`${IVERILOG}/iverilog.exe`) || process.platform !== "win32";
const bin = (name: string) => existsSync(`${IVERILOG}/${name}.exe`) ? `${IVERILOG}/${name}.exe` : name;

// The E trace: an RTL edit renamed rst to rst_n; the protected public bench still connects .rst.
const DESIGN = "module fifo(input clk, input rst_n, output reg q);\nalways @(posedge clk) if (!rst_n) q <= 0; else q <= 1;\nendmodule\n";
const bench = (ja: boolean, port = "rst") => [
	"`timescale 1ns/1ps",
	ja ? "// 公開テストベンチ: FIFO の検証" : "// Public bench: checks the FIFO",
	"module tb_public;",
	"reg clk = 0;",
	"reg rst = 1;",
	"wire q;",
	"always #5 clk = ~clk;",
	"initial begin",
	"  #20 rst = 0;",
	ja ? "  #20 if (q !== 1) $display(\"FAIL 出力 q expected=1 got=%b\", q); else $display(\"PASS 出力 q\");" : "  #20 if (q !== 1) $display(\"FAIL q expected=1 got=%b\", q); else $display(\"PASS q\");",
	"  $finish;",
	"end",
	`fifo dut(.clk(clk), .${port}(${port === "rst" ? "rst" : "!rst"}), .q(q));`,
	"endmodule",
	"",
].join("\n");

let ws: string;
beforeEach(async () => {
	ws = await mkdtemp(join(tmpdir(), "compile-attribution-"));
	await mkdir(join(ws, "rtl"), { recursive: true });
	await mkdir(join(ws, "tb"), { recursive: true });
});
afterEach(() => rm(ws, { recursive: true, force: true }));

const icarus = (protect?: string[]) => ({ workspace: ws, exec: realExec, protect, commands: { compile: [bin("iverilog"), "-g2012", "-o", "{out}", "{files}"], simulate: [bin("vvp"), "{out}"] } }) as unknown as ToolContext;
const fake = (stderr: string, protect?: string[]) => ({ workspace: ws, protect, commands: { compile: ["compiler"], simulate: [] }, exec: async (): Promise<ExecResult> => ({ code: 1, stdout: "", stderr, notFound: false, timedOut: false }) }) as unknown as ToolContext;
const FILES = "rtl/fifo.sv tb/tb_public.sv";

describe.skipIf(!haveIcarus)("interface mismatch with real Icarus", () => {
	it.each([{ label: "EN", ja: false }, { label: "JA", ja: true }])("a renamed design port is not blamed on the protected bench ($label)", async ({ ja }) => {
		await writeFile(join(ws, "rtl/fifo.sv"), DESIGN);
		await writeFile(join(ws, "tb/tb_public.sv"), bench(ja));
		for (const tool of [compile, runSim]) {
			const out = await tool.run({ files: FILES }, icarus(["tb/"]));
			expect(out.ok).toBe(false);
			// Exact compiler evidence is preserved.
			expect(out.text).toContain("tb/tb_public.sv:13: error: port ``rst'' is not a port of dut.");
			// Location and cause are separate; the cause is the interface, and the design ports are shown.
			expect(out.text).toMatch(/Location: tb\/tb_public\.sv:13 \(testbench\)/);
			expect(out.text).toMatch(/Likely cause: interface mismatch/);
			expect(out.text).toContain("port rst");
			expect(out.text).toContain("clk, rst_n, q");
			expect(out.text).toMatch(/before editing/i);
			expect(out.text).toMatch(/tb\/tb_public\.sv is protected: do not edit it/);
			// No unauthorized advice to edit the protected bench, and no unconditional blame of the RTL.
			expect(out.text).not.toMatch(/Fix only the testbench/i);
			expect(out.text).not.toMatch(/connect only the ports of the design's module header/);
			expect(out.text).not.toMatch(/Fix only the design/i);
			if (tool === runSim) expect((out as { simOutcome?: { status: string } }).simOutcome?.status).toBe("compile-error");
		}
		const out = await runSim.run({ files: FILES }, icarus(["tb/"]));
		const debug = new FailureDebugger();
		debug.noteEdit("rtl/fifo.sv");
		const reply = await debug.afterSim({ workspace: ws, files: ["rtl/fifo.sv", "tb/tb_public.sv"], ok: false, status: "compile-error", text: out.text, turn: 1, protectedFiles: ["tb/tb_public.sv"] });
		expect(reply.text).toMatch(/Diagnosis: interface-mismatch/);
		expect(reply.text).toContain("tb/tb_public.sv:13: error: port ``rst'' is not a port of dut.");
		expect(reply.text).toContain("rtl/fifo.sv");
		expect(reply.text).toMatch(/do not edit/i);
		expect(reply.text).not.toMatch(/bench-defect|Fix only the testbench/);
	});

	it("the same mismatch with an unprotected bench names both possibilities without blaming either file", async () => {
		await writeFile(join(ws, "rtl/fifo.sv"), DESIGN);
		await writeFile(join(ws, "tb/tb_public.sv"), bench(false));
		const out = await compile.run({ files: FILES }, icarus());
		expect(out.text).toMatch(/Likely cause: interface mismatch/);
		expect(out.text).not.toMatch(/Fix only the (?:testbench|design)/);
		expect(out.text).not.toMatch(/is protected/);
	});

	it.each([{ label: "EN", ja: false }, { label: "JA", ja: true }])("a genuine bench syntax error still points at the bench; protection is respected ($label)", async ({ ja }) => {
		await writeFile(join(ws, "rtl/fifo.sv"), DESIGN);
		await writeFile(join(ws, "tb/tb_public.sv"), bench(ja, "rst_n").replace("reg rst = 1;", "reg rst = ;"));
		const open = await compile.run({ files: FILES }, icarus());
		expect(open.ok).toBe(false);
		expect(open.text).toMatch(/^The design compiled; the errors are in the testbench tb\/tb_public\.sv\. Fix only the testbench\./);
		expect(open.text).not.toMatch(/interface mismatch/);
		const locked = await compile.run({ files: FILES }, icarus(["tb/tb_public.sv"]));
		expect(locked.ok).toBe(false);
		expect(locked.text).toMatch(/tb\/tb_public\.sv is protected: do not edit it/);
		expect(locked.text).not.toMatch(/Fix only the testbench/);
		const verdict = classifyFailure({ status: "compile-error", output: locked.text, benchFiles: ["tb/tb_public.sv"], benchText: {}, protectedFiles: ["tb/tb_public.sv"] });
		expect(verdict.kind).toBe("bench-defect");
		expect(verdict.advice).toMatch(/protected/);
	});

	it.each([{ label: "EN", ja: false }, { label: "JA", ja: true }])("a genuine design syntax error still points at the design ($label)", async ({ ja }) => {
		await writeFile(join(ws, "rtl/fifo.sv"), DESIGN.replace("q <= 1;", "q <= ;"));
		await writeFile(join(ws, "tb/tb_public.sv"), bench(ja, "rst_n"));
		const out = await compile.run({ files: FILES }, icarus(["tb/"]));
		expect(out.ok).toBe(false);
		expect(out.text).toMatch(/^The testbench compiled; the errors are in the design rtl\/fifo\.sv\. Fix only the design\./);
		expect(out.text).not.toMatch(/interface mismatch/);
		expect(classifyFailure({ status: "compile-error", output: out.text, benchFiles: ["tb/tb_public.sv"], benchText: {} }).kind).toBe("rtl-defect");
	});
});

describe("port mismatch parsing and ambiguous logs", () => {
	it("reads Icarus and Verilator forms and ignores unlocated or unrelated lines", () => {
		expect(portMismatches(["tb/tb_public.sv:13: error: port ``rst'' is not a port of dut."])).toEqual([{ file: "tb/tb_public.sv", line: 13, port: "rst", instance: "dut", message: "tb/tb_public.sv:13: error: port ``rst'' is not a port of dut." }]);
		expect(portMismatches(["tb.v:2: error: port bad is not a port of dut."])[0]).toMatchObject({ port: "bad", instance: "dut" });
		expect(portMismatches(["%Error-PINNOTFOUND: tb/tb_public.sv:13:31: Pin not found: 'rst'"])[0]).toMatchObject({ file: "tb/tb_public.sv", line: 13, port: "rst" });
		expect(portMismatches(["error: port rst is not a port of dut.", "tb.v:3: syntax error", "1 error(s) during elaboration."])).toEqual([]);
	});

	it("a mismatch next to an unrelated bench error does not claim the bench alone is at fault", async () => {
		await writeFile(join(ws, "rtl/fifo.sv"), DESIGN);
		await writeFile(join(ws, "tb/tb_public.sv"), bench(false));
		const out = await compile.run({ files: FILES }, fake("tb/tb_public.sv:4: syntax error\ntb/tb_public.sv:13: error: port ``rst'' is not a port of dut.", ["tb/"]));
		expect(out.text).toMatch(/Likely cause: interface mismatch/);
		expect(out.text).not.toMatch(/Fix only the testbench/);
	});

	it("errors in both files, or in a file outside the compile, get no attribution", async () => {
		await writeFile(join(ws, "rtl/fifo.sv"), DESIGN);
		await writeFile(join(ws, "tb/tb_public.sv"), bench(false));
		for (const stderr of ["rtl/fifo.sv:2: syntax error\ntb/tb_public.sv:4: syntax error", "other.v:1: error: port ``rst'' is not a port of dut.", "error: something went wrong"]) {
			const out = await compile.run({ files: FILES }, fake(stderr, ["tb/"]));
			expect(out.ok).toBe(false);
			expect(out.text).toMatch(/^Compile failed/);
			expect(out.text).not.toMatch(/Fix only|Likely cause/);
		}
	});

	it("a mismatch inside the design hierarchy is located in the design, cause interface", async () => {
		await writeFile(join(ws, "rtl/fifo.sv"), `${DESIGN}module top(input clk, input rst, output q);\nfifo u_fifo(.clk(clk), .rst(rst), .q(q));\nendmodule\n`);
		await writeFile(join(ws, "tb/tb_public.sv"), bench(false, "rst_n"));
		const out = await compile.run({ files: FILES }, fake("rtl/fifo.sv:5: error: port ``rst'' is not a port of u_fifo.", ["tb/"]));
		expect(out.text).toMatch(/Location: rtl\/fifo\.sv:5 \(design\)/);
		expect(out.text).toMatch(/Likely cause: interface mismatch/);
		expect(out.text).toContain("clk, rst_n, q");
		expect(out.text).not.toMatch(/Fix only the design|is protected/);
	});

	it("classification: a located mismatch is an interface mismatch, unlocated text stays unknown, other verdicts are unchanged", () => {
		const base = { status: "compile-error" as const, benchFiles: ["tb/tb_public.sv"], benchText: {} };
		const mismatch = classifyFailure({ ...base, output: "tb/tb_public.sv:13: error: port ``rst'' is not a port of dut.\n1 error(s) during elaboration." });
		expect(mismatch.kind).toBe("interface-mismatch");
		expect(mismatch.evidence).toContain("tb/tb_public.sv:13: error: port ``rst'' is not a port of dut.");
		expect(mismatch.advice).toMatch(/before editing/i);
		expect(mismatch.advice).not.toMatch(/Fix only/);
		expect(classifyFailure({ ...base, output: "tb/tb_public.sv:13: error: port ``rst'' is not a port of dut.", protectedFiles: ["tb/tb_public.sv"] }).advice).toMatch(/protected: do not edit it/);
		expect(classifyFailure({ ...base, output: "error: port rst is not a port of dut." }).kind).toBe("unknown");
		expect(classifyFailure({ ...base, output: "tb/tb_public.sv:7: syntax error" }).kind).toBe("bench-defect");
		expect(classifyFailure({ ...base, output: "rtl/fifo.sv:7: syntax error" }).kind).toBe("rtl-defect");
	});

	it.each([
		{ label: "folder", protectedFiles: ["tb/"], locked: true },
		{ label: "similarly named sibling", protectedFiles: ["tbx/"], locked: false },
	])("classification applies folder protection to the matching instance only ($label)", ({ protectedFiles, locked }) => {
		const verdict = classifyFailure({
			status: "compile-error",
			output: "tb/tb_public.sv:13: error: port ``rst'' is not a port of dut.",
			benchFiles: ["tb/tb_public.sv"], benchText: {}, protectedFiles,
		});
		expect(verdict.kind).toBe("interface-mismatch");
		expect(verdict.advice.includes("protected: do not edit it")).toBe(locked);
	});

	it("mixed protected and unprotected benches protect only the located instance", () => {
		const output = "tb/open.sv:3: syntax error\ntb/locked.sv:4: syntax error";
		const verdict = classifyFailure({
			status: "compile-error", output,
			benchFiles: ["tb/open.sv", "tb/locked.sv"], benchText: {}, protectedFiles: ["tb/locked.sv"],
		});
		expect(verdict.kind).toBe("bench-defect");
		expect(verdict.advice).toMatch(/bench is protected: do not edit it/);
	});
});
