import type { NetLatencyResult } from "../../shared/net.ts";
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

function percentile(sorted: number[], p: number): number | undefined {
	if (sorted.length === 0) return undefined;
	const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
	return sorted[idx];
}

export function parsePingOutput(text: string): {
	minMs: number;
	avgMs: number;
	p99Ms?: number;
	maxMs: number;
	lossPercent: number;
} | null {
	const samples: number[] = [];
	for (const line of text.split(/\r?\n/)) {
		const m = /time[=<]([0-9.]+)\s*ms/i.exec(line);
		if (m) samples.push(Number(m[1]));
	}
	const lossMatch = /([0-9.]+)%\s*(?:packet\s+)?loss/i.exec(text);
	const lossPercent = lossMatch ? Number(lossMatch[1]) : 0;

	const unixRtt = /(?:rtt|round-trip)\s+min\/avg\/max(?:\/[a-z]+)?\s*=\s*([0-9.]+)\/([0-9.]+)\/([0-9.]+)/i.exec(text);
	if (unixRtt) {
		const minMs = Number(unixRtt[1]);
		const avgMs = Number(unixRtt[2]);
		const maxMs = Number(unixRtt[3]);
		const sorted = [...samples].sort((a, b) => a - b);
		return { minMs, avgMs, p99Ms: percentile(sorted, 99) ?? maxMs, maxMs, lossPercent };
	}

	const winRtt = /Minimum\s*=\s*([0-9.]+)ms,\s*Maximum\s*=\s*([0-9.]+)ms,\s*Average\s*=\s*([0-9.]+)ms/i.exec(text);
	if (winRtt) {
		const minMs = Number(winRtt[1]);
		const maxMs = Number(winRtt[2]);
		const avgMs = Number(winRtt[3]);
		const sorted = [...samples].sort((a, b) => a - b);
		return { minMs, avgMs, p99Ms: percentile(sorted, 99) ?? maxMs, maxMs, lossPercent };
	}

	if (samples.length > 0) {
		const sorted = [...samples].sort((a, b) => a - b);
		const sum = samples.reduce((a, b) => a + b, 0);
		return {
			minMs: sorted[0]!,
			avgMs: sum / samples.length,
			p99Ms: percentile(sorted, 99),
			maxMs: sorted[sorted.length - 1]!,
			lossPercent,
		};
	}
	return null;
}

export function parseSockperfOutput(text: string): {
	minMs: number;
	avgMs: number;
	p99Ms?: number;
	maxMs: number;
	lossPercent: number;
} | null {
	const avgMatch = /avg-lat\s*=\s*([0-9.]+)/i.exec(text) ?? /Summary:\s*Latency\s+is\s+([0-9.]+)\s*usec/i.exec(text);
	const minMatch = /<MIN>\s*observation\s*=\s*([0-9.]+)/i.exec(text);
	const maxMatch = /<MAX>\s*observation\s*=\s*([0-9.]+)/i.exec(text);
	const p99Match = /percentile\s+99\.000\s*=\s*([0-9.]+)/i.exec(text);
	if (!avgMatch && !minMatch && !maxMatch) return null;

	const toMs = (m: RegExpExecArray | null) => (m ? Number(m[1]) / 1000 : undefined);
	const avgMs = toMs(avgMatch) ?? 0;
	const minMs = toMs(minMatch) ?? avgMs;
	const maxMs = toMs(maxMatch) ?? avgMs;
	const p99Ms = toMs(p99Match);

	let lossPercent = 0;
	const sentRecv = /\[Total Run\][^\n]*sent=([0-9]+);\s*received=([0-9]+)/i.exec(text);
	if (sentRecv) {
		const sent = Number(sentRecv[1]);
		const recv = Number(sentRecv[2]);
		if (sent > 0) lossPercent = ((sent - recv) / sent) * 100;
	}
	return { minMs, avgMs, ...(p99Ms !== undefined ? { p99Ms } : {}), maxMs, lossPercent };
}

function formatLatencyReply(res: NetLatencyResult): string {
	const p99 = res.p99Ms !== undefined ? `${res.p99Ms.toFixed(3)} ms` : "n/a";
	return capLines([
		`[${res.id}] ${res.tool} ${res.from} -> ${res.to} (${res.seconds} s):`,
		`RTT: min ${res.minMs.toFixed(3)} ms | avg ${res.avgMs.toFixed(3)} ms | p99 ${p99} | max ${res.maxMs.toFixed(3)} ms | loss ${res.lossPercent.toFixed(2).replace(/\.00$/, "")}%`,
	]);
}

export const netLatency: ToolSpec = {
	name: "net_latency",
	summary: "Measure round-trip latency (min/avg/p99/max RTT and loss) using ping or sockperf.",
	args: [
		{ name: "from", type: "string", required: true, help: "source host name" },
		{ name: "to", type: "string", required: true, help: "destination IP, hostname, or configured host name" },
		{ name: "tool", type: "string", required: false, help: "ping (default) or sockperf" },
		{ name: "seconds", type: "number", required: false, help: `duration in seconds (1..${MAX_SECONDS}), default ${DEFAULT_SECONDS}` },
		{ name: "netns", type: "string", required: false, help: "optional Linux netns on source host" },
	],
	async run(args, ctx) {
		const netCtx = ctx as NetToolContext;
		const fromName = String(args.from ?? "").trim();
		const toRaw = String(args.to ?? "").trim();
		const toolRaw = String(args.tool ?? "ping").trim().toLowerCase();
		if (toolRaw !== "ping" && toolRaw !== "sockperf") {
			return { ok: false, text: 'tool must be "ping" or "sockperf".' };
		}
		const fromRes = resolveHost(fromName, netCtx);
		if (!fromRes.ok) return { ok: false, text: fromRes.error };
		if (!toRaw) return { ok: false, text: "Give a target address (to)." };

		const toHost = netCtx.hosts?.[toRaw];
		const target = toHost?.ssh ?? toRaw;
		const targetErr = validateSafeIdent(target, "destination");
		if (targetErr) return { ok: false, text: targetErr };

		const netns = args.netns ? String(args.netns).trim() : undefined;
		if (netns) {
			const nsErr = validateSafeIdent(netns, "netns");
			if (nsErr) return { ok: false, text: nsErr };
		}

		const rawSec = Number(args.seconds ?? DEFAULT_SECONDS);
		const seconds = Number.isFinite(rawSec) && rawSec > 0 ? Math.min(Math.round(rawSec), MAX_SECONDS) : DEFAULT_SECONDS;

		let cmd: string;
		if (toolRaw === "sockperf") {
			cmd = `sockperf ping-pong -i ${shellQuote(target)} -t ${seconds} --full-rtt`;
		} else if (!fromRes.host.ssh && process.platform === "win32") {
			cmd = `ping -n ${Math.max(1, seconds)} ${target}`;
		} else {
			const count = Math.max(1, seconds * 5);
			cmd = `ping -c ${count} -i 0.2 ${shellQuote(target)}`;
		}
		if (netns) cmd = `ip netns exec ${netns} ${cmd}`;

		const approved = consumeHostApproval(netCtx);
		const gate = await checkNetCommandSafety(fromName, cmd, netCtx, approved);
		if (!gate.ok) return gate;

		const res = await runOnHost(fromRes.host, cmd, ctx, (seconds + 15) * 1000);
		if (res.timedOut) return { ok: false, text: `${toolRaw} timed out after ${seconds + 15} s.` };
		const combined = [res.stdout, res.stderr].filter(Boolean).join("\n");
		const parsed = toolRaw === "sockperf" ? parseSockperfOutput(combined) : parsePingOutput(combined);
		if (!parsed) {
			return { ok: false, text: `Could not parse ${toolRaw} output (exit ${res.code ?? "none"}): ${combined.slice(0, 300)}` };
		}

		const id = nextNetId(netCtx, "latency");
		const netResult: NetLatencyResult = {
			kind: "latency",
			id,
			from: fromName,
			to: toRaw,
			tool: toolRaw,
			seconds,
			...parsed,
		};
		storeNetResult(netCtx, netResult);
		return { ok: true, text: formatLatencyReply(netResult), netResult };
	},
};
