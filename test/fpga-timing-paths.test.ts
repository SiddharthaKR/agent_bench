import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkTimingReport,
	compareTimingSnapshots,
	formatTimingComparison,
	parseTimingPathsJson,
} from "../src/fpga/timing-paths.ts";

describe("timing-paths (F1)", () => {
	const baselineJson = JSON.stringify({
		part: "xczu28dr-ffvg1517-2-e",
		constraints: "constraints/top.xdc",
		stage: "impl_1",
		setup: [
			{ slack: 0.12, start: "u_rx/reg_a/C", end: "u_rx/reg_b/D", startClock: "clk_adc", endClock: "clk_adc" },
			{ slack: -0.05, start: "u_dsp/mult/CLK", end: "u_dsp/acc/D", startClock: "clk_dsp", endClock: "clk_dsp" },
		],
		hold: [
			{ slack: 0.04, start: "u_io/in_q/C", end: "u_io/sync_q/D", startClock: "clk_io", endClock: "clk_sys" },
		],
		unconstrained: [],
	});

	it("parses timing_paths.json and normalizes clockPair", () => {
		const snap = parseTimingPathsJson(baselineJson);
		expect(snap.part).toBe("xczu28dr-ffvg1517-2-e");
		expect(snap.setup).toHaveLength(2);
		expect(snap.setup[0]!.clockPair).toBe("clk_adc -> clk_adc");
		expect(snap.hold[0]!.clockPair).toBe("clk_io -> clk_sys");
		expect(snap.unconstrained).toEqual([]);
	});

	it("identifies worse, new, and unconstrained paths separately", () => {
		const baseline = parseTimingPathsJson(baselineJson);
		const current = parseTimingPathsJson(JSON.stringify({
			part: "xczu28dr-ffvg1517-2-e",
			constraints: "constraints/top.xdc",
			stage: "impl_1",
			setup: [
				{ slack: 0.15, start: "u_rx/reg_a/C", end: "u_rx/reg_b/D", startClock: "clk_adc", endClock: "clk_adc" },
				{ slack: -0.42, start: "u_dsp/mult/CLK", end: "u_dsp/acc/D", startClock: "clk_dsp", endClock: "clk_dsp" },
				{ slack: -0.18, start: "u_fifo/wr_ptr/C", end: "u_fifo/rd_sync/D", startClock: "clk_adc", endClock: "clk_sys" },
			],
			hold: [
				{ slack: -0.03, start: "u_io/in_q/C", end: "u_io/sync_q/D", startClock: "clk_io", endClock: "clk_sys" },
			],
			unconstrained: [
				{ slack: null, start: "u_dbg/probe/C", end: "led_out", startClock: "clk_sys", endClock: "unconstrained" },
			],
		}));

		const comp = compareTimingSnapshots(current, baseline);
		expect(comp.compatible).toBe(true);
		expect(comp.worse).toHaveLength(2);
		expect(comp.worse[0]!.path.start).toBe("u_dsp/mult/CLK");
		expect(comp.worse[0]!.prevSlack).toBe(-0.05);
		expect(comp.worse[0]!.delta).toBeCloseTo(-0.37, 5);
		expect(comp.worse[1]!.kind).toBe("hold");
		expect(comp.newPaths).toHaveLength(1);
		expect(comp.newPaths[0]!.path.clockPair).toBe("clk_adc -> clk_sys");
		expect(comp.unconstrained).toHaveLength(1);

		const text = formatTimingComparison(comp, current);
		expect(text).toContain("Worse paths:");
		expect(text).toContain("u_dsp/mult/CLK -> u_dsp/acc/D");
		expect(text).toContain("clk_dsp -> clk_dsp");
		expect(text).toContain("New paths:");
		expect(text).toContain("u_fifo/wr_ptr/C -> u_fifo/rd_sync/D");
		expect(text).toContain("Unconstrained paths:");
		expect(text).toContain("u_dbg/probe/C -> led_out");
	});

	it("flags incompatible baseline when part, constraints, or stage differ", () => {
		const baseline = parseTimingPathsJson(baselineJson);
		const current = parseTimingPathsJson(JSON.stringify({
			part: "xczu28dr-ffvg1517-2-e",
			constraints: "constraints/other.xdc",
			stage: "synth_1",
			setup: [{ slack: -0.2, start: "a", end: "b", startClock: "c1", endClock: "c2" }],
			hold: [],
			unconstrained: [],
		}));
		const comp = compareTimingSnapshots(current, baseline);
		expect(comp.compatible).toBe(false);
		expect(comp.mismatchReason).toContain("constraints");
		expect(comp.mismatchReason).toContain("stage");
	});

	it("checks workspace timing_paths.json against saved baseline", async () => {
		const ws = await mkdtemp(join(tmpdir(), "fpga-timing-"));
		try {
			await mkdir(join(ws, "reports"), { recursive: true });
			await writeFile(join(ws, "reports", "timing_paths.baseline.json"), baselineJson, "utf8");
			await writeFile(join(ws, "reports", "timing_paths.json"), JSON.stringify({
				part: "xczu28dr-ffvg1517-2-e",
				constraints: "constraints/top.xdc",
				stage: "impl_1",
				setup: [{ slack: -0.35, start: "u_dsp/mult/CLK", end: "u_dsp/acc/D", startClock: "clk_dsp", endClock: "clk_dsp" }],
				hold: [{ slack: 0.05, start: "u_io/in_q/C", end: "u_io/sync_q/D", startClock: "clk_io", endClock: "clk_sys" }],
				unconstrained: [],
			}), "utf8");
			const res = await checkTimingReport(ws);
			expect(res.ok).toBe(false);
			expect(res.text).toContain("Worse paths:");
			expect(res.text).toContain("-0.35");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});

/** A Vivado report_timing_summary "Design Timing Summary" table, as Vivado writes it. */
function summaryRpt(wns: string, whs: string, extra = ""): string {
	return [
		"Copyright 1986-2022 Xilinx, Inc. All Rights Reserved.",
		"| Tool Version : Vivado v.2025.2",
		"| Design       : top",
		"| Device       : xczu28dr-ffvg1517",
		"",
		extra,
		"------------------------------------------------------------------------------------------------",
		"| Design Timing Summary",
		"| ---------------------",
		"------------------------------------------------------------------------------------------------",
		"",
		"    WNS(ns)      TNS(ns)  TNS Failing Endpoints  TNS Total Endpoints      WHS(ns)      THS(ns)  THS Failing Endpoints  THS Total Endpoints     WPWS(ns)     TPWS(ns)  TPWS Failing Endpoints  TPWS Total Endpoints  ",
		"    -------      -------  ---------------------  -------------------      -------      -------  ---------------------  -------------------     --------     --------  ----------------------  --------------------  ",
		`  ${wns.padStart(9)}        0.000                      0                  123  ${whs.padStart(11)}        0.000                      0                  123        3.500        0.000                       0                    60  `,
		"",
	].join("\n");
}
const path = (slack: unknown, start = "u_a/q_reg/C", end = "u_b/d_reg/D") => ({ slack, start, end, startClock: "clk", endClock: "clk" });

describe("REL2-QA11 timing evidence must be complete to pass", () => {
	async function check(files: Record<string, string>) {
		const ws = await mkdtemp(join(tmpdir(), "qa11-timing-"));
		try {
			await mkdir(join(ws, "reports"), { recursive: true });
			for (const [name, text] of Object.entries(files)) await writeFile(join(ws, name), text, "utf8");
			return await checkTimingReport(ws);
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	}

	it("the four reproduced false passes no longer pass", async () => {
		const empty = await check({ "reports/timing_paths.json": "{}" });
		expect(empty.ok).toBe(false);
		expect(empty.pending).toBeDefined();
		expect(empty.text).toMatch(/WNS|setup/);

		const junk = await check({ "reports/timing_summary.rpt": "Vivado says hello\nnothing to see\n" });
		expect(junk.ok).toBe(false);
		expect(junk.pending).toBeDefined();
		expect(junk.text).toContain("reports/timing_summary.rpt");

		const setupOnly = await check({ "reports/timing_paths.json": JSON.stringify({ setup: [path(0.4)], hold: [] }) });
		expect(setupOnly.ok).toBe(false);
		expect(setupOnly.pending).toBeDefined();
		expect(setupOnly.text).toMatch(/WHS|hold/);

		const badHold = await check({ "reports/timing_summary.rpt": summaryRpt("0.200", "-0.300") });
		expect(badHold.ok).toBe(false);
		expect(badHold.pending).toBeUndefined();
		expect(badHold.text).toContain("-0.3");
		expect(badHold.text).toMatch(/hold/i);
	});

	it("malformed JSON, missing reports and invalid rows are unverified, never a throw or a pass", async () => {
		for (const files of [
			{ "reports/timing_paths.json": "{\"setup\": [" },
			{},
			{ "reports/timing_paths.json": JSON.stringify({ setup: [path("x")], hold: [path(null)] }) },
			{ "reports/timing_summary.rpt": summaryRpt("NA", "NA") },
		] as Record<string, string>[]) {
			const res = await check(files);
			expect(res.ok).toBe(false);
			expect(res.pending).toBeDefined();
		}
	});

	it("any measured negative slack fails, even when the other metric is missing", async () => {
		const setup = await check({ "reports/timing_paths.json": JSON.stringify({ setup: [path(-0.1)], hold: [] }) });
		expect(setup.ok).toBe(false);
		expect(setup.pending).toBeUndefined();
		expect(setup.text).toContain("-0.1");
		const hold = await check({ "reports/timing_paths.json": JSON.stringify({ setup: [], hold: [path(-0.02)] }) });
		expect(hold.ok).toBe(false);
		expect(hold.pending).toBeUndefined();
	});

	it("exact zero and positive setup and hold pass from either report", async () => {
		expect((await check({ "reports/timing_summary.rpt": summaryRpt("0.000", "0.000") })).ok).toBe(true);
		const json = await check({ "reports/timing_paths.json": JSON.stringify({ setup: [path(0.5)], hold: [path(0.03)] }) });
		expect(json.ok).toBe(true);
		// A top-ten path sample never proves full coverage.
		expect(json.text).toMatch(/coverage.*not measured/i);
		const both = await check({
			"reports/timing_summary.rpt": summaryRpt("0.500", "0.030"),
			"reports/timing_paths.json": JSON.stringify({ setup: [path(0.5)], hold: [path(0.03)] }),
		});
		expect(both.ok).toBe(true);
		expect(both.text).toContain("WNS=0.500 ns");
	});

	it("a stale positive JSON never hides a failing summary report, and contradictory values withhold a pass", async () => {
		const stale = await check({
			"reports/timing_summary.rpt": summaryRpt("-0.250", "0.030"),
			"reports/timing_paths.json": JSON.stringify({ setup: [path(0.5)], hold: [path(0.03)] }),
		});
		expect(stale.ok).toBe(false);
		expect(stale.pending).toBeUndefined();
		expect(stale.text).toContain("-0.25");
		const contradictory = await check({
			"reports/timing_summary.rpt": summaryRpt("0.300", "0.030"),
			"reports/timing_paths.json": JSON.stringify({ setup: [path(0.9)], hold: [path(0.03)] }),
		});
		expect(contradictory.ok).toBe(false);
		expect(contradictory.pending).toBeDefined();
		expect(contradictory.text).toMatch(/disagree/i);
	});

	it("an unreadable baseline is comparison data only: the current verdict still stands", async () => {
		const res = await check({
			"reports/timing_paths.json": JSON.stringify({ setup: [path(0.5)], hold: [path(0.03)] }),
			"reports/timing_paths.baseline.json": "not json",
		});
		expect(res.ok).toBe(true);
		expect(res.text).toMatch(/baseline/i);
	});
});

describe("REL2-QA11 retained Vivado report and shared verdict", () => {
	it("passes the retained Vivado 2025 timing summary and reads its check_timing coverage", async () => {
		const { readFile } = await import("node:fs/promises");
		const rpt = await readFile(join(import.meta.dirname, "fixtures/autonomous/vivado-good/timing_summary.rpt"), "utf8");
		const ws = await mkdtemp(join(tmpdir(), "qa11-retained-"));
		try {
			await mkdir(join(ws, "reports"), { recursive: true });
			await writeFile(join(ws, "reports/timing_summary.rpt"), rpt, "utf8");
			const res = await checkTimingReport(ws);
			expect(res.ok).toBe(true);
			expect(res.text).toContain("WNS=1.895 ns, WHS=0.066 ns");
			expect(res.text).toContain("no_clock 0, unconstrained_internal_endpoints 0");
			// The same report with a hold violation edited in fails.
			await writeFile(join(ws, "reports/timing_summary.rpt"), rpt.replace(/^(\s+1\.895\s+0\.000\s+0\s+63\s+)0\.066/m, "$1-0.066"), "utf8");
			const bad = await checkTimingReport(ws);
			expect(bad.ok).toBe(false);
			expect(bad.text).toContain("WHS -0.066 ns");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});
