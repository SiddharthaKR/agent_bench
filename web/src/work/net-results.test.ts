import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { NetCaptureResult, NetCountersResult, NetExpectResult, NetIperfResult, NetLatencyResult } from "../../../src/shared/net.ts";
import {
	buildSavedRunJson,
	compareRuns,
	defaultSavedRunName,
	extractThroughputSeries,
	isDropOrErrorCounter,
	isNetResultPath,
	listNetResultFiles,
	parseSavedRun,
	summarizeNetResult,
	visibleFlows,
} from "./net-results.ts";

const FIXTURES = path.resolve("test/fixtures/net-results");

describe("net-results pure helpers", () => {
	it("detects net-results/*.json paths", () => {
		expect(isNetResultPath("net-results/baseline-tcp.json")).toBe(true);
		expect(isNetResultPath("net-results\\tuned-tcp.json")).toBe(true);
		expect(isNetResultPath("package.json")).toBe(false);
		expect(isNetResultPath("net-results/sub/run.json")).toBe(false);
		expect(isNetResultPath("net-results/notes.txt")).toBe(false);
	});

	it("builds default save names from tool and time and round-trips saved run JSON", () => {
		const baseline = parseSavedRun(readFileSync(path.join(FIXTURES, "baseline-tcp.json"), "utf8"));
		expect(baseline).not.toBeNull();
		const name = defaultSavedRunName(baseline!.result, new Date("2026-11-29T09:24:00Z"));
		expect(name).toMatch(/^iperf-20261129-0924/);

		const text = buildSavedRunJson(baseline!.result, {
			name: "my run!",
			savedAt: "2026-11-29T09:24:00.000Z",
			task: "Check baseline",
			hosts: ["srvA", "srvB"],
		});
		const parsed = parseSavedRun(text);
		expect(parsed).not.toBeNull();
		expect(parsed!.name).toBe("my run!");
		expect(parsed!.task).toBe("Check baseline");
		expect(parsed!.hosts).toEqual(["srvA", "srvB"]);
		expect(parsed!.result.kind).toBe("iperf");
	});

	it("summarizes each NetResult kind into one short line", () => {
		const baseline = parseSavedRun(readFileSync(path.join(FIXTURES, "baseline-tcp.json"), "utf8"))!.result as NetIperfResult;
		expect(summarizeNetResult(baseline)).toContain("94.7 Gbit/s");
		expect(summarizeNetResult(baseline)).toContain("1 retrans");

		const counters: NetCountersResult = {
			kind: "counters", id: "cnt-1", hosts: ["srvA"], ifaces: ["eth0"], action: "stop", elapsedSec: 5,
			changes: [{ host: "srvA", iface: "eth0", name: "rx_dropped", before: 0, after: 4, delta: 4, ratePerSec: 0.8, priority: true }],
		};
		expect(summarizeNetResult(counters)).toContain("1 changed");
		expect(summarizeNetResult(counters)).toContain("1 drops/errors");

		const latency: NetLatencyResult = {
			kind: "latency", id: "lat-1", from: "srvA", to: "srvB", tool: "ping", seconds: 2,
			minMs: 0.11, avgMs: 0.18, p99Ms: 0.41, maxMs: 0.55, lossPercent: 0,
		};
		expect(summarizeNetResult(latency)).toContain("0.18 ms avg");
		expect(summarizeNetResult(latency)).toContain("p99 0.41 ms");

		const verdict: NetExpectResult = {
			kind: "expect", id: "exp-1", targetId: "iperf-1", passed: true,
			rules: [{ rule: ">= 90 Gbit/s", passed: true, expected: ">= 90 Gbit/s", observed: "94.7 Gbit/s" }],
		};
		expect(summarizeNetResult(verdict)).toContain("PASS");
	});

	it("extracts per-stream throughput series for iperf and 100ms rate series for capture", () => {
		const baseline = parseSavedRun(readFileSync(path.join(FIXTURES, "baseline-tcp.json"), "utf8"))!.result as NetIperfResult;
		const series = extractThroughputSeries(baseline);
		expect(series).toHaveLength(2);
		expect(series[0]!.label).toContain("5");
		expect(series[0]!.points).toHaveLength(2);
		expect(series[0]!.points[0]!.gbps).toBeCloseTo(47.6, 1);

		const capture: NetCaptureResult = {
			kind: "capture", id: "cap-1", host: "srvB", iface: "eth0", filter: "", seconds: 1, snaplen: 128,
			pcapPath: "/tmp/cap.pcap", packets: 100, bytes: 125000, reordering: 0, malformed: 0,
			flows: [],
			ratePer100ms: [{ bucketMs: 0, packets: 50, bytes: 62500 }, { bucketMs: 100, packets: 50, bytes: 62500 }],
		};
		const capSeries = extractThroughputSeries(capture);
		expect(capSeries).toHaveLength(1);
		expect(capSeries[0]!.points[0]!.sec).toBe(0);
		expect(capSeries[0]!.points[1]!.sec).toBeCloseTo(0.1, 3);
		expect(capSeries[0]!.points[0]!.gbps).toBeCloseTo(0.005, 4);
	});

	it("caps flow table at 20 rows and flags drop/error counters", () => {
		const flows = Array.from({ length: 25 }, (_, i) => ({
			src: "10.0.0.1", dst: "10.0.0.2", proto: "TCP", sport: 1000 + i, dport: 5201, packets: 10, bytes: 15000,
		}));
		const { rows, hiddenCount } = visibleFlows(flows);
		expect(rows).toHaveLength(20);
		expect(hiddenCount).toBe(5);

		expect(isDropOrErrorCounter({ host: "a", iface: "eth0", name: "tx_packets", before: 0, after: 100, delta: 100, ratePerSec: 10, priority: false })).toBe(false);
		expect(isDropOrErrorCounter({ host: "a", iface: "eth0", name: "rx_discards", before: 0, after: 2, delta: 2, ratePerSec: 0.2, priority: false })).toBe(true);
		expect(isDropOrErrorCounter({ host: "a", iface: "eth0", name: "custom", before: 0, after: 1, delta: 1, ratePerSec: 0.1, priority: true })).toBe(true);
	});

	it("lists other net-results/*.json files from the project tree", () => {
		const tree = [
			{ name: "src", path: "src", children: [{ name: "a.ts", path: "src/a.ts" }] },
			{
				name: "net-results",
				path: "net-results",
				children: [
					{ name: "baseline-tcp.json", path: "net-results/baseline-tcp.json" },
					{ name: "tuned-tcp.json", path: "net-results/tuned-tcp.json" },
					{ name: "readme.md", path: "net-results/readme.md" },
				],
			},
		];
		expect(listNetResultFiles(tree, "net-results/baseline-tcp.json")).toEqual(["net-results/tuned-tcp.json"]);
	});

	it("compares two saved runs from fixtures with bars, overlaid series, diff and % change", () => {
		const a = parseSavedRun(readFileSync(path.join(FIXTURES, "baseline-tcp.json"), "utf8"))!;
		const b = parseSavedRun(readFileSync(path.join(FIXTURES, "tuned-tcp.json"), "utf8"))!;
		const cmp = compareRuns(a, b);
		expect(cmp.aLabel).toBe("baseline-tcp");
		expect(cmp.bLabel).toBe("tuned-tcp");
		expect(cmp.totals.length).toBeGreaterThanOrEqual(1);
		expect(cmp.metrics[0]!.label).toContain("Throughput");
		expect(cmp.metrics[0]!.diff).toBeCloseTo(98.2 - 94.710528947, 2);
		expect(cmp.metrics[0]!.pctChange).toBeCloseTo(3.68, 1);
		expect(cmp.seriesA.length).toBeGreaterThanOrEqual(1);
		expect(cmp.seriesB.length).toBeGreaterThanOrEqual(1);
	});
});
