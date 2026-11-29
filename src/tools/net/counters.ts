import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { NetCounterDelta, NetCountersResult } from "../../shared/net.ts";
import type { ToolSpec } from "../../types.ts";
import { resolveHost, runOnHost } from "../hosts/index.ts";
import {
	capLines,
	checkNetCommandSafety,
	consumeHostApproval,
	nextNetId,
	storeNetResult,
	validateSafeIdent,
	type NetToolContext,
} from "./shared.ts";

const PRIORITY_RE = /drop|discard|err|fail|miss|over|fifo|crc|out_of_buffer|pause|overflow|underflow/i;

interface CounterSnapshot {
	timestampMs: number;
	values: Record<string, Record<string, Record<string, number>>>;
}

export function parseEthtoolOutput(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const line of text.split(/\r?\n/)) {
		const m = /^\s*([a-zA-Z0-9_.:-]+)\s*:\s*(-?\d+)\s*$/.exec(line);
		if (!m) continue;
		const val = Number(m[2]);
		if (Number.isFinite(val)) out[m[1]!] = val;
	}
	return out;
}

export function parseSysfsStats(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const line of text.split(/\r?\n/)) {
		const m = /\/([^/:]+):(-?\d+)\s*$/.exec(line.trim());
		if (!m) continue;
		const val = Number(m[2]);
		if (Number.isFinite(val)) out[m[1]!] = val;
	}
	return out;
}

export function parseIpLinkOutput(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length - 1; i++) {
		const head = lines[i]!.trim();
		const m = /^(RX|TX):\s+(.+)$/.exec(head);
		if (!m) continue;
		const dir = m[1]!.toLowerCase();
		const cols = m[2]!.trim().split(/\s+/);
		const vals = lines[i + 1]!.trim().split(/\s+/);
		for (let j = 0; j < Math.min(cols.length, vals.length); j++) {
			const num = Number(vals[j]);
			if (Number.isFinite(num)) {
				out[`ip_${dir}_${cols[j]}`] = num;
			}
		}
	}
	return out;
}

function splitCsv(raw: string): string[] {
	return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function snapshotPath(workspace: string): string {
	return path.join(workspace, ".agentbench", "net-counters.json");
}

async function readSnapshot(workspace: string): Promise<CounterSnapshot | null> {
	try {
		return JSON.parse(await readFile(snapshotPath(workspace), "utf8")) as CounterSnapshot;
	} catch {
		return null;
	}
}

async function writeSnapshot(workspace: string, snap: CounterSnapshot): Promise<void> {
	const file = snapshotPath(workspace);
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, JSON.stringify(snap, null, "\t") + "\n", "utf8");
}

async function collectIfaceCounters(
	hostName: string,
	iface: string,
	ctx: NetToolContext,
	approved: boolean,
): Promise<{ ok: true; counters: Record<string, number> } | { ok: false; text: string }> {
	const resolved = resolveHost(hostName, ctx);
	if (!resolved.ok) return { ok: false, text: resolved.error };
	const counters: Record<string, number> = {};

	const ethCmd = `ethtool -S ${iface}`;
	const ethGate = await checkNetCommandSafety(hostName, ethCmd, ctx, approved);
	if (!ethGate.ok) return ethGate;
	const ethRes = await runOnHost(resolved.host, ethCmd, ctx, 15_000);
	if (!ethRes.timedOut && ethRes.code === 0) {
		Object.assign(counters, parseEthtoolOutput(ethRes.stdout));
	} else {
		const sysCmd = `grep "" /sys/class/net/${iface}/statistics/*`;
		const sysGate = await checkNetCommandSafety(hostName, sysCmd, ctx, approved);
		if (!sysGate.ok) return sysGate;
		const sysRes = await runOnHost(resolved.host, sysCmd, ctx, 10_000);
		if (!sysRes.timedOut && sysRes.code === 0) {
			Object.assign(counters, parseSysfsStats(sysRes.stdout));
		}
	}

	const ipCmd = `ip -s link show dev ${iface}`;
	const ipGate = await checkNetCommandSafety(hostName, ipCmd, ctx, approved);
	if (!ipGate.ok) return ipGate;
	const ipRes = await runOnHost(resolved.host, ipCmd, ctx, 15_000);
	if (!ipRes.timedOut && ipRes.code === 0) {
		Object.assign(counters, parseIpLinkOutput(ipRes.stdout));
	}

	if (Object.keys(counters).length === 0) {
		return { ok: false, text: `Could not read counters for ${hostName}:${iface}.` };
	}
	return { ok: true, counters };
}

function formatCountersReply(res: NetCountersResult): string {
	if (res.action === "start") {
		return `[${res.id}] Counter snapshot started for ${res.hosts.join(", ")} (${res.ifaces.join(", ")}).`;
	}
	const lines: string[] = [
		`[${res.id}] Counter deltas (${(res.elapsedSec ?? 0).toFixed(2)} s, ${res.changes.length} changed):`,
	];
	if (res.changes.length === 0) {
		lines.push("No counters changed.");
		return lines.join("\n");
	}
	for (const c of res.changes) {
		const tag = c.priority ? "[!] " : "    ";
		const sign = c.delta > 0 ? "+" : "";
		lines.push(`${tag}${c.host}:${c.iface} ${c.name}: ${sign}${c.delta} (${c.ratePerSec.toFixed(1)}/s)`);
	}
	return capLines(lines);
}

export const netCounters: ToolSpec = {
	name: "net_counters",
	summary: "Snapshot ethtool -S / sysfs and ip -s link counters (start/stop) and return changed counters, drops/errors first.",
	args: [
		{ name: "hosts", type: "string", required: true, help: "comma-separated host names" },
		{ name: "ifaces", type: "string", required: true, help: "comma-separated interface names" },
		{ name: "action", type: "string", required: true, help: "start or stop" },
	],
	async run(args, ctx) {
		const netCtx = ctx as NetToolContext;
		const hosts = splitCsv(String(args.hosts ?? ""));
		const ifaces = splitCsv(String(args.ifaces ?? ""));
		const action = String(args.action ?? "").trim().toLowerCase();
		if (hosts.length === 0) return { ok: false, text: "Give at least one host." };
		if (ifaces.length === 0) return { ok: false, text: "Give at least one interface." };
		if (action !== "start" && action !== "stop") {
			return { ok: false, text: 'action must be "start" or "stop".' };
		}
		for (const iface of ifaces) {
			const err = validateSafeIdent(iface, "interface");
			if (err) return { ok: false, text: err };
		}

		const pairs: Array<{ host: string; iface: string }> = [];
		if (ifaces.length === hosts.length && hosts.length > 1) {
			for (let i = 0; i < hosts.length; i++) pairs.push({ host: hosts[i]!, iface: ifaces[i]! });
		} else {
			for (const host of hosts) {
				for (const iface of ifaces) pairs.push({ host, iface });
			}
		}

		const approved = consumeHostApproval(netCtx);
		const snap: CounterSnapshot = { timestampMs: Date.now(), values: {} };
		for (const { host, iface } of pairs) {
			const res = await collectIfaceCounters(host, iface, netCtx, approved);
			if (!res.ok) return { ok: false, text: res.text };
			snap.values[host] ??= {};
			snap.values[host]![iface] = res.counters;
		}

		if (action === "start") {
			await writeSnapshot(ctx.workspace, snap);
			const id = nextNetId(netCtx, "counters");
			const netResult: NetCountersResult = {
				kind: "counters",
				id,
				hosts,
				ifaces,
				action: "start",
				changes: [],
			};
			storeNetResult(netCtx, netResult);
			return { ok: true, text: formatCountersReply(netResult), netResult };
		}

		const beforeSnap = await readSnapshot(ctx.workspace);
		if (!beforeSnap) {
			return { ok: false, text: 'No baseline snapshot found. Run net_counters with action: "start" first.' };
		}
		const elapsedSec = Math.max(0.001, (snap.timestampMs - beforeSnap.timestampMs) / 1000);
		const changes: NetCounterDelta[] = [];

		for (const { host, iface } of pairs) {
			const afterMap = snap.values[host]?.[iface] ?? {};
			const beforeMap = beforeSnap.values[host]?.[iface] ?? {};
			for (const [name, afterVal] of Object.entries(afterMap)) {
				const beforeVal = beforeMap[name] ?? 0;
				const delta = afterVal - beforeVal;
				if (delta === 0) continue;
				changes.push({
					host,
					iface,
					name,
					before: beforeVal,
					after: afterVal,
					delta,
					ratePerSec: delta / elapsedSec,
					priority: PRIORITY_RE.test(name),
				});
			}
		}

		changes.sort((a, b) => {
			if (a.priority !== b.priority) return a.priority ? -1 : 1;
			return Math.abs(b.delta) - Math.abs(a.delta) || a.name.localeCompare(b.name);
		});

		const id = nextNetId(netCtx, "counters");
		const netResult: NetCountersResult = {
			kind: "counters",
			id,
			hosts,
			ifaces,
			action: "stop",
			elapsedSec,
			changes,
		};
		storeNetResult(netCtx, netResult);
		return { ok: true, text: formatCountersReply(netResult), netResult };
	},
};
