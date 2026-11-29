import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { NetCaptureResult, NetCountersResult, NetExpectResult, NetLatencyResult } from "../../../src/shared/net.ts";
import { NetResultCard } from "./NetResultCard.tsx";
import { SavedRunView } from "./SavedRunView.tsx";
import { parseSavedRun } from "./net-results.ts";

const FIXTURES = path.resolve("test/fixtures/net-results");

describe("NetResultCard and SavedRunView", () => {
	it("renders collapsed by default with a one-line summary, and full details when expanded", () => {
		const baseline = parseSavedRun(readFileSync(path.join(FIXTURES, "baseline-tcp.json"), "utf8"))!;
		const collapsed = renderToStaticMarkup(createElement(NetResultCard, { result: baseline.result }));
		expect(collapsed).toContain("94.7 Gbit/s");
		expect(collapsed).toContain('aria-expanded="false"');
		expect(collapsed).toContain('data-contextual-target="network-result"');
		expect(collapsed).not.toContain("<polyline");

		const expanded = renderToStaticMarkup(createElement(NetResultCard, {
			result: baseline.result,
			folder: "/tmp/proj",
			defaultExpanded: true,
		}));
		expect(expanded).toContain('aria-expanded="true"');
		expect(expanded).toContain("<svg");
		expect(expanded).toContain("<polyline");
		expect(expanded).toContain("Gbit/s");
		expect(expanded).toContain("Save run");
		expect(expanded).toContain('data-contextual-target="network-save-run"');
	});

	it("renders counters with drops/errors in red, capture flow table capped at 20 with N more, latency and expect", () => {
		const counters: NetCountersResult = {
			kind: "counters", id: "cnt-1", hosts: ["srvA"], ifaces: ["eth0"], action: "stop", elapsedSec: 5,
			changes: [
				{ host: "srvA", iface: "eth0", name: "rx_dropped", before: 0, after: 4, delta: 4, ratePerSec: 0.8, priority: true },
				{ host: "srvA", iface: "eth0", name: "tx_packets", before: 100, after: 200, delta: 100, ratePerSec: 20, priority: false },
			],
		};
		const cntHtml = renderToStaticMarkup(createElement(NetResultCard, { result: counters, defaultExpanded: true }));
		expect(cntHtml).toContain("rx_dropped");
		expect(cntHtml).toContain("tone-bad");

		const flows = Array.from({ length: 23 }, (_, i) => ({
			src: "10.0.0.1", dst: "10.0.0.2", proto: "TCP", sport: 2000 + i, dport: 5201,
			vlan: 100,
			tunnel: { kind: "vxlan" as const, vni: 42 },
			inner: { src: "192.168.1.1", dst: "192.168.1.2", proto: "UDP", sport: 5000, dport: 5001 },
			packets: 10, bytes: 15000,
		}));
		const capture: NetCaptureResult = {
			kind: "capture", id: "cap-1", host: "srvB", iface: "eth0", filter: "", seconds: 1, snaplen: 128,
			pcapPath: "/tmp/cap.pcap", packets: 230, bytes: 345000, reordering: 0, malformed: 0,
			flows, ratePer100ms: [{ bucketMs: 0, packets: 230, bytes: 345000 }],
		};
		const capHtml = renderToStaticMarkup(createElement(NetResultCard, { result: capture, defaultExpanded: true }));
		expect(capHtml).toContain("3 more");
		expect(capHtml).toContain("VLAN 100");
		expect(capHtml).toContain("vxlan 42");

		const latency: NetLatencyResult = {
			kind: "latency", id: "lat-1", from: "srvA", to: "srvB", tool: "ping", seconds: 2,
			minMs: 0.11, avgMs: 0.18, p99Ms: 0.41, maxMs: 0.55, lossPercent: 0,
		};
		const latHtml = renderToStaticMarkup(createElement(NetResultCard, { result: latency, defaultExpanded: true }));
		expect(latHtml).toContain("0.11");
		expect(latHtml).toContain("0.18");
		expect(latHtml).toContain("0.41");

		const verdict: NetExpectResult = {
			kind: "expect", id: "exp-1", targetId: "iperf-1", passed: false,
			rules: [{ rule: ">= 99 Gbit/s", passed: false, expected: ">= 99 Gbit/s", observed: "94.7 Gbit/s" }],
		};
		const expHtml = renderToStaticMarkup(createElement(NetResultCard, { result: verdict, defaultExpanded: true }));
		expect(expHtml).toContain("FAIL");
		expect(expHtml).toContain("&gt;= 99 Gbit/s");
	});

	it("renders SavedRunView full size with Compare with… and A vs B comparison when initialCompareText is given", () => {
		const aText = readFileSync(path.join(FIXTURES, "baseline-tcp.json"), "utf8");
		const bText = readFileSync(path.join(FIXTURES, "tuned-tcp.json"), "utf8");
		const html = renderToStaticMarkup(createElement(SavedRunView, {
			folder: "/tmp/proj",
			path: "net-results/baseline-tcp.json",
			text: aText,
			initialCompareText: bText,
		}));
		expect(html).toContain("baseline-tcp");
		expect(html).toContain('data-contextual-target="network-saved-view"');
		expect(html).toContain('data-contextual-target="network-compare"');
		expect(html).toContain("Compare with…");
		expect(html).toContain("tuned-tcp");
		expect(html).toContain("+3.7%");
		expect(html).toContain("<polyline");
		expect(html).toContain("<rect");
	});
});
