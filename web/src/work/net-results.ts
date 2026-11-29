import type { TreeNode } from "../../../src/shared/api.ts";
import type {
	NetCaptureFlow,
	NetCounterDelta,
	NetIperfResult,
	NetResult,
} from "../../../src/shared/net.ts";

export interface SavedNetRun {
	version: 1;
	name: string;
	savedAt: string;
	task?: string;
	hosts?: string[];
	result: NetResult;
}

export interface ThroughputPoint {
	sec: number;
	gbps: number;
}

export interface ThroughputSeries {
	label: string;
	points: ThroughputPoint[];
}

export interface CompareBar {
	label: string;
	unit: string;
	a: number;
	b: number;
}

export interface CompareMetricRow {
	label: string;
	unit: string;
	a: number;
	b: number;
	diff: number;
	pctChange: number | null;
}

export interface CompareCounterRow {
	host: string;
	iface: string;
	name: string;
	aDelta: number | null;
	bDelta: number | null;
	diff: number | null;
	priority: boolean;
}

export interface RunComparison {
	aLabel: string;
	bLabel: string;
	totals: CompareBar[];
	seriesA: ThroughputSeries[];
	seriesB: ThroughputSeries[];
	metrics: CompareMetricRow[];
	counters: CompareCounterRow[];
}

export function isNetResultPath(filePath: string): boolean {
	const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
	return /^net-results\/[^/]+\.json$/i.test(normalized);
}

export function sanitizeRunName(name: string): string {
	return name.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "run";
}

export function defaultSavedRunName(result: NetResult, now = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
	return `${result.kind}-${stamp}`;
}

export function hostsFromResult(result: NetResult): string[] {
	switch (result.kind) {
		case "iperf": return [result.client, result.server].filter(Boolean);
		case "counters": return result.hosts;
		case "capture": return [result.host].filter(Boolean);
		case "latency": return [result.from, result.to].filter(Boolean);
		case "expect": return [];
	}
}

export function buildSavedRunJson(
	result: NetResult,
	meta: { name: string; savedAt?: string; task?: string; hosts?: string[] },
): string {
	const payload: SavedNetRun = {
		version: 1,
		name: meta.name.trim() || defaultSavedRunName(result),
		savedAt: meta.savedAt ?? new Date().toISOString(),
		...(meta.task ? { task: meta.task } : {}),
		hosts: meta.hosts && meta.hosts.length > 0 ? meta.hosts : hostsFromResult(result),
		result,
	};
	return JSON.stringify(payload, null, "\t") + "\n";
}

function isNetResult(value: unknown): value is NetResult {
	if (!value || typeof value !== "object") return false;
	const kind = (value as { kind?: unknown }).kind;
	return kind === "iperf" || kind === "counters" || kind === "capture" || kind === "latency" || kind === "expect";
}

export function parseSavedRun(text: string): SavedNetRun | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const obj = parsed as Record<string, unknown>;
	if (isNetResult(obj.result)) {
		return {
			version: 1,
			name: typeof obj.name === "string" && obj.name ? obj.name : obj.result.id,
			savedAt: typeof obj.savedAt === "string" ? obj.savedAt : "",
			...(typeof obj.task === "string" ? { task: obj.task } : {}),
			...(Array.isArray(obj.hosts) ? { hosts: obj.hosts.filter((h): h is string => typeof h === "string") } : {}),
			result: obj.result,
		};
	}
	if (isNetResult(parsed)) {
		return {
			version: 1,
			name: parsed.id,
			savedAt: "",
			hosts: hostsFromResult(parsed),
			result: parsed,
		};
	}
	return null;
}

export function formatBytes(bytes: number): string {
	if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
	if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(2)} MB`;
	if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
	return `${bytes} B`;
}

export function formatRateMbpsOrGbps(bytes: number, seconds: number): string {
	if (seconds <= 0) return "0 Mbit/s";
	const gbps = (bytes * 8) / seconds / 1e9;
	if (gbps >= 1) return `${gbps.toFixed(2)} Gbit/s`;
	return `${(gbps * 1000).toFixed(1)} Mbit/s`;
}

export function isDropOrErrorCounter(counter: NetCounterDelta): boolean {
	if (counter.priority) return true;
	return /(?:drop|err|discard|fail|miss|overrun|fifo|crc|abort|collision)/i.test(counter.name);
}

export function summarizeNetResult(result: NetResult): string {
	switch (result.kind) {
		case "iperf": {
			const parts = [`${result.totalGbps.toFixed(1)} Gbit/s`, result.protocol.toUpperCase()];
			if (result.protocol === "tcp" && result.retransmits !== undefined) parts.push(`${result.retransmits} retrans`);
			if (result.protocol === "udp" && result.lostPercent !== undefined) parts.push(`${result.lostPercent.toFixed(2)}% loss`);
			parts.push(`${result.client} -> ${result.server}`);
			return parts.join(" · ");
		}
		case "counters": {
			const bad = result.changes.filter(isDropOrErrorCounter).length;
			const parts = [`${result.changes.length} changed`];
			if (bad > 0) parts.push(`${bad} drops/errors`);
			if (result.hosts.length > 0) parts.push(result.hosts.join(", "));
			return parts.join(" · ");
		}
		case "capture": {
			const rate = formatRateMbpsOrGbps(result.bytes, result.seconds);
			return `${result.packets} pkts · ${rate} · ${result.flows.length} flows · ${result.host}:${result.iface}`;
		}
		case "latency": {
			const parts = [`${result.avgMs.toFixed(2)} ms avg`];
			if (result.p99Ms !== undefined) parts.push(`p99 ${result.p99Ms.toFixed(2)} ms`);
			parts.push(`${result.lossPercent.toFixed(1)}% loss`);
			parts.push(`${result.from} -> ${result.to}`);
			return parts.join(" · ");
		}
		case "expect": {
			const failed = result.rules.filter(r => !r.passed).length;
			return result.passed
				? `PASS · ${result.rules.length} rule${result.rules.length === 1 ? "" : "s"}`
				: `FAIL · ${failed}/${result.rules.length} failed`;
		}
	}
}

function extractIperfPerStream(result: NetIperfResult): ThroughputSeries[] | null {
	const raw = result.raw as { intervals?: Array<{ streams?: Array<{ socket?: number; start?: number; end?: number; bits_per_second?: number }> }> } | undefined;
	if (!raw?.intervals || raw.intervals.length === 0) return null;
	const byStream = new Map<string, ThroughputPoint[]>();
	for (const interval of raw.intervals) {
		const streams = interval.streams;
		if (!Array.isArray(streams) || streams.length === 0) continue;
		for (let i = 0; i < streams.length; i++) {
			const s = streams[i]!;
			const label = `Stream ${s.socket ?? i + 1}`;
			const list = byStream.get(label) ?? [];
			const sec = typeof s.end === "number" ? s.end : typeof s.start === "number" ? s.start : list.length + 1;
			const gbps = typeof s.bits_per_second === "number" ? s.bits_per_second / 1e9 : 0;
			list.push({ sec, gbps });
			byStream.set(label, list);
		}
	}
	if (byStream.size === 0) return null;
	return [...byStream.entries()].map(([label, points]) => ({ label, points }));
}

export function extractThroughputSeries(result: NetResult): ThroughputSeries[] {
	if (result.kind === "iperf") {
		const perStream = extractIperfPerStream(result);
		if (perStream) return perStream;
		if (result.intervals.length === 0) return [];
		return [{
			label: `${result.client} -> ${result.server}`,
			points: result.intervals.map(i => ({ sec: i.endSec, gbps: i.gbps })),
		}];
	}
	if (result.kind === "capture" && result.ratePer100ms.length > 0) {
		return [{
			label: `${result.host}:${result.iface}`,
			points: result.ratePer100ms.map(b => ({
				sec: b.bucketMs / 1000,
				gbps: (b.bytes * 8) / 0.1 / 1e9,
			})),
		}];
	}
	return [];
}

export function visibleFlows(flows: NetCaptureFlow[], cap = 20): { rows: NetCaptureFlow[]; hiddenCount: number } {
	if (flows.length <= cap) return { rows: flows, hiddenCount: 0 };
	return { rows: flows.slice(0, cap), hiddenCount: flows.length - cap };
}

export function listNetResultFiles(tree: TreeNode[], excludePath?: string): string[] {
	const results: string[] = [];
	const exclude = excludePath?.replace(/\\/g, "/");
	function walk(nodes: TreeNode[]): void {
		for (const node of nodes) {
			if (node.children) {
				walk(node.children);
			} else if (isNetResultPath(node.path) && node.path.replace(/\\/g, "/") !== exclude) {
				results.push(node.path.replace(/\\/g, "/"));
			}
		}
	}
	walk(tree);
	return results.sort((a, b) => a.localeCompare(b));
}

function makeMetric(label: string, unit: string, a: number, b: number): CompareMetricRow {
	const diff = b - a;
	const pctChange = a === 0 ? null : (diff / Math.abs(a)) * 100;
	return { label, unit, a, b, diff, pctChange };
}

function totalSeriesForRun(run: SavedNetRun, label: string): ThroughputSeries[] {
	const r = run.result;
	if (r.kind === "iperf" && r.intervals.length > 0) {
		return [{ label, points: r.intervals.map(i => ({ sec: i.endSec, gbps: i.gbps })) }];
	}
	const extracted = extractThroughputSeries(r);
	return extracted.map((s, idx) => ({ ...s, label: extracted.length === 1 ? label : `${label} (${idx + 1})` }));
}

export function compareRuns(a: SavedNetRun, b: SavedNetRun): RunComparison {
	const aLabel = a.name || "Run A";
	const bLabel = b.name || "Run B";
	const totals: CompareBar[] = [];
	const metrics: CompareMetricRow[] = [];
	const counters: CompareCounterRow[] = [];

	if (a.result.kind === "iperf" && b.result.kind === "iperf") {
		totals.push({ label: "Throughput", unit: "Gbit/s", a: a.result.totalGbps, b: b.result.totalGbps });
		metrics.push(makeMetric("Throughput", "Gbit/s", a.result.totalGbps, b.result.totalGbps));
		if (a.result.retransmits !== undefined || b.result.retransmits !== undefined) {
			metrics.push(makeMetric("Retransmits", "", a.result.retransmits ?? 0, b.result.retransmits ?? 0));
		}
		if (a.result.jitterMs !== undefined || b.result.jitterMs !== undefined) {
			metrics.push(makeMetric("Jitter", "ms", a.result.jitterMs ?? 0, b.result.jitterMs ?? 0));
		}
		if (a.result.lostPercent !== undefined || b.result.lostPercent !== undefined) {
			metrics.push(makeMetric("Loss", "%", a.result.lostPercent ?? 0, b.result.lostPercent ?? 0));
		}
	} else if (a.result.kind === "latency" && b.result.kind === "latency") {
		totals.push({ label: "Avg RTT", unit: "ms", a: a.result.avgMs, b: b.result.avgMs });
		metrics.push(makeMetric("Min RTT", "ms", a.result.minMs, b.result.minMs));
		metrics.push(makeMetric("Avg RTT", "ms", a.result.avgMs, b.result.avgMs));
		if (a.result.p99Ms !== undefined || b.result.p99Ms !== undefined) {
			metrics.push(makeMetric("p99 RTT", "ms", a.result.p99Ms ?? 0, b.result.p99Ms ?? 0));
		}
		metrics.push(makeMetric("Loss", "%", a.result.lossPercent, b.result.lossPercent));
	} else if (a.result.kind === "capture" && b.result.kind === "capture") {
		const aGbps = a.result.seconds > 0 ? (a.result.bytes * 8) / a.result.seconds / 1e9 : 0;
		const bGbps = b.result.seconds > 0 ? (b.result.bytes * 8) / b.result.seconds / 1e9 : 0;
		totals.push({ label: "Rate", unit: "Gbit/s", a: aGbps, b: bGbps });
		metrics.push(makeMetric("Packets", "", a.result.packets, b.result.packets));
		metrics.push(makeMetric("Rate", "Gbit/s", aGbps, bGbps));
		metrics.push(makeMetric("Reordering", "", a.result.reordering, b.result.reordering));
		metrics.push(makeMetric("Malformed", "", a.result.malformed, b.result.malformed));
	} else if (a.result.kind === "counters" && b.result.kind === "counters") {
		totals.push({ label: "Changed counters", unit: "", a: a.result.changes.length, b: b.result.changes.length });
		const aBad = a.result.changes.filter(isDropOrErrorCounter).length;
		const bBad = b.result.changes.filter(isDropOrErrorCounter).length;
		metrics.push(makeMetric("Changed counters", "", a.result.changes.length, b.result.changes.length));
		metrics.push(makeMetric("Drops / errors", "", aBad, bBad));
	}

	if (a.result.kind === "counters" && b.result.kind === "counters") {
		const map = new Map<string, CompareCounterRow>();
		for (const c of a.result.changes) {
			const key = `${c.host}\0${c.iface}\0${c.name}`;
			map.set(key, {
				host: c.host,
				iface: c.iface,
				name: c.name,
				aDelta: c.delta,
				bDelta: null,
				diff: null,
				priority: isDropOrErrorCounter(c),
			});
		}
		for (const c of b.result.changes) {
			const key = `${c.host}\0${c.iface}\0${c.name}`;
			const existing = map.get(key);
			if (existing) {
				existing.bDelta = c.delta;
				existing.diff = c.delta - (existing.aDelta ?? 0);
				existing.priority = existing.priority || isDropOrErrorCounter(c);
			} else {
				map.set(key, {
					host: c.host,
					iface: c.iface,
					name: c.name,
					aDelta: null,
					bDelta: c.delta,
					diff: null,
					priority: isDropOrErrorCounter(c),
				});
			}
		}
		counters.push(...map.values());
	}

	return {
		aLabel,
		bLabel,
		totals,
		seriesA: totalSeriesForRun(a, aLabel),
		seriesB: totalSeriesForRun(b, bLabel),
		metrics,
		counters,
	};
}
