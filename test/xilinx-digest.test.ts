import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { digestXilinxLog, isXilinxCommandOrOutput } from "../src/tools/xilinx_digest.ts";

let workspace: string;

beforeEach(async () => {
	workspace = await mkdtemp(path.join(os.tmpdir(), "agentbench-xilinx-"));
});

afterEach(async () => {
	await rm(workspace, { recursive: true, force: true });
});

async function fixture(name: string): Promise<string> {
	return readFile(path.resolve("test/fixtures/xilinx-logs", name), "utf8");
}

describe("Xilinx log detection", () => {
	it("recognizes Xilinx tool commands and Vivado output banners", () => {
		for (const cmd of ["vivado -mode batch -source run.tcl", "C:\\AMDDesignTools\\2025.2\\Vivado\\bin\\xvlog.bat top.sv", "xsim tb -runall", "xelab tb", "xvhdl a.vhd", "vitis_hls -f run.tcl", "v++ -c", "vitis -s", "xsct run.tcl", "xsdb run.tcl"]) {
			expect(isXilinxCommandOrOutput(cmd, "ok")).toBe(true);
		}
		expect(isXilinxCommandOrOutput("make build", "****** Vivado v2025.2 (64-bit)\n")).toBe(true);
		expect(isXilinxCommandOrOutput("./run.sh", "ERROR: [Synth 8-123] bad")).toBe(true);
		expect(isXilinxCommandOrOutput("./run.sh", "CRITICAL WARNING: [Timing 38-282] bad")).toBe(true);
		expect(isXilinxCommandOrOutput("iverilog -o sim.out top.v", "top.v:1: syntax error")).toBe(false);
	});
});

describe("digestXilinxLog", () => {
	it("digests synth-critical.log, collapses duplicate critical warnings, and saves full log", async () => {
		const raw = await fixture("synth-critical.log");
		const out = await digestXilinxLog({ command: "vivado -mode batch -source synth.tcl", output: raw, exitCode: 0, workspace, maxLines: 80 });
		expect(out).toBeDefined();
		expect(out!.logRel).toMatch(/^\.agentbench\/logs\/vivado-\d{8}-\d{6}\.log$/);
		const saved = await readFile(path.join(workspace, out!.logRel), "utf8");
		expect(saved).toBe(raw);
		const header = out!.text.split("\n")[0]!;
		expect(header).toContain("Exit code: 0");
		expect(header).toContain(out!.logRel);
		expect(header).toContain("0 ERROR");
		expect(header).toContain("3 CRITICAL WARNING");
		expect(header).toContain("3 WARNING");
		expect(out!.text).toContain("CRITICAL WARNING: [Synth 8-3352]");
		expect(out!.text).toContain("(x2)");
		expect(out!.text).toContain("CRITICAL WARNING: [Synth 8-6859]");
		expect(out!.text).toContain("synth_design completed successfully");
	});

	it("digests impl-timing.log with WNS/TNS/WHS/THS and Timing constraints are not met", async () => {
		const raw = await fixture("impl-timing.log");
		const out = await digestXilinxLog({ command: "vivado -mode batch -source impl.tcl", output: raw, exitCode: 0, workspace, maxLines: 80 });
		expect(out).toBeDefined();
		expect(out!.text).toContain("WNS=-0.842");
		expect(out!.text).toContain("CRITICAL WARNING: [Timing 38-282]");
		expect(out!.text).toContain("Timing constraints are not met.");
		expect(out!.text).toContain("route_design completed successfully");
	});

	it("digests xsim-assert.log with $error, Assertion, and FAIL", async () => {
		const raw = await fixture("xsim-assert.log");
		const out = await digestXilinxLog({ command: "xsim tb_counter_behav -runall", output: raw, exitCode: 1, workspace, maxLines: 80 });
		expect(out).toBeDefined();
		expect(out!.logRel).toMatch(/^\.agentbench\/logs\/xsim-/);
		expect(out!.text).toContain("$error in tb_counter");
		expect(out!.text).toContain("Assertion failed:");
		expect(out!.text).toContain("FAIL: tb_counter synchronous clear check");
		expect(out!.text).toContain("Exiting xsim");
	});

	it("digests xvlog-syntax.log with ERROR lines and 2-before / 3-after context", async () => {
		const raw = await fixture("xvlog-syntax.log");
		const out = await digestXilinxLog({ command: "xvlog -sv top.sv", output: raw, exitCode: 1, workspace, maxLines: 80 });
		expect(out).toBeDefined();
		expect(out!.logRel).toMatch(/^\.agentbench\/logs\/xvlog-/);
		expect(out!.text.split("\n")[0]).toContain("2 ERROR");
		expect(out!.text).toContain("ERROR: [VRFC 10-4982] syntax error near 'endmodule'");
		expect(out!.text).toContain("analyzing module top");
		expect(out!.text).toContain("analyzing module tb_top");
		expect(out!.text).toContain("xvlog: 2 error(s), 1 warning(s)");
	});

	it("leaves short Xilinx output (<= 80 lines) unchanged and creates no log file", async () => {
		const short = Array.from({ length: 10 }, (_, i) => `INFO: [VRFC 10-1] line ${i + 1}`).join("\n");
		const out = await digestXilinxLog({ command: "xvlog top.sv", output: short, exitCode: 0, workspace, maxLines: 80 });
		expect(out).toBeUndefined();
		await expect(readdir(path.join(workspace, ".agentbench", "logs"))).rejects.toThrow();
	});

	it("falls back to last-lines trimming plus log path when no error/warning/timing lines match", async () => {
		const infoOnly = Array.from({ length: 100 }, (_, i) => `INFO: [Synth 8-1] step ${i + 1}`).join("\n");
		const out = await digestXilinxLog({ command: "vivado -mode batch", output: infoOnly, exitCode: 0, workspace, maxLines: 80 });
		expect(out).toBeDefined();
		expect(out!.text).toContain(out!.logRel);
		expect(out!.text).toContain("INFO: [Synth 8-1] step 100");
		expect(out!.text).not.toContain("INFO: [Synth 8-1] step 1\n");
	});

	it("respects enabled: false and leaves output unchanged", async () => {
		const raw = await fixture("xvlog-syntax.log");
		const out = await digestXilinxLog({ command: "xvlog -sv top.sv", output: raw, exitCode: 1, workspace, maxLines: 80, enabled: false });
		expect(out).toBeUndefined();
	});
});
