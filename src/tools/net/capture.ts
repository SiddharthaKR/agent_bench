import type { NetCaptureFlow, NetCaptureRateBucket, NetCaptureResult } from "../../shared/net.ts";
import type { ToolSpec } from "../../types.ts";
import { resolveHost, runOnHost, shellQuote } from "../hosts/index.ts";
import {
	capLines,
	checkNetCommandSafety,
	consumeHostApproval,
	nextNetId,
	storeNetResult,
	validateSafeIdent,
	type NetToolContext,
} from "./shared.ts";

const DEFAULT_SECONDS = 5;
const MAX_SECONDS = 60;
const DEFAULT_SNAPLEN = 128;
const DEFAULT_COUNT = 100_000;

function protoName(protoNum: string | undefined, hasTcp: boolean, hasUdp: boolean): string {
	if (protoNum === "6" || hasTcp) return "TCP";
	if (protoNum === "17" || hasUdp) return "UDP";
	if (protoNum === "1") return "ICMP";
	return protoNum || "IP";
}

function splitField(val: string | undefined): string[] {
	if (!val) return [];
	return val.split(",").map((s) => s.trim()).filter(Boolean);
}

export function parseTsharkFields(output: string): {
	packets: number;
	bytes: number;
	flows: NetCaptureFlow[];
	ratePer100ms: NetCaptureRateBucket[];
	reordering: number;
	malformed: number;
} {
	let packets = 0;
	let bytes = 0;
	let reordering = 0;
	let malformed = 0;
	const flowMap = new Map<string, NetCaptureFlow>();
	const buckets = new Map<number, { packets: number; bytes: number }>();

	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const cols = line.split("|");
		const timeRel = Number(cols[0] ?? 0);
		const frameLen = Number(cols[1] ?? 0);
		const ipSrcs = splitField(cols[2]);
		const ipDsts = splitField(cols[3]);
		const ipProtos = splitField(cols[4]);
		const tcpSports = splitField(cols[5]);
		const tcpDports = splitField(cols[6]);
		const udpSports = splitField(cols[7]);
		const udpDports = splitField(cols[8]);
		const vlans = splitField(cols[9]);
		const vxlanVni = cols[10]?.trim();
		const geneveVni = cols[11]?.trim();
		const outOfOrder = Boolean(cols[12]?.trim());
		const retrans = Boolean(cols[13]?.trim());
		const dupAck = Boolean(cols[14]?.trim());
		const isMalformed = Boolean(cols[15]?.trim());

		packets++;
		const len = Number.isFinite(frameLen) ? frameLen : 0;
		bytes += len;
		if (outOfOrder || retrans || dupAck) reordering++;
		if (isMalformed) malformed++;

		const bucketMs = Number.isFinite(timeRel) ? Math.floor(timeRel * 10) * 100 : 0;
		const bucket = buckets.get(bucketMs) ?? { packets: 0, bytes: 0 };
		bucket.packets++;
		bucket.bytes += len;
		buckets.set(bucketMs, bucket);

		const outerSrc = ipSrcs[0] ?? "unknown";
		const outerDst = ipDsts[0] ?? "unknown";
		const outerProtoNum = ipProtos[0];
		const outerSport = Number(tcpSports[0] ?? udpSports[0]) || undefined;
		const outerDport = Number(tcpDports[0] ?? udpDports[0]) || undefined;
		const outerProto = protoName(outerProtoNum, tcpSports.length > 0 && ipSrcs.length <= 1, udpSports.length > 0);
		const vlan = vlans[0] ? Number(vlans[0]) : undefined;

		let tunnel: NetCaptureFlow["tunnel"];
		let inner: NetCaptureFlow["inner"];
		const vniStr = vxlanVni || geneveVni;
		if (vniStr && Number.isFinite(Number(vniStr))) {
			tunnel = { kind: vxlanVni ? "vxlan" : "geneve", vni: Number(vniStr) };
			if (ipSrcs.length > 1 && ipDsts.length > 1) {
				const innerProtoNum = ipProtos[1];
				const innerHasTcp = tcpSports.length > 0 && (innerProtoNum === "6" || outerProtoNum !== "6");
				const innerHasUdp = udpSports.length > 1 || innerProtoNum === "17";
				inner = {
					src: ipSrcs[1]!,
					dst: ipDsts[1]!,
					proto: protoName(innerProtoNum, innerHasTcp, innerHasUdp),
					sport: innerHasTcp ? Number(tcpSports[0]) : (udpSports[1] ? Number(udpSports[1]) : undefined),
					dport: innerHasTcp ? Number(tcpDports[0]) : (udpDports[1] ? Number(udpDports[1]) : undefined),
				};
			}
		}

		const key = JSON.stringify([outerSrc, outerDst, outerProto, outerSport, outerDport, vlan, tunnel, inner]);
		const existing = flowMap.get(key);
		if (existing) {
			existing.packets++;
			existing.bytes += len;
		} else {
			flowMap.set(key, {
				src: outerSrc,
				dst: outerDst,
				proto: outerProto,
				...(outerSport !== undefined ? { sport: outerSport } : {}),
				...(outerDport !== undefined ? { dport: outerDport } : {}),
				...(vlan !== undefined ? { vlan } : {}),
				...(tunnel ? { tunnel } : {}),
				...(inner ? { inner } : {}),
				packets: 1,
				bytes: len,
			});
		}
	}

	const flows = [...flowMap.values()].sort((a, b) => b.packets - a.packets || b.bytes - a.bytes);
	const ratePer100ms = [...buckets.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([bucketMs, stats]) => ({ bucketMs, packets: stats.packets, bytes: stats.bytes }));

	return { packets, bytes, flows, ratePer100ms, reordering, malformed };
}

function formatFlow(f: NetCaptureFlow): string {
	const ep = (s: string, d: string, p: string, sp?: number, dp?: number) =>
		`${p} ${s}${sp ? `:${sp}` : ""} -> ${d}${dp ? `:${dp}` : ""}`;
	const parts = [ep(f.src, f.dst, f.proto, f.sport, f.dport)];
	if (f.vlan !== undefined) parts.push(`vlan=${f.vlan}`);
	if (f.tunnel) parts.push(`${f.tunnel.kind}=${f.tunnel.vni}`);
	if (f.inner) parts.push(`inner(${ep(f.inner.src, f.inner.dst, f.inner.proto, f.inner.sport, f.inner.dport)})`);
	return `${parts.join(" ")}: ${f.packets} pkts, ${f.bytes} B`;
}

function formatCaptureReply(res: NetCaptureResult): string {
	const lines: string[] = [
		`[${res.id}] Capture on ${res.host}:${res.iface} (${res.seconds} s, snaplen ${res.snaplen}): ${res.packets} packets, ${res.bytes} bytes`,
		`Reordering/TCP-analysis: ${res.reordering} | Malformed: ${res.malformed}`,
		`Pcap on host: ${res.pcapPath} (use host_fetch to copy locally)`,
	];
	if (res.ratePer100ms.length > 0) {
		const peak = Math.max(...res.ratePer100ms.map((b) => b.packets));
		const avg = res.packets / res.ratePer100ms.length;
		lines.push(`Rate per 100ms: avg ${avg.toFixed(1)} pkts, peak ${peak} pkts (${res.ratePer100ms.length} buckets)`);
	}
	if (res.flows.length > 0) {
		lines.push(`Flows (${res.flows.length}):`);
		for (const flow of res.flows.slice(0, 20)) {
			lines.push(`  ${formatFlow(flow)}`);
		}
	}
	return capLines(lines);
}

export const netCapture: ToolSpec = {
	name: "net_capture",
	summary: "Capture packets with tcpdump (<= 60s, capped snaplen/count) and digest flows, tunnels, rate, reordering, and malformed packets via tshark.",
	args: [
		{ name: "host", type: "string", required: true, help: "target host name" },
		{ name: "iface", type: "string", required: true, help: "interface name" },
		{ name: "filter", type: "string", required: false, help: "optional tcpdump BPF filter" },
		{ name: "seconds", type: "number", required: false, help: `capture duration in seconds (1..${MAX_SECONDS}), default ${DEFAULT_SECONDS}` },
		{ name: "snaplen", type: "number", required: false, help: `snap length in bytes, default ${DEFAULT_SNAPLEN}` },
		{ name: "count", type: "number", required: false, help: `max packet count, default ${DEFAULT_COUNT}` },
	],
	async run(args, ctx) {
		const netCtx = ctx as NetToolContext;
		const hostName = String(args.host ?? "").trim();
		const iface = String(args.iface ?? "").trim();
		const filter = String(args.filter ?? "").trim();
		const resolved = resolveHost(hostName, netCtx);
		if (!resolved.ok) return { ok: false, text: resolved.error };
		const ifaceErr = validateSafeIdent(iface, "interface");
		if (ifaceErr) return { ok: false, text: ifaceErr };

		const rawSec = Number(args.seconds ?? DEFAULT_SECONDS);
		const seconds = Number.isFinite(rawSec) && rawSec > 0 ? Math.min(Math.round(rawSec), MAX_SECONDS) : DEFAULT_SECONDS;
		const rawSnap = Number(args.snaplen ?? DEFAULT_SNAPLEN);
		const snaplen = Number.isFinite(rawSnap) && rawSnap >= 64 ? Math.min(Math.round(rawSnap), 65535) : DEFAULT_SNAPLEN;
		const rawCount = Number(args.count ?? DEFAULT_COUNT);
		const count = Number.isFinite(rawCount) && rawCount > 0 ? Math.min(Math.round(rawCount), 1_000_000) : DEFAULT_COUNT;

		const pcapPath = `/tmp/ab-capture-${Date.now()}.pcap`;
		const tcpdumpParts = [
			"tcpdump",
			"-i", iface,
			"-s", String(snaplen),
			"-c", String(count),
			"-G", String(seconds),
			"-W", "1",
			"-w", pcapPath,
		];
		if (filter) tcpdumpParts.push(shellQuote(filter));
		const tcpdumpCmd = tcpdumpParts.join(" ");

		const tsharkCmd = [
			"tshark",
			"-r", pcapPath,
			"-T", "fields",
			"-E", shellQuote("separator=|"),
			"-E", "occurrence=a",
			"-e", "frame.time_relative",
			"-e", "frame.len",
			"-e", "ip.src",
			"-e", "ip.dst",
			"-e", "ip.proto",
			"-e", "tcp.srcport",
			"-e", "tcp.dstport",
			"-e", "udp.srcport",
			"-e", "udp.dstport",
			"-e", "vlan.id",
			"-e", "vxlan.vni",
			"-e", "geneve.vni",
			"-e", "tcp.analysis.out_of_order",
			"-e", "tcp.analysis.retransmission",
			"-e", "tcp.analysis.duplicate_ack",
			"-e", "_ws.malformed",
		].join(" ");

		const approved = consumeHostApproval(netCtx);
		const capGate = await checkNetCommandSafety(hostName, tcpdumpCmd, netCtx, approved);
		if (!capGate.ok) return capGate;
		const tsharkGate = await checkNetCommandSafety(hostName, tsharkCmd, netCtx, approved);
		if (!tsharkGate.ok) return tsharkGate;

		const capRes = await runOnHost(resolved.host, tcpdumpCmd, ctx, (seconds + 10) * 1000);
		if (capRes.timedOut || capRes.code !== 0) {
			const msg = [capRes.stdout, capRes.stderr].filter(Boolean).join("\n").trim() || `Exit code ${capRes.code ?? "none"}`;
			return { ok: false, text: `tcpdump failed on ${hostName}: ${msg.slice(0, 400)}` };
		}

		const tsharkRes = await runOnHost(resolved.host, tsharkCmd, ctx, 30_000);
		if (tsharkRes.timedOut || tsharkRes.code !== 0) {
			const msg = [tsharkRes.stdout, tsharkRes.stderr].filter(Boolean).join("\n").trim() || `Exit code ${tsharkRes.code ?? "none"}`;
			return { ok: false, text: `tshark failed on ${hostName}: ${msg.slice(0, 400)}` };
		}

		const digest = parseTsharkFields(tsharkRes.stdout);
		const id = nextNetId(netCtx, "capture");
		const netResult: NetCaptureResult = {
			kind: "capture",
			id,
			host: hostName,
			iface,
			filter,
			seconds,
			snaplen,
			pcapPath,
			...digest,
		};
		storeNetResult(netCtx, netResult);
		return { ok: true, text: formatCaptureReply(netResult), netResult };
	},
};
