import { describe, expect, it } from "vitest";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	classifyFailure, collectEvidence, decide, findVivado, flowTcl, formatLoopReport, parseCheckTiming, parseClockPeriods, parseDesignTiming,
	parseDrc, parseWorstPath, runRepairStep, runVivadoFlow, type FlowEvidence, type LoopPolicy, type Measurement,
} from "../src/fpga/vivado-loop.ts";
import { parseUtilization } from "../src/fpga/tool-output.ts";

const fixture = (name: string) => readFile(path.join(import.meta.dirname, "fixtures/vivado-loop", name), "utf8");

const summary = (wns: number, tns: number, whs = 0.06) =>
	`    WNS(ns)      TNS(ns)  TNS Failing Endpoints  TNS Total Endpoints      WHS(ns)      THS(ns)  THS Failing Endpoints  THS Total Endpoints     WPWS(ns)     TPWS(ns)  TPWS Failing Endpoints  TPWS Total Endpoints  \n` +
	`    -------      -------  ---------------------  -------------------      -------      -------  ---------------------  -------------------     --------     --------  ----------------------  --------------------  \n` +
	`     ${wns}       ${tns}                      3                   20        ${whs}        0.000                      0                   20        0.725        0.000                       0                   149  \n`;

const policy: LoopPolicy = { targetClockNs: 2, latency: { min: 2, max: 4 }, allowLatencyChange: false };
const flow = (over: Partial<FlowEvidence> = {}): FlowEvidence => ({
	state: "complete", stage: "impl", logIssues: [], timing: { wns: 0.05, tns: 0, whs: 0.06, ths: 0 }, clocks: { clk: 2 },
	checkTiming: { no_clock: 0, unconstrained_internal_endpoints: 0 }, resources: { lut: 100, ff: 150, bram: 0, dsp: 0 }, drcErrors: 0, ...over,
});
const critical = { slack: -0.4, start: "a/C", end: "b/D", startClock: "clk", endClock: "clk", logicLevels: 7, maxFanout: 3, logicDelay: 1.6, routeDelay: 0.8 };
const failing = flow({ timing: { wns: -0.4, tns: -3, whs: 0.06, ths: 0 }, path: critical });
const measure = (f: FlowEvidence, over: Partial<Measurement> = {}): Measurement => ({ regression: "pass", latency: 2, flow: f, ...over });

describe("report parsers", () => {
	it("reads WNS/TNS/WHS/THS and ignores reports without a summary", async () => {
		expect(parseDesignTiming(await fixture("met-timing.rpt"))).toEqual({ wns: 0.02, tns: 0, whs: 0.06, ths: 0 });
		expect(parseDesignTiming(summary(-0.512, -7.25))).toMatchObject({ wns: -0.512, tns: -7.25 });
		expect(parseDesignTiming("Timing Summary Report\nNo clocks")).toBeUndefined();
	});

	it("reads the worst path: levels, fanout, logic and route delay, clocks", async () => {
		const path0 = parseWorstPath(await fixture("met-path.rpt"))!;
		expect(path0).toMatchObject({ slack: 0.02, startClock: "clk", endClock: "clk", logicLevels: 7 });
		expect(path0.start).toBe("r7_reg[2]/C");
		expect(path0.logicDelay).toBeCloseTo(1.049);
		expect(path0.routeDelay).toBeCloseTo(0.909);
		expect(path0.maxFanout).toBeLessThan(10); // the unset clock net (fo=148) is not a data fanout
	});

	it("reads a failing implementation: negative WNS and a deep LUT path classified as logic depth", async () => {
		const timing = parseDesignTiming(await fixture("depth-timing.rpt"))!;
		expect(timing).toMatchObject({ wns: -0.216, tns: -0.216 });
		const worst = parseWorstPath(await fixture("depth-path.rpt"))!;
		expect(worst).toMatchObject({ slack: -0.216, start: "d1_reg[86]/C", end: "out_gt_reg/D", logicLevels: 7 });
		expect(worst.maxFanout).toBeLessThan(10);
		const evidence: FlowEvidence = { state: "complete", stage: "impl", logIssues: [], timing, path: worst, clocks: parseClockPeriods(await fixture("depth-clocks.rpt")) };
		expect(classifyFailure(evidence, 2)).toMatchObject({ failure: "logic-depth" });
	});

	it("reads a failing implementation with a 2048-load control net and classifies it as fanout", async () => {
		const timing = parseDesignTiming(await fixture("fanout-timing.rpt"))!;
		const worst = parseWorstPath(await fixture("fanout-path.rpt"))!;
		expect(timing).toMatchObject({ wns: -0.113 });
		expect(worst).toMatchObject({ slack: -0.113, start: "en_q_reg/C", end: "bank_reg[105]/CE", maxFanout: 2048, logicLevels: 1 });
		const evidence: FlowEvidence = { state: "complete", stage: "impl", logIssues: [], timing, path: worst, clocks: parseClockPeriods(await fixture("fanout-clocks.rpt")), resources: parseUtilization(await fixture("fanout-util.rpt")) };
		expect(classifyFailure(evidence, 1.1)).toMatchObject({ failure: "fanout" });
		expect(evidence.resources).toMatchObject({ ff: 2179, dsp: 0 });
	});

	it("classifies a mistyped clock port as a constraint problem from the real check_timing report", async () => {
		const checkTiming = parseCheckTiming(await fixture("noclock-check-timing.rpt"));
		expect(parseDesignTiming(await fixture("noclock-timing.rpt"))).toBeUndefined(); // "NA" everywhere
		expect(checkTiming).toMatchObject({ no_clock: 66, unconstrained_internal_endpoints: 130 });
		const evidence: FlowEvidence = {
			state: "complete", stage: "impl", timing: { wns: 0, tns: 0, whs: 0, ths: 0 }, checkTiming, clocks: parseClockPeriods(await fixture("noclock-clocks.rpt")),
			logIssues: ["CRITICAL WARNING: [Vivado 12-4739] create_clock:No valid object(s) found for '-objects [get_ports clock]'."],
		};
		expect(classifyFailure(evidence, 2.5)).toMatchObject({ failure: "constraint" });
		expect(decide(undefined, measure(evidence), policy).accepted).toBe(false);
	});

	it("counts DRC errors by severity, utilization, clocks and check_timing sections", async () => {
		const drc = "| Rule      | Severity         | Description | Checks |\n| NSTD-1    | Critical Warning | Unspecified I/O | 1 |\n| DPIP-1    | Error            | Input pipelining | 2 |\n| DPOP-2    | Warning          | MREG | 4 |\n";
		expect(parseDrc(drc)).toEqual({ errors: 2, criticalWarnings: 1, warnings: 4, rules: ["DPIP-1"] });
		expect(parseDrc(await fixture("drc-clean.rpt"))).toMatchObject({ errors: 0 });
		expect(parseDrc(await fixture("drc-clean.rpt")).unverified).toBeUndefined();
		expect(parseDrc("").unverified).toMatch(/no violation table/);
		expect(parseUtilization(await fixture("util.rpt"))).toMatchObject({ lut: 114, ff: 149, bram: 0, dsp: 0 });
		expect(parseClockPeriods(await fixture("clocks.rpt"))).toEqual({ clk: 2 });
		expect(parseCheckTiming(await fixture("check-timing.rpt"))).toMatchObject({ no_clock: 0, unconstrained_internal_endpoints: 0 });
	});
});

describe("failure classification", () => {
	const path = critical;
	it("uses the report evidence to name the failure", () => {
		expect(classifyFailure(flow(), 2).failure).toBe("none");
		expect(classifyFailure(flow({ ...failing, path }), 2).failure).toBe("logic-depth");
		expect(classifyFailure(flow({ ...failing, path: { ...path, logicLevels: 2, maxFanout: 1500, logicDelay: 0.3, routeDelay: 1.9 } }), 2).failure).toBe("fanout");
		expect(classifyFailure(flow({ ...failing, path: { ...path, logicLevels: 2, logicDelay: 0.3, routeDelay: 1.9 } }), 2).failure).toBe("routing");
		expect(classifyFailure(flow({ ...failing, path: { ...path, endClock: "clk_b" } }), 2).failure).toBe("clock-reset");
	});

	it("names constraint and tool problems without guessing about RTL", () => {
		expect(classifyFailure(flow({ clocks: {}, checkTiming: { no_clock: 150 } }), 2).failure).toBe("constraint");
		expect(classifyFailure(flow({ clocks: { clk: 6 } }), 2).failure).toBe("constraint");
		expect(classifyFailure(flow({ timing: undefined, logIssues: ["ERROR: [Synth 8-439] module 'x' not found"] }), 2)).toMatchObject({ failure: "tool-setup", reason: expect.stringContaining("Synth 8-439") });
		expect(classifyFailure(flow({ state: "timeout" }), 2).failure).toBe("tool-setup");
		expect(classifyFailure(flow({ drcErrors: 2 }), 2).failure).toBe("tool-setup");
	});
});

describe("accepting a change", () => {
	it("accepts a repair that passes regression, meets timing and keeps latency", () => {
		const d = decide(measure(failing), measure(flow()), policy);
		expect(d).toMatchObject({ accepted: true, meetsTiming: true, verdict: "PASS", reasons: [] });
		expect(d.deltas).toMatchObject({ wns: 0.45, tns: 3, lut: 0, latency: 0 });
	});

	it("rejects an improvement whose functional regression fails", () => {
		const d = decide(measure(failing), measure(flow(), { regression: "fail" }), policy);
		expect(d).toMatchObject({ accepted: false, verdict: "NOT PASS" });
		expect(d.reasons).toContain("functional regression failed");
		expect(decide(measure(failing), measure(flow(), { regression: "not_run" }), policy).accepted).toBe(false);
	});

	it("rejects a latency change without permission, and accepts it with permission inside the declared range", () => {
		expect(decide(measure(failing), measure(flow(), { latency: 3 }), policy).reasons).toContain("latency changed 2 -> 3 without permission");
		expect(decide(measure(failing), measure(flow(), { latency: 3 }), { ...policy, allowLatencyChange: true }).accepted).toBe(true);
		expect(decide(measure(failing), measure(flow(), { latency: 5 }), { ...policy, allowLatencyChange: true }).reasons.join()).toContain("outside the declared 2..4");
		expect(decide(measure(failing), measure(flow(), { latency: undefined }), policy).accepted).toBe(false);
	});

	it("keeps rejecting when timing is not met or did not improve", () => {
		const still = flow({ timing: { wns: -0.1, tns: -1, whs: 0.06, ths: 0 } });
		const d = decide(measure(failing), measure(still), policy);
		expect(d).toMatchObject({ accepted: true, meetsTiming: false, verdict: "NOT PASS" });
		const worse = flow({ timing: { wns: -0.9, tns: -9, whs: 0.06, ths: 0 } });
		expect(decide(measure(failing), measure(worse), policy).accepted).toBe(false);
	});

	it("rejects a lost DSP or BRAM inference and a resource ceiling breach", () => {
		const base = measure(flow({ resources: { lut: 100, ff: 150, bram: 1, dsp: 2 } }));
		const lost = measure(flow({ resources: { lut: 400, ff: 150, bram: 0, dsp: 0 } }));
		expect(decide(base, lost, policy).reasons).toEqual(expect.arrayContaining(["dsp count dropped 2 -> 0 (unintended inference change)", "bram count dropped 1 -> 0 (unintended inference change)"]));
		const budget = { ...policy, budget: { lut: { max: 300 }, dsp: { min: 1 } } };
		expect(decide(undefined, lost, budget).reasons).toEqual(expect.arrayContaining(["lut 400 exceeds the 300 ceiling", "dsp 0 is below the expected 1 (inference lost)"]));
	});

	it("never passes a timed-out, interrupted or crashed run and says where the logs are", () => {
		for (const state of ["timeout", "interrupted", "failed"] as const) {
			const d = decide(measure(failing), measure(flow({ state, logPath: "/tmp/run/vivado.log" })), policy);
			expect(d).toMatchObject({ accepted: false, verdict: "NOT PASS" });
			expect(d.reasons[0]).toBe(`Vivado run ${state}; logs kept at /tmp/run/vivado.log`);
		}
	});

	it("rejects a constraint change that loosens or removes the target clock", () => {
		expect(decide(undefined, measure(flow({ clocks: { clk: 6 } })), policy).reasons.join()).toContain("looser than the 2 ns target");
		expect(decide(undefined, measure(flow({ clocks: {} })), policy).reasons).toContain("no clock constraint is active");
		expect(decide(undefined, measure(flow({ checkTiming: { no_clock: 4, unconstrained_internal_endpoints: 0 } })), policy).accepted).toBe(false);
	});

	it("limits the change to the allowed files", () => {
		const d = decide(measure(failing), measure(flow()), { ...policy, allowedFiles: ["rtl/a.sv"], maxChangedFiles: 1 }, ["rtl/a.sv", "rtl/b.sv"]);
		expect(d.reasons).toEqual(["2 files changed, more than the 1 allowed", "rtl/b.sv is outside the allowed change set"]);
	});
});

describe("repair step", () => {
	const deps = (candidate: { ok: boolean; latency?: number }, flows: FlowEvidence[]) => {
		const calls: string[] = [];
		return {
			calls,
			flow: async (label: string) => { calls.push(`flow:${label}`); return flows.shift()!; },
			regression: async (label: string) => { calls.push(`regression:${label}`); return label === "baseline" ? { ok: true, latency: 2, text: "" } : { ...candidate, text: "" }; },
		};
	};

	it("runs regression before Vivado on the candidate and reports deltas next to absolute values", async () => {
		const d = deps({ ok: true, latency: 2 }, [failing, flow()]);
		const result = await runRepairStep(d, policy, async () => ["rtl/a.sv"]);
		expect(d.calls).toEqual(["regression:baseline", "flow:baseline", "regression:candidate", "flow:candidate"]);
		expect(result.decision.verdict).toBe("PASS");
		expect(result.classification.failure).toBe("logic-depth");
		const report = formatLoopReport(result);
		expect(report).toContain("WNS -0.4 -> 0.05 ns (+0.45)");
		expect(report).toContain("LUT 100 -> 100 (0)");
		expect(report).toContain("latency 2 -> 2 (0)");
	});

	it("skips Vivado and rejects when the change breaks the functional regression", async () => {
		const d = deps({ ok: false }, [failing]);
		const result = await runRepairStep(d, policy, async () => ["rtl/a.sv"]);
		expect(d.calls).toEqual(["regression:baseline", "flow:baseline", "regression:candidate"]);
		expect(result.decision).toMatchObject({ accepted: false, verdict: "NOT PASS" });
		expect(result.decision.reasons).toContain("functional regression failed");
	});
});

describe("Vivado process", () => {
	it("writes a synthesis + implementation script with the reports the parsers read", () => {
		const tcl = flowTcl({ dir: "d", part: "xcku3p-ffva676-1-e", top: "t", files: ["C:\\w\\a.sv"], xdc: "C:\\w\\c.xdc" });
		expect(tcl).toContain("read_verilog -sv {C:/w/a.sv}");
		expect(tcl).toContain("synth_design -top t -part xcku3p-ffva676-1-e -mode out_of_context");
		for (const report of ["impl_timing.rpt", "impl_util.rpt", "drc.rpt", "clocks.rpt", "paths.rpt", "check_timing.rpt"]) expect(tcl).toContain(report);
		expect(flowTcl({ dir: "d", part: "p", top: "t", files: [], stage: "synth" })).not.toContain("place_design");
	});

	it("finds Vivado from VIVADO_BIN first", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "vivado-bin-"));
		const bin = path.join(dir, "vivado");
		await writeFile(bin, "");
		expect(findVivado({ VIVADO_BIN: bin, PATH: "" })).toBe(bin);
	});

	it("collects evidence from reports left in the build directory", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "vivado-evidence-"));
		await writeFile(path.join(dir, "impl_timing.rpt"), await fixture("met-timing.rpt"));
		await writeFile(path.join(dir, "paths.rpt"), await fixture("met-path.rpt"));
		await writeFile(path.join(dir, "impl_util.rpt"), await fixture("util.rpt"));
		await writeFile(path.join(dir, "clocks.rpt"), await fixture("clocks.rpt"));
		await writeFile(path.join(dir, "vivado.log"), "CRITICAL WARNING: [Constraints 18-4427] something\nINFO: ok\n");
		const evidence = await collectEvidence(dir, "impl", "complete", path.join(dir, "vivado.log"));
		expect(evidence).toMatchObject({ state: "complete", timing: { wns: 0.02 }, resources: { lut: 114 }, clocks: { clk: 2 }, logIssues: ["CRITICAL WARNING: [Constraints 18-4427] something"] });
	});

	it("REL2-V: an unverified drc.rpt never reads as a clean DRC in the loop evidence", async () => {
		for (const drc of ["", "Report DRC\n(truncated)\n"]) {
			const dir = await mkdtemp(path.join(os.tmpdir(), "vivado-evidence-"));
			await writeFile(path.join(dir, "impl_timing.rpt"), await fixture("met-timing.rpt"));
			await writeFile(path.join(dir, "drc.rpt"), drc);
			const evidence = await collectEvidence(dir, "impl", "complete", path.join(dir, "vivado.log"));
			expect(evidence.drcUnverified).toMatch(/no violation table/);
			expect(classifyFailure(evidence, undefined).failure).not.toBe("none");
			expect(classifyFailure(evidence, undefined).reason).toMatch(/DRC report unverified/);
		}
	});

	// A stand-in Vivado that writes its log and then hangs, so the timeout path is exercised without a licence.
	async function fakeVivado(): Promise<string> {
		const dir = await mkdtemp(path.join(os.tmpdir(), "fake-vivado-"));
		if (process.platform === "win32") {
			const bin = path.join(dir, "vivado.bat");
			await writeFile(bin, "@echo off\r\necho INFO: started> vivado.log\r\necho ERROR: [Common 17-69] boom>> vivado.log\r\nping -n 60 127.0.0.1 >nul\r\n");
			return bin;
		}
		const bin = path.join(dir, "vivado");
		await writeFile(bin, "#!/bin/sh\necho 'INFO: started' > vivado.log\necho 'ERROR: [Common 17-69] boom' >> vivado.log\nsleep 60\n");
		await chmod(bin, 0o755);
		return bin;
	}

	it("ends a timed-out run in an explicit non-passing state and keeps the logs", async () => {
		const bin = await fakeVivado();
		const dir = await mkdtemp(path.join(os.tmpdir(), "vivado-run-"));
		// The fake writes ./vivado.log itself; the real tool writes to the -log path, which is the same file.
		const evidence = await runVivadoFlow({ vivado: bin, dir, part: "p", top: "t", files: [], timeoutMs: 1500 });
		expect(evidence.state).toBe("timeout");
		expect(existsSync(path.join(dir, "flow.tcl"))).toBe(true);
		expect(evidence.logPath).toBe(path.join(dir, "vivado.log"));
		expect(await readFile(evidence.logPath!, "utf8")).toContain("started");
		expect(evidence.logIssues[0]).toContain("Common 17-69");
		const d = decide(undefined, { regression: "pass", latency: 2, flow: evidence }, policy);
		expect(d).toMatchObject({ accepted: false, verdict: "NOT PASS" });
	}, 30000);

	it("ends an aborted run as interrupted", async () => {
		const bin = await fakeVivado();
		const dir = await mkdtemp(path.join(os.tmpdir(), "vivado-abort-"));
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 1000);
		expect((await runVivadoFlow({ vivado: bin, dir, part: "p", top: "t", files: [], signal: controller.signal })).state).toBe("interrupted");
	}, 30000);

	it("reports a missing Vivado as a setup failure instead of throwing", async () => {
		const evidence = await runVivadoFlow({ vivado: path.join(os.tmpdir(), "no-such-dir", "vivado"), dir: await mkdtemp(path.join(os.tmpdir(), "vivado-none-")), part: "p", top: "t", files: [] });
		expect(evidence.state).toBe("failed");
	});
});
