import { stat } from "node:fs/promises";
import { formatVcdValue, readVcdHeader, resolveProjectFile, streamFrames, toTicks, type VcdSignal } from "./vcd.ts";

const MAX_FAILURE_VCD_BYTES = 2 * 1024 * 1024;
const MAX_SIGNALS = 10;
const leaf = (name: string) => name.split(".").at(-1)!;
const clockName = /(?:^|_)(?:[a-z]{0,3}clk|clock)(?:_|$)/i;

interface Snapshot {
	time: number;
	values: Map<string, string>;
}

/** Sample the failure timestamp and the closest available context, with values after each VCD timestamp. */
export async function waveformFailureContext(workspace: string, vcdPath: string, reportedTime: string, diagnostic: string): Promise<string | undefined> {
	const file = await resolveProjectFile(workspace, vcdPath);
	const info = await stat(file);
	if (!info.isFile() || info.size > MAX_FAILURE_VCD_BYTES) return undefined;
	const header = await readVcdHeader(file);
	const time = toTicks(reportedTime.toLowerCase(), header.timescale);
	if (!Number.isFinite(time) || time > Number.MAX_SAFE_INTEGER) return undefined;

	// Keep the shortest name for aliases. Parameters are constant metadata outside the signal sample.
	const byId = new Map<string, VcdSignal>();
	const shared = new Set<string>();
	for (const signal of header.signals) {
		if (signal.type === "parameter") continue;
		const existing = byId.get(signal.id);
		if (existing) shared.add(signal.id);
		if (!existing || signal.name.length < existing.name.length) byId.set(signal.id, signal);
	}
	const signals = [...byId.values()];
	const clocks = signals.filter(signal => signal.width === 1 && clockName.test(leaf(signal.name)));
	const clock = clocks.length === 1 ? clocks[0] : undefined;
	const values = new Map<string, string>();
	const sample = (stamp: number): Snapshot => ({ time: stamp, values: new Map(values) });
	const edges: Snapshot[] = [];
	let duration = 0;
	let previous = -1;
	let before: Snapshot | undefined;
	let at: Snapshot | undefined;
	let after: Snapshot | undefined;
	for await (const frame of streamFrames(file, signals, stamp => { duration = stamp; })) {
		if (!at && frame.time >= time && previous >= 0) before = sample(previous);
		if (!at && frame.time > time) at = sample(time);
		const rose = clock && values.get(clock.id) === "0" && frame.changes.get(clock.id) === "1";
		for (const [id, value] of frame.changes) values.set(id, value);
		if (frame.time > time) {
			after = sample(frame.time);
			break;
		}
		if (frame.time === time) at = sample(time);
		else if (rose) {
			edges.push(sample(frame.time));
			if (edges.length > 2) edges.shift();
		}
		previous = frame.time;
	}
	if (duration < time || !values.size) return undefined;
	if (!at && previous >= 0) {
		before = sample(previous);
		at = sample(time);
	}
	if (!at) return undefined;
	const rows = [...new Map([...edges, before, at, after].filter(row => row !== undefined).map(row => [row.time, row])).values()];
	const words = new Set(diagnostic.toLowerCase().match(/[a-z_]\w*/g));
	const priority = (signal: VcdSignal): number => {
		const name = leaf(signal.name).toLowerCase();
		if (clock === signal) return 0;
		if (words.has(name) || /(?:^|_)(?:expected|actual)(?:_|$)/.test(name)) return 1;
		if (shared.has(signal.id) || /^(?:rst|reset)(?:_|$)/.test(name)) return 2;
		if (rows.some(row => row.values.get(signal.id) !== rows[0]?.values.get(signal.id))) {
			if (/(?:^|_)(?:state|count|counter)(?:_|$)/.test(name)) return name.endsWith("_next") ? 4 : 3;
			return 4;
		}
		return 5;
	};
	const selected = signals.filter(signal => rows.some(row => row.values.has(signal.id)))
		.sort((a, b) => priority(a) - priority(b)).slice(0, MAX_SIGNALS);
	if (!selected.length) return undefined;
	const headerText = `VCD trace near time ${reportedTime} (${vcdPath}, one tick = ${header.timescale})`;
	const columns = ["tick", ...selected.map(signal => signal.name.slice(-64))].join(" | ");
	const body = rows.map(row => [
		`${row.time}${row === at ? " (failure)" : ""}`,
		...selected.map(signal => formatVcdValue(row.values.get(signal.id) ?? "x").slice(0, 32)),
	].join(" | "));
	return [headerText, columns, ...body].join("\n");
}

/**
 * The period of the waveform's single clock in nanoseconds, from the first three rising edges, or undefined when
 * there is no unique clock, the edges are not evenly spaced, or the file is too large. Lets a hint tell whether
 * mismatch timestamps are consecutive clock edges.
 */
export async function vcdClockPeriodNs(workspace: string, vcdPath: string): Promise<number | undefined> {
	const file = await resolveProjectFile(workspace, vcdPath);
	if (!(await stat(file)).isFile() || (await stat(file)).size > MAX_FAILURE_VCD_BYTES) return undefined;
	const header = await readVcdHeader(file);
	const clocks = header.signals.filter(signal => signal.type !== "parameter" && signal.width === 1 && clockName.test(leaf(signal.name)));
	if (new Set(clocks.map(signal => signal.id)).size !== 1) return undefined;
	const clock = clocks[0]!;
	const rises: number[] = [];
	let level: string | undefined;
	for await (const frame of streamFrames(file, [clock], undefined)) {
		const next = frame.changes.get(clock.id);
		if (next !== undefined && level === "0" && next === "1") rises.push(frame.time);
		if (next !== undefined) level = next;
		if (rises.length === 3) break;
	}
	if (rises.length < 3 || rises[1]! - rises[0]! !== rises[2]! - rises[1]!) return undefined;
	const perNs = toTicks("1ns", header.timescale);
	return perNs > 0 && Number.isFinite(perNs) ? (rises[1]! - rises[0]!) / perNs : undefined;
}
