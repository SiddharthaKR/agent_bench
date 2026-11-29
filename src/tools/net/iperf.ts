import type { NetIperfInterval, NetIperfResult, NetIperfStream } from "../../shared/net.ts";
import type { ToolSpec } from "../../types.ts";
import { HostManager, resolveHost, runOnHost, shellQuote } from "../hosts/index.ts";
import {
	capLines,
	checkNetCommandSafety,
	consumeHostApproval,
	nextNetId,
	storeNetResult,
	validateSafeIdent,
	type NetToolContext,
} from "./shared.ts";

const DEFAULT_PORT = 5201;
const DEFAULT_TIME = 10;
const MAX_TIME = 300;

interface IperfOptions {
	time: number;
	parallel: number;
	udp: boolean;
	bitrate?: string;
	reverse: boolean;
	port: number;
	bind?: string;
	target?: string;
	clientNetns?: string;
	serverNetns?: string;
}

function parseBool(v: unknown): boolean {
	if (typeof v === "boolean") return v;
	const s = String(v ?? "").trim().toLowerCase();
	return s === "true" || s === "1" || s === "yes";
}

function parseIperfOptions(args: Record<string, string | number>): { ok: true; opts: IperfOptions } | { ok: false; text: string } {
	let merged: Record<string, unknown> = { ...args };
	if (typeof args.options === "string" && args.options.trim().startsWith("{")) {
		try {
			merged = { ...JSON.parse(args.options), ...args };
		} catch {
			return { ok: false, text: "Invalid JSON in options." };
		}
	}
	const rawTime = Number(merged.time ?? DEFAULT_TIME);
	const time = Number.isFinite(rawTime) && rawTime > 0 ? Math.min(Math.round(rawTime), MAX_TIME) : DEFAULT_TIME;
	const rawParallel = Number(merged.parallel ?? 1);
	const parallel = Number.isFinite(rawParallel) && rawParallel >= 1 ? Math.min(Math.round(rawParallel), 128) : 1;
	const rawPort = Number(merged.port ?? DEFAULT_PORT);
	const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535 ? Math.round(rawPort) : DEFAULT_PORT;

	const bitrate = merged.bitrate ? String(merged.bitrate).trim() : undefined;
	if (bitrate && !/^[0-9]+(?:\.[0-9]+)?[kmgKMG]?$/.test(bitrate)) {
		return { ok: false, text: `Invalid bitrate "${bitrate}".` };
	}
	const bind = merged.bind ? String(merged.bind).trim() : undefined;
	if (bind) {
		const err = validateSafeIdent(bind, "bind address");
		if (err) return { ok: false, text: err };
	}
	const target = merged.target ? String(merged.target).trim() : undefined;
	if (target) {
		const err = validateSafeIdent(target, "target");
		if (err) return { ok: false, text: err };
	}
	const clientNetns = merged.clientNetns ? String(merged.clientNetns).trim() : undefined;
	if (clientNetns) {
		const err = validateSafeIdent(clientNetns, "clientNetns");
		if (err) return { ok: false, text: err };
	}
	const serverNetns = merged.serverNetns ? String(merged.serverNetns).trim() : undefined;
	if (serverNetns) {
		const err = validateSafeIdent(serverNetns, "serverNetns");
		if (err) return { ok: false, text: err };
	}

	return {
		ok: true,
		opts: {
			time,
			parallel,
			udp: parseBool(merged.udp),
			bitrate,
			reverse: parseBool(merged.reverse),
			port,
			bind,
			target,
			clientNetns,
			serverNetns,
		},
	};
}

function wrapNetns(cmd: string, netns?: string): string {
	return netns ? `ip netns exec ${netns} ${cmd}` : cmd;
}

function toGbps(bps: unknown): number {
	const n = Number(bps ?? 0);
	return Number.isFinite(n) ? n / 1e9 : 0;
}

export function parseIperfJson(
	raw: Record<string, any>,
	id: string,
	client: string,
	server: string,
	opts: IperfOptions,
): NetIperfResult {
	const isUdp = opts.udp || String(raw?.start?.test_start?.protocol ?? "").toUpperCase() === "UDP";
	const end = raw?.end ?? {};
	const sumBlock = isUdp
		? (end.sum ?? end.sum_received ?? end.sum_sent ?? {})
		: (end.sum_received ?? end.sum_sent ?? end.sum ?? {});
	const totalGbps = toGbps(sumBlock.bits_per_second);
	const durationSec = Number(sumBlock.seconds ?? opts.time) || opts.time;

	const intervals: NetIperfInterval[] = Array.isArray(raw?.intervals)
		? raw.intervals.map((iv: any) => ({
			startSec: Number(iv?.sum?.start ?? 0),
			endSec: Number(iv?.sum?.end ?? 0),
			gbps: toGbps(iv?.sum?.bits_per_second),
			...(iv?.sum?.retransmits !== undefined ? { retransmits: Number(iv.sum.retransmits) } : {}),
			...(iv?.sum?.jitter_ms !== undefined ? { jitterMs: Number(iv.sum.jitter_ms) } : {}),
			...(iv?.sum?.lost_percent !== undefined ? { lostPercent: Number(iv.sum.lost_percent) } : {}),
		}))
		: [];

	const streams: NetIperfStream[] = Array.isArray(end.streams)
		? end.streams.map((st: any, idx: number) => {
			if (st?.udp) {
				return {
					id: Number(st.udp.socket ?? idx + 1),
					senderGbps: toGbps(st.udp.bits_per_second),
					receiverGbps: toGbps(st.udp.bits_per_second),
					...(st.udp.jitter_ms !== undefined ? { jitterMs: Number(st.udp.jitter_ms) } : {}),
					...(st.udp.lost_percent !== undefined ? { lostPercent: Number(st.udp.lost_percent) } : {}),
				};
			}
			return {
				id: Number(st?.sender?.socket ?? st?.receiver?.socket ?? idx + 1),
				senderGbps: toGbps(st?.sender?.bits_per_second),
				receiverGbps: toGbps(st?.receiver?.bits_per_second),
				...(st?.sender?.retransmits !== undefined ? { retransmits: Number(st.sender.retransmits) } : {}),
			};
		})
		: [];

	const retransmits = !isUdp
		? Number(end.sum_sent?.retransmits ?? end.sum?.retransmits ?? 0)
		: undefined;
	const cpu = end.cpu_utilization_percent;

	return {
		kind: "iperf",
		id,
		client,
		server,
		protocol: isUdp ? "udp" : "tcp",
		durationSec,
		totalGbps,
		intervals,
		streams,
		...(retransmits !== undefined ? { retransmits } : {}),
		...(isUdp && sumBlock.jitter_ms !== undefined ? { jitterMs: Number(sumBlock.jitter_ms) } : {}),
		...(isUdp && sumBlock.lost_packets !== undefined ? { lostPackets: Number(sumBlock.lost_packets) } : {}),
		...(isUdp && sumBlock.packets !== undefined ? { packets: Number(sumBlock.packets) } : {}),
		...(isUdp && sumBlock.lost_percent !== undefined ? { lostPercent: Number(sumBlock.lost_percent) } : {}),
		...(cpu?.host_total !== undefined ? { cpuHostPercent: Number(cpu.host_total) } : {}),
		...(cpu?.remote_total !== undefined ? { cpuRemotePercent: Number(cpu.remote_total) } : {}),
		raw,
	};
}

function formatIperfReply(res: NetIperfResult): string {
	const lines: string[] = [];
	lines.push(
		`[${res.id}] iperf3 ${res.protocol.toUpperCase()} ${res.client} -> ${res.server} (${res.durationSec.toFixed(1)} s): ${res.totalGbps.toFixed(1)} Gbit/s`,
	);
	if (res.protocol === "tcp" && res.retransmits !== undefined) {
		lines.push(`Retransmits: ${res.retransmits}`);
	}
	if (res.protocol === "udp") {
		const jitter = res.jitterMs !== undefined ? `${res.jitterMs.toFixed(3)} ms` : "n/a";
		const loss = res.lostPercent !== undefined
			? `${res.lostPercent.toFixed(3)}% (${res.lostPackets ?? 0}/${res.packets ?? 0})`
			: "n/a";
		lines.push(`Jitter: ${jitter} | Loss: ${loss}`);
	}
	if (res.cpuHostPercent !== undefined || res.cpuRemotePercent !== undefined) {
		lines.push(
			`CPU: host ${res.cpuHostPercent?.toFixed(1) ?? "n/a"}%, remote ${res.cpuRemotePercent?.toFixed(1) ?? "n/a"}%`,
		);
	}
	if (res.intervals.length > 0) {
		const parts = res.intervals.slice(0, 20).map(
			(iv) => `${iv.startSec.toFixed(0)}-${iv.endSec.toFixed(0)}s: ${iv.gbps.toFixed(1)} Gbit/s`,
		);
		lines.push(`Intervals: ${parts.join(", ")}${res.intervals.length > 20 ? ", ..." : ""}`);
	}
	if (res.streams.length > 1) {
		lines.push("Streams:");
		for (const st of res.streams.slice(0, 16)) {
			const extra = st.retransmits !== undefined ? ` (retrans ${st.retransmits})` : "";
			lines.push(`  Stream ${st.id}: ${st.receiverGbps.toFixed(1)} Gbit/s${extra}`);
		}
	}
	return capLines(lines);
}

export const netIperf: ToolSpec = {
	name: "net_iperf",
	summary: "Run an iperf3 TCP/UDP throughput test between two hosts and digest the JSON result.",
	args: [
		{ name: "client", type: "string", required: true, help: "client host name" },
		{ name: "server", type: "string", required: true, help: "server host name" },
		{ name: "target", type: "string", required: false, help: "server IP/host for client -c (defaults to server ssh or 127.0.0.1)" },
		{ name: "time", type: "number", required: false, help: `duration in seconds, default ${DEFAULT_TIME}` },
		{ name: "parallel", type: "number", required: false, help: "parallel streams (-P), default 1" },
		{ name: "udp", type: "string", required: false, help: "true for UDP (-u)" },
		{ name: "bitrate", type: "string", required: false, help: "target bitrate (-b), e.g. 10G" },
		{ name: "reverse", type: "string", required: false, help: "true for reverse mode (-R)" },
		{ name: "port", type: "number", required: false, help: `port (-p), default ${DEFAULT_PORT}` },
		{ name: "bind", type: "string", required: false, help: "client bind address (-B)" },
		{ name: "clientNetns", type: "string", required: false, help: "optional Linux netns for client" },
		{ name: "serverNetns", type: "string", required: false, help: "optional Linux netns for server" },
		{ name: "options", type: "string", required: false, help: "optional JSON object of options" },
	],
	async run(args, ctx) {
		const netCtx = ctx as NetToolContext;
		const clientName = String(args.client ?? "").trim();
		const serverName = String(args.server ?? "").trim();
		const clientRes = resolveHost(clientName, netCtx);
		if (!clientRes.ok) return { ok: false, text: clientRes.error };
		const serverRes = resolveHost(serverName, netCtx);
		if (!serverRes.ok) return { ok: false, text: serverRes.error };

		const parsedOpts = parseIperfOptions(args);
		if (!parsedOpts.ok) return { ok: false, text: parsedOpts.text };
		const opts = parsedOpts.opts;

		const target = opts.target ?? serverRes.host.ssh ?? "127.0.0.1";
		const serverCmd = wrapNetns(`iperf3 -s -1 -p ${opts.port}`, opts.serverNetns);
		const clientParts = ["iperf3", "-c", shellQuote(target), "-J", "-t", String(opts.time), "-p", String(opts.port)];
		if (opts.parallel > 1) clientParts.push("-P", String(opts.parallel));
		if (opts.udp) clientParts.push("-u");
		if (opts.bitrate) clientParts.push("-b", opts.bitrate);
		if (opts.reverse) clientParts.push("-R");
		if (opts.bind) clientParts.push("-B", opts.bind);
		const clientCmd = wrapNetns(clientParts.join(" "), opts.clientNetns);

		const approved = consumeHostApproval(netCtx);
		const srvGate = await checkNetCommandSafety(serverName, serverCmd, netCtx, approved);
		if (!srvGate.ok) return srvGate;
		const cliGate = await checkNetCommandSafety(clientName, clientCmd, netCtx, approved);
		if (!cliGate.ok) return cliGate;

		if (!netCtx.hostManager) netCtx.hostManager = new HostManager(ctx.workspace);
		const procName = `ab-iperf-${opts.port}-${Date.now()}`;
		const startRes = await netCtx.hostManager.start(serverName, serverCmd, procName, netCtx, "Server listening", 15);
		if (!startRes.ok) return { ok: false, text: startRes.text };

		try {
			const execRes = await runOnHost(clientRes.host, clientCmd, ctx, (opts.time + 20) * 1000);
			if (execRes.timedOut) {
				return { ok: false, text: `iperf3 timed out after ${opts.time + 20} s.` };
			}
			if (execRes.code !== 0) {
				const msg = [execRes.stdout, execRes.stderr].filter(Boolean).join("\n").trim();
				return { ok: false, text: `iperf3 failed (exit ${execRes.code ?? "none"}): ${msg.slice(0, 400)}` };
			}
			let rawJson: Record<string, any>;
			try {
				rawJson = JSON.parse(execRes.stdout) as Record<string, any>;
			} catch {
				return { ok: false, text: `Could not parse iperf3 JSON output: ${execRes.stdout.slice(0, 300)}` };
			}
			if (rawJson.error) {
				return { ok: false, text: `iperf3 error: ${String(rawJson.error)}` };
			}
			const id = nextNetId(netCtx, "iperf");
			const netResult = parseIperfJson(rawJson, id, clientName, serverName, opts);
			storeNetResult(netCtx, netResult);
			return { ok: true, text: formatIperfReply(netResult), netResult };
		} finally {
			await netCtx.hostManager.stop(procName, netCtx).catch(() => {});
		}
	},
};
