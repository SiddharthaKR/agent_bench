/**
 * Structured network measurement results shared by the engine, server, and web UI (N2 + N3).
 * Types only: nothing here may import Node or browser code.
 */

export interface NetIperfInterval {
	startSec: number;
	endSec: number;
	gbps: number;
	retransmits?: number;
	jitterMs?: number;
	lostPercent?: number;
}

export interface NetIperfStream {
	id: number;
	senderGbps: number;
	receiverGbps: number;
	retransmits?: number;
	jitterMs?: number;
	lostPercent?: number;
}

export interface NetIperfResult {
	kind: "iperf";
	id: string;
	client: string;
	server: string;
	protocol: "tcp" | "udp";
	durationSec: number;
	totalGbps: number;
	intervals: NetIperfInterval[];
	streams: NetIperfStream[];
	retransmits?: number;
	jitterMs?: number;
	lostPackets?: number;
	packets?: number;
	lostPercent?: number;
	cpuHostPercent?: number;
	cpuRemotePercent?: number;
	/** Raw iperf3 -J JSON object kept for N3 graphs and saved runs. */
	raw: unknown;
}

export interface NetCounterDelta {
	host: string;
	iface: string;
	name: string;
	before: number;
	after: number;
	delta: number;
	ratePerSec: number;
	priority: boolean;
}

export interface NetCountersResult {
	kind: "counters";
	id: string;
	hosts: string[];
	ifaces: string[];
	action: "start" | "stop";
	elapsedSec?: number;
	changes: NetCounterDelta[];
}

export interface NetCaptureFlow {
	src: string;
	dst: string;
	proto: string;
	sport?: number;
	dport?: number;
	vlan?: number;
	tunnel?: { kind: "vxlan" | "geneve"; vni: number };
	inner?: {
		src: string;
		dst: string;
		proto: string;
		sport?: number;
		dport?: number;
	};
	packets: number;
	bytes: number;
}

export interface NetCaptureRateBucket {
	bucketMs: number;
	packets: number;
	bytes: number;
}

export interface NetCaptureResult {
	kind: "capture";
	id: string;
	host: string;
	iface: string;
	filter: string;
	seconds: number;
	snaplen: number;
	pcapPath: string;
	packets: number;
	bytes: number;
	flows: NetCaptureFlow[];
	ratePer100ms: NetCaptureRateBucket[];
	reordering: number;
	malformed: number;
}

export interface NetLatencyResult {
	kind: "latency";
	id: string;
	from: string;
	to: string;
	tool: "ping" | "sockperf";
	seconds: number;
	minMs: number;
	avgMs: number;
	p99Ms?: number;
	maxMs: number;
	lossPercent: number;
}

export interface NetExpectRuleResult {
	rule: string;
	passed: boolean;
	expected: string;
	observed: string;
}

export interface NetExpectResult {
	kind: "expect";
	id: string;
	targetId: string;
	passed: boolean;
	rules: NetExpectRuleResult[];
}

export type NetResult =
	| NetIperfResult
	| NetCountersResult
	| NetCaptureResult
	| NetLatencyResult
	| NetExpectResult;
