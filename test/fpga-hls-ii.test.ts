import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkHlsSynthesis,
	checkHlsTargets,
	parseHlsCsynthRpt,
	parseHlsCsynthXml,
} from "../src/fpga/hls-ii.ts";

const SAMPLE_CSYNTH_XML = `<profile>
  <PerformanceEstimates>
    <SummaryOfOverallLatency>
      <Best-caseLatency>132</Best-caseLatency>
      <Worst-caseLatency>132</Worst-caseLatency>
    </SummaryOfOverallLatency>
    <SummaryOfLoopLatency>
      <VITIS_LOOP_18_1>
        <TripCount>64</TripCount>
        <Latency>130</Latency>
        <PipelineII>2</PipelineII>
        <PipelineDepth>4</PipelineDepth>
      </VITIS_LOOP_18_1>
    </SummaryOfLoopLatency>
  </PerformanceEstimates>
</profile>`;

const SAMPLE_CSYNTH_RPT = `================================================================
== Performance Estimates
================================================================
+ Timing:
    * Summary:
    +--------+---------+----------+------------+
    |  Clock |  Target | Estimated| Uncertainty|
    +--------+---------+----------+------------+
    |ap_clk  | 10.00 ns|  6.420 ns|     2.70 ns|
    +--------+---------+----------+------------+

+ Latency:
    * Summary:
    +---------+---------+----------+----------+-----+-----+---------+
    |  Latency (cycles) |  Latency (absolute) |  Interval | Pipeline|
    |   min   |   max   |    min   |    max   | min | max |   Type  |
    +---------+---------+----------+----------+-----+-----+---------+
    |      132|      132| 1.320 us | 1.320 us |  133|  133|       no|
    +---------+---------+----------+----------+-----+-----+---------+

    + Detail:
        * Loop:
        +-------------------+---------+---------+----------+-----------+-----------+------+----------+
        |                   |  Latency (cycles) | Iteration|  Initiation Interval  | Trip |          |
        |     Loop Name     |   min   |   max   |  Latency |  achieved |   target  | Count| Pipelined|
        +-------------------+---------+---------+----------+-----------+-----------+------+----------+
        |- VITIS_LOOP_18_1  |      130|      130|         4|          2|          1|    64|       yes|
        +-------------------+---------+---------+----------+-----------+-----------+------+----------+
`;

describe("hls-ii (F3)", () => {
	it("parses csynth.xml loop II and latency", () => {
		const summary = parseHlsCsynthXml(SAMPLE_CSYNTH_XML);
		expect(summary.overallLatencyMax).toBe(132);
		expect(summary.loops).toEqual([
			{ name: "VITIS_LOOP_18_1", achievedII: 2, latencyMin: 130, latencyMax: 130 },
		]);
	});

	it("parses *_csynth.rpt loop table", () => {
		const summary = parseHlsCsynthRpt(SAMPLE_CSYNTH_RPT);
		expect(summary.overallLatencyMax).toBe(132);
		expect(summary.loops).toEqual([
			{ name: "VITIS_LOOP_18_1", latencyMin: 130, latencyMax: 130, achievedII: 2, targetII: 1 },
		]);
	});

	it("flags exceeded II, exceeded latency, and missing loop", () => {
		const summary = parseHlsCsynthXml(SAMPLE_CSYNTH_XML);
		const failII = checkHlsTargets(summary, { loops: [{ name: "VITIS_LOOP_18_1", maxII: 1, maxLatency: 200 }] });
		expect(failII.ok).toBe(false);
		expect(failII.text).toContain("target II <= 1, achieved II = 2");

		const failLat = checkHlsTargets(summary, { loops: [{ name: "VITIS_LOOP_18_1", maxII: 2, maxLatency: 100 }] });
		expect(failLat.ok).toBe(false);
		expect(failLat.text).toContain("max latency <= 100, achieved = 130");

		const missing = checkHlsTargets(summary, { loops: [{ name: "NONEXISTENT_LOOP", maxII: 1 }] });
		expect(missing.ok).toBe(false);
		expect(missing.text).toContain("Missing loop");

		const pass = checkHlsTargets(summary, { loops: [{ name: "VITIS_LOOP_18_1", maxII: 2, maxLatency: 130 }] });
		expect(pass.ok).toBe(true);
	});

	it("checks workspace csynth.xml using project.json hls config", async () => {
		const ws = await mkdtemp(join(tmpdir(), "fpga-hls-ii-"));
		try {
			await mkdir(join(ws, "solution1", "syn", "report"), { recursive: true });
			await writeFile(join(ws, "solution1", "syn", "report", "csynth.xml"), SAMPLE_CSYNTH_XML, "utf8");
			await writeFile(join(ws, "project.json"), JSON.stringify({
				commands: { csynth: "vitis_hls -f csynth.tcl" },
				hls: {
					solution: "solution1",
					loop: "VITIS_LOOP_18_1",
					maxII: 1,
					maxLatency: 150,
				},
			}), "utf8");

			const res = await checkHlsSynthesis(ws);
			expect(res.ok).toBe(false);
			expect(res.text).toContain("VITIS_LOOP_18_1");
			expect(res.text).toContain("achieved II = 2");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});
