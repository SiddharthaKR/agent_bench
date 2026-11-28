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
