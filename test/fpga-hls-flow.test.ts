import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildHlsConfig, hlsCsynthCheck, parseHlsDiagnostics, parseHlsReport, runHlsFlow, type HlsStepRunner } from "../src/fpga/hls-flow.ts";

const fx = (name: string) => readFileSync(new URL(`./fixtures/hls/${name}`, import.meta.url), "utf8");

describe("HLS csynth report parsing", () => {
	it("reads II, latency, clock and resources from csynth.xml", () => {
		expect(parseHlsReport(fx("pipelined-ok.csynth.xml"))).toMatchObject({
			ii: 1, latencyCycles: 66, targetClockNs: 10, uncertaintyNs: 2.7, estimatedClockNs: 1.865,
			resources: { lut: 114, ff: 48, bram: 0, dsp: 0, uram: 0 },
		});
		expect(parseHlsReport(fx("memport.csynth.xml")).ii).toBe(2);
		expect(parseHlsReport("<profile/>")).toEqual({});
	});

	it("explains memory-port and recurrence bottlenecks from log evidence", () => {
		const mem = parseHlsDiagnostics(fx("memport.csynth.log"));
		expect(mem).toContainEqual(expect.objectContaining({ kind: "memory-port", loop: "VITIS_LOOP_2_1", targetII: 1, achievedII: 2 }));
		expect(mem.find((d) => d.kind === "memory-port")!.text).toMatch(/array 'a'/);
		const rec = parseHlsDiagnostics(fx("recurrence.csynth.log"));
		expect(rec).toContainEqual(expect.objectContaining({ kind: "recurrence", variable: "acc" }));
		expect(parseHlsDiagnostics("INFO: all good")).toEqual([]);
	});
});

describe("HLS csynth check against targets", () => {
	it("passes when II, latency and timing meet targets", () => {
		const c = hlsCsynthCheck({ report: fx("pipelined-ok.csynth.xml"), log: "", exitCode: 0, targets: { maxII: 1, maxLatency: 70 }, command: "v++" });
		expect(c).toMatchObject({ status: "pass", kind: "synthesis", hls: { ii: 1, latencyCycles: 66 }, resources: { lut: 114 } });
	});
	it("fails on II miss and names the memory-port cause", () => {
		const c = hlsCsynthCheck({ report: fx("memport.csynth.xml"), log: fx("memport.csynth.log"), exitCode: 0, targets: { maxII: 1 }, command: "v++" });
		expect(c.status).toBe("fail");
		expect(c.firstFailure).toBe("II 2 exceeds target 1");
		expect(c.hls?.diagnostics?.join(" ")).toMatch(/memory ports|array 'a'/);
	});
	it("fails when the estimated clock misses the target (recurrence)", () => {
		const c = hlsCsynthCheck({ report: fx("recurrence.csynth.xml"), log: fx("recurrence.csynth.log"), exitCode: 0, targets: { maxII: 1 }, command: "v++" });
		expect(c.status).toBe("fail");
		expect(c.firstFailure).toMatch(/estimated clock 31.451 ns/);
		expect(c.hls?.diagnostics?.join(" ")).toMatch(/loop-carried.*'acc'/);
	});
	it("is NOT RUN without a report and fails on a tool error", () => {
		expect(hlsCsynthCheck({ report: undefined, log: "", exitCode: null, targets: {}, command: "v++" }).status).toBe("not_run");
		expect(hlsCsynthCheck({ report: undefined, log: "ERROR: [HLS 200-70] boom", exitCode: 1, targets: {}, command: "v++" })).toMatchObject({ status: "fail", firstFailure: "ERROR: [HLS 200-70] boom" });
	});
});

describe("HLS flow", () => {
	const cfg = { top: "acc", sources: ["k.cpp"], testbenches: ["tb.cpp"], clockNs: 10, part: "xcku3p-ffva676-1-e", cwd: mkdtempSync(join(tmpdir(), "hlsflow-")) };
	it("builds a unified hls_config.cfg", () => {
		const text = buildHlsConfig(cfg);
		expect(text).toContain("part=xcku3p-ffva676-1-e");
		expect(text).toContain("syn.top=acc");
		expect(text).toContain("tb.file=tb.cpp");
		expect(text).toContain("clock=10");
	});
	const runner = (failAt?: string): HlsStepRunner => async (step) => ({
		exitCode: step === failAt ? 1 : 0,
		output: step === "csim" ? (failAt === "csim" ? "FAIL at 3\nCSim done with 1 errors." : fx("csim-pass.log")) : step === "cosim" ? "INFO: [COSIM 212-1]\nPASS" : "",
		report: step === "csynth" ? fx("pipelined-ok.csynth.xml") : undefined,
	});

	it("runs csim, csynth, cosim, export_ip as checks with deltas against a baseline", async () => {
		const base = await runHlsFlow({ ...cfg, targets: { maxII: 1 }, steps: ["csim", "csynth", "cosim", "export_ip"] }, runner());
		expect(base.checks.map((c) => `${c.name}:${c.status}`)).toEqual(["csim:pass", "csynth:pass", "cosim:pass", "export_ip:pass"]);
		expect(base.reproduction).toContain("vitis-run");
		const cand = await runHlsFlow({ ...cfg, targets: {}, steps: ["csim", "csynth"], baseline: base.checks }, async (s) => s === "csynth" ? { exitCode: 0, output: "", report: fx("pipelined-ok.csynth.xml").replace("<LUT>114</LUT>", "<LUT>100</LUT>") } : runner()(s, "", ""));
		expect(cand.deltas).toMatchObject({ lut: -14, ii: 0, latencyCycles: 0 });
		expect(cand.checks.map((c) => c.status)).toEqual(["pass", "pass"]);
		expect(cand.unverified).toEqual([]);
	});

	it("marks later steps NOT RUN after a failure", async () => {
		const s = await runHlsFlow({ ...cfg, targets: {}, steps: ["csim", "csynth", "cosim", "export_ip"] }, runner("csim"));
		expect(s.checks.map((c) => `${c.name}:${c.status}`)).toEqual(["csim:fail", "csynth:not_run", "cosim:not_run", "export_ip:not_run"]);
		expect(s.overall).toBe("fail");
		expect(s.checks[0]!.firstFailure).toBe("FAIL at 3");
	});
});

describe("real cosim and export_ip logs", () => {
	it("pass from tool output", async () => {
		const { checkFromOutput } = await import("../src/fpga/tool-output.ts");
		expect(checkFromOutput({ kind: "simulation", name: "cosim", command: "c", output: fx("cosim-pass.log"), exitCode: 0 }).status).toBe("pass");
		expect(checkFromOutput({ kind: "command", name: "export_ip", command: "c", output: fx("export-ip.log"), exitCode: 0 }).status).toBe("pass");
	});
});
