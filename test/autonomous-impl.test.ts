import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyzeBenchmark } from "../src/autonomous/analyze.ts";
import { generateBuildTcl, installBuild } from "../src/autonomous/build.ts";
import { installChecks, verifyFreeze } from "../src/autonomous/checks.ts";
import { resolveIcarus } from "../src/autonomous/checker-contract.mjs";
import { sha256, checkArtifactFresh, validateScaffolded, type CleanStartManifest } from "../src/autonomous/clean-start.ts";
import { buildSpecFrom, checkXdc, generateXdc } from "../src/autonomous/constraints.ts";
import { artifactFresh, currentInputs, evaluateGate, inputsHash, parseAbLog, parseCheckTiming, parseDrc, parseRouteStatus, parseTimingSummary, parseUtilization, type BuildSpec, type GateContext } from "../src/autonomous/impl-gates.ts";
import type { DesignPlan } from "../src/autonomous/plan.ts";
import { createRun } from "../src/autonomous/create-run.ts";
import { bootstrapRun } from "../src/autonomous/bootstrap.ts";
import { parseTimingSummary as fpgaTimingSummary, parseUtilization as fpgaUtilization } from "../src/fpga/tool-output.ts";

const benchmarkDir = resolve(import.meta.dirname, "../examples/autonomous/led-pattern");
const evaluatorDir = join(benchmarkDir, "evaluator");
const fixtureDir = resolve(import.meta.dirname, "fixtures/autonomous/vivado-good");
const planFile = resolve(import.meta.dirname, "fixtures/autonomous/led-pattern-plan.json");
const plan = JSON.parse(readFileSync(planFile, "utf8")) as DesignPlan;
const icarus = spawnSync(resolveIcarus().iverilog, ["-V"], { encoding: "utf8" }).status === 0;
const temps: string[] = [];
afterEach(async () => { for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true }); });

const analysis = await analyzeBenchmark(benchmarkDir);
const spec = buildSpecFrom(plan, analysis);
const good = Object.fromEntries(["vivado.log", "post_synth_utilization.rpt", "route_status.rpt", "drc.rpt", "utilization.rpt", "timing_summary.rpt", "check_timing.rpt"].map(f => [f, readFileSync(join(fixtureDir, f), "utf8")]));
const bitHeader = "\u0000\tkcu116_led_pattern;UserID=0XFFFFFFFF;Version=2025.2\u0000b\u0000\u0013xcku5p-ffvb676-2-e\u0000c";
const summary = { schema: 1 as const, id: "b1", startedMs: 1_000, finishedMs: 9_000, elapsedSec: 8, exitCode: 0, timedOut: false, inputsHash: "H", outDir: ".build/b1", bit: ".build/b1/kcu116_led_pattern.bit", vivado: "vivado" };
const ok = (over: Partial<GateContext> = {}): GateContext => ({ spec, summary, reports: { ...good }, xdc: generateXdc(spec, analysis.target!), bit: { exists: true, size: 15_000_000, mtimeMs: 5_000, sha256: "aa", header: bitHeader }, currentInputsHash: "H", ...over });
const withReport = (name: string, f: (t: string) => string, over: Partial<GateContext> = {}) => ok({ reports: { ...good, [name]: f(good[name as keyof typeof good]!) }, ...over });
const gates = (ctx: GateContext) => Object.fromEntries((["synth", "impl", "timing", "bitstream"] as const).map(g => [g, evaluateGate(g, ctx)]));
const failing = (ctx: GateContext) => Object.entries(gates(ctx)).filter(([, v]) => !v.ok).map(([g]) => g);

describe("target constraints are a function of approved facts and the plan's top ports", () => {
	it("generates the facts' pins, standards and clock period, deterministically, with no exception", () => {
		const xdc = generateXdc(spec, analysis.target!);
		expect(generateXdc(buildSpecFrom(plan, analysis), analysis.target!)).toBe(xdc);
		expect(xdc).toContain("create_clock -period 3.333 -name board_clk [get_ports {clk_p}]");
		expect(xdc).toContain("set_property PACKAGE_PIN K22 [get_ports {clk_p}]");
		expect(xdc).toContain("set_property IOSTANDARD DIFF_SSTL12 [get_ports {clk_n}]");
		expect(xdc).toContain("set_property PACKAGE_PIN E11 [get_ports {leds[3]}]");
		expect(xdc).toContain("set_property IOSTANDARD LVCMOS33 [get_ports {reset_sw}]");
		expect(xdc).not.toMatch(/false_path|max_delay|clock_groups|disable_timing|input_delay|output_delay/);
		expect(checkXdc(xdc, spec)).toEqual({ ok: true, problems: [], notes: [] });
	});
	it("takes nothing from the evaluator or the example boards: no pin comes from outside the facts file", () => {
		expect([...spec.allowedPins].sort()).toEqual(Object.values(analysis.target!.pins).sort());
		expect(spec.ports.flatMap(p => p.pins).every(p => spec.allowedPins.includes(p))).toBe(true);
	});
	it("the build script is a pure function of the spec, caps threads at 2 and relaxes nothing", () => {
		const tcl = generateBuildTcl(spec);
		expect(generateBuildTcl(spec)).toBe(tcl);
		expect(tcl).toContain("set_param general.maxThreads 2");
		expect(tcl).toContain("synth_design -top kcu116_led_pattern -part xcku5p-ffvb676-2-e");
		for (const cmd of ["opt_design", "place_design", "route_design", "report_timing_summary -report_unconstrained", "check_timing -verbose", "report_drc", "report_utilization", "report_route_status", "write_bitstream -force $bitfile"]) expect(tcl).toContain(cmd);
		expect(tcl).toContain("read_verilog -sv [file join $root rtl/led_pattern.sv]");
		expect(tcl).not.toContain("sim/ibufds_model.sv");
		const mixed = generateBuildTcl({ ...spec, sources: ["rtl/core.sv", "rtl/legacy.v"] });
		expect(mixed).toContain("read_verilog -sv [file join $root rtl/core.sv]");
		expect(mixed).toContain("read_verilog [file join $root rtl/legacy.v]");
		expect(mixed).not.toContain("read_verilog -sv [file join $root rtl/legacy.v]");
		expect(tcl).not.toMatch(/set_false_path|set_msg_config|SEVERITY|-quiet/);
	});
});

describe("constraint checker negative controls", () => {
	const base = generateXdc(spec, analysis.target!);
	const problems = (xdc: string, s: BuildSpec = spec) => checkXdc(xdc, s).problems;
	it("rejects a missing clock constraint", () => {
		expect(problems(base.replace(/create_clock.*\n/, ""))).toEqual(["primary clock board_clk (clk_p/clk_n) has no create_clock; its period 3.333 ns comes from the facts."]);
	});
	it("rejects a relaxed or changed clock period and a clock the spec does not declare", () => {
		expect(problems(base.replace("-period 3.333", "-period 4.000"))[0]).toMatch(/clock board_clk is constrained to 4 ns but the approved facts say 3\.333 ns \(a relaxed period is never accepted\)/);
		expect(problems(base.replace("-period 3.333", "-period 3.000"))[0]).toMatch(/constrained to 3 ns but the approved facts say 3\.333 ns\.$/);
		expect(problems(base + "create_clock -period 10 -name extra [get_ports {reset_sw}]").join()).toMatch(/defines a clock the specification does not declare/);
	});
	it("rejects an invalid, swapped, duplicated or missing pin and an unknown port", () => {
		expect(problems(base.replace("K22", "Z99")).join("\n")).toMatch(/clk_p is placed on Z99 .* facts say K22[\s\S]*pin Z99 .* is not an approved board fact/);
		expect(problems(base.replace("C9", "D9")).join("\n")).toMatch(/leds\[0\] is placed on D9 .* facts say C9[\s\S]*pin D9 is used by leds\[0\] and leds\[1\]/);
		expect(problems(base.replace(/set_property PACKAGE_PIN G11.*\n/, ""))).toEqual(["port reset_sw has no PACKAGE_PIN (facts say G11)."]);
		expect(problems(base + "set_property PACKAGE_PIN A1 [get_ports {nope}]\n")[0]).toMatch(/names port nope, which the top module/);
	});
	it("rejects a missing or wrong I/O standard", () => {
		expect(problems(base.replace("set_property IOSTANDARD LVCMOS33 [get_ports {leds[2]}]\n", ""))).toEqual(["port leds[2] has no IOSTANDARD (facts say LVCMOS33)."]);
		expect(problems(base.replace("DIFF_SSTL12 [get_ports {clk_n}]", "LVDS [get_ports {clk_n}]"))[0]).toMatch(/clk_n uses IOSTANDARD LVDS .* facts say DIFF_SSTL12/);
	});
	it("rejects exceptions and suppressions unless the plan declares them with a reason", () => {
		for (const line of ["set_false_path -from [get_ports reset_sw]", "set_max_delay 10 -from [get_ports reset_sw]", "set_clock_groups -asynchronous -group {board_clk}", "set_disable_timing [get_cells x]", "set_input_delay 1 -clock board_clk [get_ports reset_sw]", "set_property SEVERITY {Warning} [get_drc_checks NSTD-1]", "set_msg_config -id {Vivado 12-1387} -suppress", "set_property CLOCK_DEDICATED_ROUTE FALSE [get_nets clk]"]) {
			const p = problems(base + line + "\n");
			expect(p.length, line).toBe(1);
			expect(p[0], line).toMatch(/is not allowed: the harness never invents or relaxes timing, and the plan declares no/);
		}
		const declared = { ...spec, declaredExceptions: [{ command: "set_false_path", reason: "reset_sw is a human switch" }] };
		const v = checkXdc(base + "set_false_path -from [get_ports reset_sw]\n", declared);
		expect(v.ok).toBe(true);
		expect(v.notes[0]).toMatch(/set_false_path is declared in the plan \(reset_sw is a human switch\)/);
		expect(checkXdc(base + "set_false_path -from [get_ports reset_sw]\n", { ...spec, declaredExceptions: [{ command: "set_false_path", reason: "  " }] }).ok).toBe(false);
	});
	it("understands -dict, wildcards, line continuations, comments and semicolons", () => {
		const xdc = [
			"# comment", "create_clock -period 3.333 -name board_clk [get_ports clk_p]; # trailing",
			"set_property -dict {PACKAGE_PIN K23 IOSTANDARD DIFF_SSTL12} [get_ports clk_n]",
			"set_property -dict {PACKAGE_PIN K22 IOSTANDARD DIFF_SSTL12} [get_ports clk_p]",
			"set_property -dict {PACKAGE_PIN G11 IOSTANDARD LVCMOS33} [get_ports reset_sw]",
			"set_property IOSTANDARD LVCMOS33 [get_ports {leds[*]}]",
			"set_property PACKAGE_PIN C9 [get_ports {leds[0]}]; set_property PACKAGE_PIN D9 [get_ports {leds[1]}]",
			"set_property PACKAGE_PIN E10 \\", "   [get_ports {leds[2]}]", "set_property PACKAGE_PIN E11 [get_ports {leds[3]}]",
		].join("\n");
		expect(checkXdc(xdc, spec)).toMatchObject({ ok: true, problems: [] });
	});
	it("a commented-out constraint does not count", () => {
		expect(problems(base.replace("create_clock", "# create_clock"))[0]).toMatch(/no create_clock/);
	});
});

describe("implementation gates: the good build passes (captured real Vivado 2025.2 reports)", () => {
	it("passes all four gates and records what it measured", () => {
		const g = gates(ok());
		for (const [name, v] of Object.entries(g)) expect(v.ok, `${name}: ${v.problems.join(" | ")}`).toBe(true);
		expect(g.timing!.details).toMatchObject({ timing: { wns: 1.895, whs: 0.066 } });
		expect(g.impl!.details).toMatchObject({ utilization: { lut: 11, ff: 32 }, route: { unrouted: 0, routingErrors: 0 } });
		expect(g.timing!.notes.join("\n")).toMatch(/reset_sw untimed by specification/);
		expect(g.bitstream!.notes[0]).toMatch(/15000000 bytes/);
	});
	it("parsers read the real report formats", () => {
		expect(parseTimingSummary(good["timing_summary.rpt"]!)).toMatchObject({ wns: 1.895, tns: 0, whs: 0.066, ths: 0, wpws: 1.391, allMet: true, clocks: [{ name: "board_clk", periodNs: 3.333 }] });
		expect(parseRouteStatus(good["route_status.rpt"]!)).toEqual({ unrouted: 0, routingErrors: 0, fullyRouted: true });
		expect(parseDrc(good["drc.rpt"]!)).toEqual({ errors: [], criticalWarnings: [], warnings: 0 });
		expect(parseCheckTiming(good["check_timing.rpt"]!).counts).toMatchObject({ no_clock: 0, no_input_delay: 1, no_output_delay: 4 });
		expect(parseAbLog(good["vivado.log"]!)).toMatchObject({ part: "xcku5p-ffvb676-2-e", flow: "ok", result: { wns: 1.895, whs: 0.066, unrouted: 0 } });
	});
	it("agrees with the existing src/fpga parsers on the same text", () => {
		expect(parseUtilization(good["utilization.rpt"]!)).toEqual({ lut: 11, ff: 32 });
		expect(fpgaUtilization(good["utilization.rpt"]!)).toEqual(parseUtilization(good["utilization.rpt"]!));
		expect(fpgaTimingSummary(good["timing_summary.rpt"]!)?.worstSlackNs).toBe(parseTimingSummary(good["timing_summary.rpt"]!).wns);
	});
});

describe("implementation gates: negative controls on captured report text (no Vivado)", () => {
	it("missing clock constraint: synth rejects the XDC, timing rejects the unconstrained clock", () => {
		const noClockXdc = generateXdc(spec, analysis.target!).replace(/create_clock.*\n/, "");
		const ctx = withReport("check_timing.rpt", t => t.replace(/(4\. checking unconstrained_internal_endpoints) \(0\)/g, "$1 (7)").replace(/1\. checking no_clock \(0\)/g, "1. checking no_clock (12)"), { xdc: noClockXdc });
		ctx.reports["timing_summary.rpt"] = good["timing_summary.rpt"]!.replace(/board_clk\s+\{0\.000 1\.666\}\s+3\.333\s+300\.030/, "");
		const g = gates(ctx);
		expect(g.synth!.problems[0]).toMatch(/constraints: primary clock board_clk .* has no create_clock/);
		expect(g.timing!.problems.join("\n")).toMatch(/primary clock board_clk .* has no create_clock/);
		expect(g.timing!.problems.join("\n")).toMatch(/check_timing no_clock: 12 violation\(s\)/);
		expect(g.timing!.problems.join("\n")).toMatch(/required clock board_clk \(3\.333 ns\) is not in the timing report's clock summary: it is unconstrained/);
		expect(g.timing!.problems.join("\n")).toMatch(/check_timing unconstrained_internal_endpoints: 7 violation\(s\)/);
	});
	it("invalid pin: synth names the port and the fact; a critical warning that a constraint did not apply also fails", () => {
		const bad = ok({ xdc: generateXdc(spec, analysis.target!).replace("set_property PACKAGE_PIN C9", "set_property PACKAGE_PIN ZZ99") });
		expect(evaluateGate("synth", bad).problems.join("\n")).toMatch(/leds\[0\] is placed on ZZ99 .* facts say C9/);
		const warned = withReport("vivado.log", t => t.replace("AB_STAGE synth begin", "CRITICAL WARNING: [Vivado 12-1387] No valid object(s) found for set_property PACKAGE_PIN C9 [get_ports leds[9]].\nAB_STAGE synth begin"));
		expect(evaluateGate("synth", warned).problems.join("\n")).toMatch(/constraint or synthesis critical warning: CRITICAL WARNING: \[Vivado 12-1387\]/);
	});
	it("failing timing: negative setup, hold or pulse width slack fails the timing gate and no other", () => {
		const setup = withReport("timing_summary.rpt", t => t.replace(/ 1\.895 /, " -0.512 ").replace("All user specified timing constraints are met.", "Timing constraints are not met."));
		const r = evaluateGate("timing", setup);
		expect(r.ok).toBe(false);
		expect(r.problems.join("\n")).toMatch(/setup timing fails: WNS -0\.512 ns/);
		expect(r.problems.join("\n")).toMatch(/the report states timing constraints are not met/);
		expect(r.problems.join("\n")).toMatch(/inconsistent evidence: the build script reported WNS 1\.895 ns but the report says -0\.512 ns/);
		expect(failing(setup)).toEqual(["timing"]);
		expect(evaluateGate("timing", withReport("timing_summary.rpt", t => t.replace(/ 0\.066 /, " -0.120 "))).problems.join()).toMatch(/hold timing fails: WHS -0\.12 ns/);
		expect(evaluateGate("timing", withReport("timing_summary.rpt", t => t.replace(/ 1\.391/, " -0.250"))).problems.join()).toMatch(/pulse width fails: WPWS -0\.25 ns/);
	});
	it("a relaxed clock in the timing report fails even when the XDC text is clean", () => {
		const r = evaluateGate("timing", withReport("timing_summary.rpt", t => t.replace("3.333           300.030", "5.000           200.000")));
		expect(r.problems.join()).toMatch(/clock board_clk was timed at 5 ns but the approved period is 3\.333 ns/);
	});
	it("failed bitstream write: stage failed, no artifact", () => {
		const log = good["vivado.log"]!.replace("AB_STAGE bitstream ok\nAB_FLOW ok", "AB_STAGE bitstream failed\nAB_ERROR bitstream: DRC failed: 1 error\nAB_FLOW failed") + "\nERROR: [DRC 23-20] Rule violation (NSTD-1) Unspecified I/O Standard";
		const r = evaluateGate("bitstream", ok({ reports: { ...good, "vivado.log": log }, bit: { exists: false } }));
		expect(r.ok).toBe(false);
		expect(r.problems.join("\n")).toMatch(/stage bitstream failed: bitstream: DRC failed: 1 error/);
		expect(r.problems.join("\n")).toMatch(/the build flow did not finish \(failed\)/);
		expect(r.problems.join("\n")).toMatch(/is not a fresh artifact of this build: artifact_missing/);
		expect(r.problems.join("\n")).toMatch(/ERROR: \[DRC 23-20\]/);
	});
	it("stale bitstream: older than the build, changed sources, byte-identical to an earlier artifact, empty, failed build", () => {
		expect(evaluateGate("bitstream", ok({ bit: { exists: true, size: 10, mtimeMs: 500, sha256: "aa", header: bitHeader } })).problems.join()).toMatch(/older_than_build/);
		const changed = gates(ok({ currentInputsHash: "H2" }));
		for (const g of ["synth", "impl", "timing", "bitstream"]) expect(changed[g]!.problems[0], g).toMatch(/stale build: the sources, constraints or build script changed since build b1/);
		expect(evaluateGate("bitstream", ok({ knownOldHashes: ["aa"] })).problems.join()).toMatch(/matches_prior_artifact/);
		expect(evaluateGate("bitstream", ok({ bit: { exists: true, size: 0, mtimeMs: 5_000, sha256: "e3", header: "" } })).problems.join()).toMatch(/artifact_empty/);
		expect(evaluateGate("bitstream", ok({ summary: { ...summary, exitCode: 1 } })).problems.join()).toMatch(/build_failed/);
		expect(evaluateGate("bitstream", ok({ summary: { ...summary, timedOut: true } })).problems.join()).toMatch(/the build timed out/);
	});
	it("no build at all: every gate fails with the reason", () => {
		for (const [g, v] of Object.entries(gates(ok({ summary: undefined })))) expect(v.problems[0], g).toMatch(/no build output exists/);
	});
	it("unrouted nets and routing errors fail impl", () => {
		const r = evaluateGate("impl", withReport("route_status.rpt", t => t.replace(/fully routed nets\.+ :\s+56/, "fully routed nets............. :          53")));
		expect(r.problems).toEqual(["routing is incomplete: 3 unrouted net(s)."]);
		expect(evaluateGate("impl", withReport("route_status.rpt", t => t.replace(/routing errors\.+ :\s+0/, "routing errors.......... :           2"))).problems).toEqual(["routing has errors: 2 net(s) with routing errors."]);
		expect(evaluateGate("impl", withReport("vivado.log", t => t.replace("AB_RESULT unrouted=0", "AB_RESULT unrouted=4"))).problems).toEqual(["the build script counted 4 unrouted net(s)."]);
		expect(evaluateGate("impl", withReport("route_status.rpt", () => "garbage")).problems[0]).toMatch(/no net counts/);
	});
	it("a DRC error or critical warning fails impl, and so does a critical warning logged after synthesis", () => {
		const row = (rule: string, sev: string) => `| ${rule} | ${sev} | Some rule description | 2 |`;
		const add = (r: string) => (t: string) => t.replace("+------+----------+-------------+--------+\n+------+----------+-------------+--------+", `+------+----------+-------------+--------+\n${r}\n+------+----------+-------------+--------+`);
		const err = evaluateGate("impl", withReport("drc.rpt", add(row("NSTD-1", "Error"))));
		expect(err.problems).toEqual(["DRC error NSTD-1: Some rule description (2)"]);
		const crit = evaluateGate("impl", withReport("drc.rpt", add(row("PDRC-153", "Critical Warning"))));
		// Strengthened in E5 review: a DRC critical warning is a problem, never a note (plan A5: DRC severity is not downgraded).
		expect(crit.ok).toBe(false);
		expect(crit.problems.join()).toMatch(/DRC critical warning PDRC-153/);
	});
	it("a CRITICAL WARNING logged after synthesis (place, route, write_bitstream) fails impl", () => {
		const late = withReport("vivado.log", t => t.replace("AB_STAGE route begin", "CRITICAL WARNING: [Timing 38-282] The design failed to meet the timing requirements.\nAB_STAGE route begin"));
		const r = evaluateGate("impl", late);
		expect(r.ok).toBe(false);
		expect(r.problems.join("\n")).toMatch(/critical warning after synthesis: CRITICAL WARNING: \[Timing 38-282\]/);
	});
	it("unconstrained paths: registers with no clock, internal endpoints, and ports the spec does not declare untimed", () => {
		const t = (cat: string, n: number) => withReport("check_timing.rpt", x => x.replace(new RegExp(`(checking ${cat}) \\(0\\)`, "g"), `$1 (${n})`));
		for (const cat of ["no_clock", "unconstrained_internal_endpoints", "multiple_clock", "generated_clocks", "loops", "partial_input_delay"]) expect(evaluateGate("timing", t(cat, 3)).problems.join(), cat).toMatch(new RegExp(`check_timing ${cat}: 3 violation`));
		const strict = ok({ spec: { ...spec, ioUntimed: ["leds"] } });
		expect(evaluateGate("timing", strict).problems).toEqual(["check_timing no_input_delay: reset_sw has no I/O delay and the specification does not declare these ports untimed."]);
	});
	it("wrong part: the synthesis report, the utilization report, the build log and the bitstream header must all name the approved part", () => {
		expect(evaluateGate("synth", withReport("post_synth_utilization.rpt", t => t.replace("xcku5p-ffvb676-2-e", "xcku5p-ffvb676-1-e"))).problems).toEqual(["wrong part: the synthesis report says xcku5p-ffvb676-1-e, the approved target is xcku5p-ffvb676-2-e."]);
		expect(evaluateGate("impl", withReport("utilization.rpt", t => t.replace("xcku5p-ffvb676-2-e", "xczu7ev-ffvc1156-2-e"))).problems[0]).toMatch(/wrong part: the utilization report says xczu7ev/);
		expect(evaluateGate("synth", withReport("vivado.log", t => t.replace("AB_PART xcku5p-ffvb676-2-e", "AB_PART xc7a35t"))).problems[0]).toMatch(/the build script reported xc7a35t/);
		expect(evaluateGate("bitstream", ok({ bit: { exists: true, size: 9, mtimeMs: 5_000, sha256: "bb", header: bitHeader.replace("xcku5p-ffvb676-2-e", "xc7a35tcpg236-1") } })).problems[0]).toMatch(/the bitstream header says xc7a35tcpg236-1/);
	});
	it("missing reports fail, they are never treated as clean", () => {
		for (const [gate, name] of [["synth", "post_synth_utilization.rpt"], ["impl", "drc.rpt"], ["impl", "route_status.rpt"], ["timing", "check_timing.rpt"], ["timing", "timing_summary.rpt"], ["bitstream", "vivado.log"]] as const) {
			const reports = { ...good } as Record<string, string | undefined>;
			delete reports[name];
			expect(evaluateGate(gate, ok({ reports })).problems.join(), `${gate} ${name}`).toContain(`missing report ${name}`);
		}
	});
	it("resource limits come from the requirement limits and the plan budget", () => {
		const over = withReport("utilization.rpt", t => t.replace("| CLB LUTs                |   11 |", "| CLB LUTs                |  500 |"));
		expect(evaluateGate("impl", over).problems).toEqual(["resource LUT 500 exceeds the plan budget 66."]);
		const limited = ok({ spec: { ...spec, resourceLimits: { ff: 16 } } });
		expect(evaluateGate("impl", limited).problems).toEqual(["resource FF 32 exceeds the requirement limit 16."]);
	});
	it("a build that stopped before a stage cannot pass the gates after it", () => {
		const cut = withReport("vivado.log", t => t.split("\n").slice(0, t.split("\n").findIndex(l => l === "AB_STAGE route begin") + 1).join("\n") + "\nAB_STAGE route failed\nAB_ERROR route: 5 nets could not be routed\nAB_FLOW failed");
		const reports = { ...cut.reports }; delete reports["route_status.rpt"]; delete reports["timing_summary.rpt"]; delete reports["check_timing.rpt"];
		const r = gates({ ...cut, reports, bit: { exists: false } });
		expect(r.synth!.ok).toBe(true);
		expect(r.impl!.problems.join()).toMatch(/stage route failed: route: 5 nets could not be routed/);
		for (const g of ["impl", "timing", "bitstream"]) expect(r[g]!.ok, g).toBe(false);
	});
});

describe("REL2-V: an empty parse is not a clean report", () => {
	it("empty or truncated drc.rpt is unverified, a recognized empty table is clean, a blocking violation fails", () => {
		expect(parseDrc("").unverified).toMatch(/no violation table/);
		const truncated = good["drc.rpt"]!.slice(0, good["drc.rpt"]!.indexOf("| Rule"));
		expect(parseDrc(truncated).unverified).toMatch(/no violation table/);
		const cut = good["drc.rpt"]!.replace(/\n\n2\. REPORT DETAILS\r?\n-+[\s\S]*$/, "");
		expect(parseDrc(cut).unverified).toMatch(/truncated/);
		expect(parseDrc(good["drc.rpt"]!).unverified).toBeUndefined();
		const r = evaluateGate("impl", withReport("drc.rpt", () => truncated));
		expect(r.ok).toBe(false);
		expect(r.problems.join()).toMatch(/DRC report is unverified: no violation table/);
		expect(evaluateGate("impl", withReport("drc.rpt", () => "")).problems.join()).toMatch(/DRC report is unverified/);
		expect(evaluateGate("impl", ok()).problems).toEqual([]);
	});
	it("a declared BRAM or DSP ceiling with no utilization row is unverified; zero and exceeded are judged", () => {
		const lim = (dsp: number, util = good["utilization.rpt"]!) => ok({ spec: { ...spec, resourceLimits: { dsp } }, reports: { ...good, "utilization.rpt": util } });
		expect(evaluateGate("impl", lim(4)).problems.join()).toMatch(/utilization report has no DSP row, so the requirement limit cannot be verified/);
		const row = (n: number) => good["utilization.rpt"]!.replace(/(\| CLB Registers[^\n]*\n)/, `$1| DSPs | ${n} | 0 | 0 | 1824 | 0.00 |\n`);
		expect(evaluateGate("impl", lim(4, row(0))).problems.join()).not.toMatch(/DSP/);
		expect(evaluateGate("impl", lim(4, row(9))).problems.join()).toMatch(/resource DSP 9 exceeds/);
	});
});

describe("freshness agrees with the A0 rule", () => {
	it("artifactFresh and checkArtifactFresh give the same reasons for the same cases", async () => {
		const dir = await mkdtemp(join(tmpdir(), "fresh-")); temps.push(dir);
		const file = join(dir, "x.bit");
		await writeFile(file, "bits");
		await utimes(file, new Date(5_000), new Date(5_000));
		const hash = sha256("bits");
		const cases = [
			{ exitCode: 0, rev: "r", cur: "r", startedMs: 1_000, old: [] as string[] },
			{ exitCode: 1, rev: "r", cur: "r", startedMs: 1_000, old: [] as string[] },
			{ exitCode: 0, rev: "r", cur: "s", startedMs: 1_000, old: [] as string[] },
			{ exitCode: 0, rev: "r", cur: "r", startedMs: 9_000, old: [] as string[] },
			{ exitCode: 0, rev: "r", cur: "r", startedMs: 1_000, old: [hash] },
		];
		for (const c of cases) {
			const a = await checkArtifactFresh(file, { gate: "bitstream", revision: c.rev, exitCode: c.exitCode, startedMs: c.startedMs }, c.cur, c.old);
			const b = artifactFresh({ exists: true, size: 4, mtimeMs: 5_000, sha256: hash }, { exitCode: c.exitCode, inputsHash: c.rev, startedMs: c.startedMs }, c.cur, c.old);
			expect(b, JSON.stringify(c)).toEqual(a);
		}
		expect((await checkArtifactFresh(join(dir, "none.bit"), { gate: "b", revision: "r", exitCode: 0, startedMs: 0 }, "r")).reasons).toEqual(artifactFresh({ exists: false }, { exitCode: 0, inputsHash: "r", startedMs: 0 }, "r").reasons);
	});
	it("the inputs hash binds sources, constraints and script", () => {
		const f = (c: string) => inputsHash([{ path: "rtl/a.sv", content: c }, { path: "constraints/target.xdc", content: "x" }]);
		expect(f("a")).toBe(f("a"));
		expect(f("a")).not.toBe(f("b"));
	});
});

const exec = (ws: string, gate: string) => spawnSync(process.execPath, ["checks/impl_gate.mjs", gate], { cwd: ws, encoding: "utf8" });
async function frozenRun() {
	const dir = await mkdtemp(join(tmpdir(), "auto-impl-")); temps.push(dir);
	const runDir = join(dir, "run");
	await createRun({ benchmarkDir, outDir: runDir, tools: { node: "t", iverilog: "t", vivado: "t" }, now: new Date("2026-01-01T00:00:00Z") });
	expect((await bootstrapRun({ runDir, planFile })).status).toBe("bootstrapped");
	return { dir, runDir, ws: join(runDir, "workspace") };
}
const manifestOf = async (runDir: string) => JSON.parse(await readFile(join(runDir, "manifest.json"), "utf8")) as CleanStartManifest;
const scripted = { sim_core: join(evaluatorDir, "reference-checker/sim_core_tb.sv") };

describe.skipIf(!icarus)("installing the build gates", () => {
	it("requires the A3 freeze, then replaces the four placeholders and extends the freeze", async () => {
		const { runDir, ws } = await frozenRun();
		const early = await installBuild({ runDir });
		expect(early.status).toBe("blocked");
		expect(early.message).toMatch(/A3 checks are not frozen/);
		expect((await installChecks({ runDir, evaluatorDir, checkerFiles: scripted })).status).toBe("frozen");
		const r = await installBuild({ runDir });
		expect(r.status, `${r.message} ${r.problems.join()}`).toBe("installed");
		expect(r.replaced.map(x => x.to)).toEqual(["synth", "impl", "timing", "bitstream"].map(g => `node checks/impl_gate.mjs ${g}`));
		const project = JSON.parse(await readFile(join(ws, "project.json"), "utf8"));
		expect(project.commands.bitstream.run).toBe("node checks/impl_gate.mjs bitstream");
		expect(project.commands.synth.seconds).toBeGreaterThanOrEqual(1800);
		const workflow = JSON.parse(await readFile(join(ws, "workflow.json"), "utf8"));
		expect(workflow.protect).toEqual(expect.arrayContaining(["checks/", "constraints/"]));
		expect(workflow.steps.find((s: { id: string }) => s.id === "synth").timeoutSec).toBeGreaterThanOrEqual(1800);
		const m = await manifestOf(runDir);
		expect(m.scaffold!.placeholders).toEqual([]);
		expect(m.scaffold!.files.find(f => f.path === "constraints/target.xdc")).toMatchObject({ provenance: "harness", role: "constraints" });
		expect(m.scaffold!.checks!.build).toMatchObject({ gates: ["synth", "impl", "timing", "bitstream"], part: "xcku5p-ffvb676-2-e", xdc: { path: "constraints/target.xdc", provenance: "harness" } });
		for (const p of ["constraints/target.xdc", "checks/build.json", "checks/build.tcl", "checks/impl_gate.mjs"]) expect(m.scaffold!.checks!.files.map(f => f.path)).toContain(p);
		expect((await verifyFreeze(ws, m)).problems).toEqual([]);
		expect((await validateScaffolded(ws, m)).violations).toEqual([]);
		expect(await readFile(join(ws, "constraints/target.xdc"), "utf8")).toBe(generateXdc(spec, analysis.target!));
		// A second install is refused, and editing the XDC, the Tcl or the driver breaks the freeze.
		expect((await installBuild({ runDir })).message).toMatch(/already installed/);
		const xdc = join(ws, "constraints/target.xdc");
		const original = await readFile(xdc, "utf8");
		await writeFile(xdc, original.replace("3.333", "4.000"));
		expect((await verifyFreeze(ws, m)).problems).toEqual(["constraints/target.xdc changed since the freeze."]);
		await writeFile(xdc, original);
		await writeFile(join(ws, "checks/build.tcl"), (await readFile(join(ws, "checks/build.tcl"), "utf8")).replace("maxThreads 2", "maxThreads 8"));
		expect((await verifyFreeze(ws, m)).problems).toEqual(["checks/build.tcl changed since the freeze."]);
	}, 180_000);

	it("rejects a model-authored XDC with a relaxed clock and writes nothing", async () => {
		const bad = generateXdc(spec, analysis.target!).replace("-period 3.333", "-period 6.000") + "set_false_path -from [get_ports reset_sw]\n";
		const { runDir, ws } = await frozenRun();
		expect((await installChecks({ runDir, evaluatorDir, checkerFiles: scripted })).status).toBe("frozen");
		// The XDC author step runs after the checks freeze; the harness only judges what it wrote.
		await mkdir(join(ws, "constraints"), { recursive: true });
		await writeFile(join(ws, "constraints/target.xdc"), bad);
		const before = await manifestOf(runDir);
		const r = await installBuild({ runDir });
		expect(r.status).toBe("rejected");
		expect(r.problems.join("\n")).toMatch(/set_false_path[\s\S]*constrained to 6 ns but the approved facts say 3\.333 ns/);
		expect(await manifestOf(runDir)).toEqual(before);
		expect(JSON.parse(await readFile(join(ws, "project.json"), "utf8")).commands.synth.run).toContain("pending");
	}, 120_000);

	it("accepts a clean model-authored XDC and labels it model, with the same checker", async () => {
		const { runDir, ws } = await frozenRun();
		await installChecks({ runDir, evaluatorDir, checkerFiles: scripted });
		await mkdir(join(ws, "constraints"), { recursive: true });
		await writeFile(join(ws, "constraints/target.xdc"), generateXdc(spec, analysis.target!) + "# written by the model\n");
		const r = await installBuild({ runDir });
		expect(r.status, r.problems.join()).toBe("installed");
		const m = await manifestOf(runDir);
		expect(m.scaffold!.checks!.build!.xdc.provenance).toBe("model");
		expect(await readFile(join(ws, "constraints/target.xdc"), "utf8")).toContain("written by the model");
	}, 120_000);

	it("the installed driver judges staged build output end to end: passes, then rejects stale sources and a tampered XDC; synth refuses to start Vivado on bad constraints", async () => {
		const { runDir, ws } = await frozenRun();
		await installChecks({ runDir, evaluatorDir, checkerFiles: scripted });
		expect((await installBuild({ runDir })).status).toBe("installed");
		const installed = JSON.parse(await readFile(join(ws, "checks/build.json"), "utf8")) as BuildSpec;
		// No build yet: the later gates fail with the reason.
		const none = exec(ws, "impl");
		expect(none.status).toBe(1);
		expect(none.stdout).toMatch(/no build output exists/);
		// Stage the captured real reports as if Vivado had produced them for the current sources.
		for (const f of installed.sources) { await mkdir(join(ws, "rtl"), { recursive: true }); await writeFile(join(ws, f), `// ${f}\n`); }
		const out = join(ws, ".build/b100");
		await mkdir(out, { recursive: true });
		for (const [n, t] of Object.entries(good)) await writeFile(join(out, n), t);
		const startedMs = Date.now() - 5_000;
		await writeFile(join(out, "kcu116_led_pattern.bit"), Buffer.concat([Buffer.from(bitHeader, "latin1"), Buffer.alloc(2048, 1)]));
		await writeFile(join(out, "summary.json"), JSON.stringify({ ...summary, id: "b100", startedMs, inputsHash: currentInputs(installed, ws), outDir: ".build/b100", bit: ".build/b100/kcu116_led_pattern.bit" }));
		await writeFile(join(ws, ".build/latest.json"), JSON.stringify({ id: "b100" }));
		for (const g of ["synth", "impl", "timing", "bitstream"]) { const r = exec(ws, g); expect(r.status, `${g}: ${r.stdout}${r.stderr}`).toBe(0); expect(r.stdout).toMatch(new RegExp(`IMPL_GATE ok gate=${g} build=b100`)); }
		// Changed source: every later gate refuses the old build.
		await writeFile(join(ws, installed.sources[0]!), "// edited\n");
		for (const g of ["impl", "timing", "bitstream"]) { const r = exec(ws, g); expect(r.status).toBe(1); expect(r.stdout).toMatch(/stale build/); }
		// A tampered XDC: synth is refused before Vivado starts, naming the constraint problem.
		await writeFile(join(ws, "constraints/target.xdc"), (await readFile(join(ws, "constraints/target.xdc"), "utf8")).replace("-period 3.333", "-period 9.000"));
		const s = exec(ws, "synth");
		expect(s.status).toBe(1);
		expect(s.stdout).toMatch(/constraints: line \d+: clock board_clk is constrained to 9 ns/);
		expect(s.stdout).toMatch(/Vivado was not started because the constraints failed the check/);
		expect(s.stdout).not.toMatch(/BUILD b/);
		expect((await verifyFreeze(ws, await manifestOf(runDir))).problems).toEqual(["constraints/target.xdc changed since the freeze."]);
	}, 180_000);
});
