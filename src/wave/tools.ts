// Agent tools (wave_signals, wave_window, wave_find, wave_diff) and the Wave tab's HTTP page loader.
import type { ToolSpec } from "../types.ts";
import { diffWaveforms } from "./diff.ts";
import { parseCondition } from "./expression.ts";
import {
	formatVcdValue,
	readVcdHeader,
	resolveProjectFile,
	selectSignals,
	streamFrames,
	toTicks,
	type VcdSignal,
} from "./vcd.ts";

const MAX_WINDOW_ROWS = 60;
const MAX_PAGE_CHANGES = 20000;

/** Format a tick count in the VCD file's own unit (e.g. 3 ticks at "10 ps" is "30 ps"). */
function formatPhysicalTime(time: number, scale: string): string {
	const match = /^\s*(\d+)\s*([a-z]+)\s*$/i.exec(scale);
	return match ? `${time * Number(match[1])} ${match[2]}` : `${time} ticks`;
}

function parseSignalList(raw: string): string[] {
	return raw.split(",").map(name => name.trim()).filter(Boolean);
}

function parseInterval(from: string, to: string, scale: string): { start: number; end: number } {
	const start = toTicks(from || "0", scale);
	const end = to ? toTicks(to, scale) : Infinity;
	if (end < start) throw Error("End precedes start.");
	return { start, end };
}

function argText(args: Record<string, unknown>, key: string): string {
	return String(args[key] ?? "");
}

function applyFrameToState(
	state: Map<string, string>,
	selected: VcdSignal[],
	changes: Map<string, string>,
	keyNames?: string[],
): void {
	selected.forEach((signal, index) => {
		const raw = changes.get(signal.id);
		if (raw !== undefined) {
			state.set(keyNames?.[index] ?? signal.name, raw);
		}
	});
}

function formatMatch(fileArg: string, time: number, timescale: string, selected: VcdSignal[], exprNames: string[], state: Map<string, string>): string {
	const values = selected
		.map((signal, index) => signal.name + "=" + formatVcdValue(state.get(exprNames[index]!) ?? "x"))
		.join(" ");
	return `${fileArg}#t=${time} (${formatPhysicalTime(time, timescale)})\n${values}`;
}

async function runWaveTool(fn: () => Promise<string>): Promise<{ ok: boolean; text: string }> {
	try {
		return { ok: true, text: await fn() };
	} catch (error) {
		return { ok: false, text: (error as Error).message };
	}
}

/** Load one paged slice of VCD changes for the Wave tab UI. */
export async function wavePage(folder: string, query: URLSearchParams) {
	const file = await resolveProjectFile(folder, query.get("path") ?? "");
	const vcdHeader = await readVcdHeader(file);
	const signals = selectSignals(vcdHeader, parseSignalList(query.get("signals") ?? ""));
	const { start, end } = parseInterval(query.get("from") ?? "", query.get("to") ?? "", vcdHeader.timescale);
	let duration = 0;
	let truncated = false;
	const changes: { time: number; id: string; value: string }[] = [];
	const initial: Record<string, string> = Object.create(null);

	for await (const frame of streamFrames(file, signals, time => { duration = time; })) {
		if (frame.time > end) continue;
		for (const [id, raw] of frame.changes) {
			if (frame.time < start) {
				initial[id] = formatVcdValue(raw);
			} else if (changes.length < MAX_PAGE_CHANGES) {
				changes.push({ time: frame.time, id, value: formatVcdValue(raw) });
			} else {
				truncated = true;
			}
		}
	}
	return { ...vcdHeader, duration, changes, initial, truncated };
}

const waveSignalsTool: ToolSpec = {
	name: "wave_signals",
	summary: "List VCD signal paths and widths.",
	args: [
		{ name: "file", type: "string", required: true, help: "VCD project path (good run for diff)" },
		{ name: "match", type: "string", required: false, help: "signal path substring" },
	],
	run: (args, ctx) => runWaveTool(async () => {
		const file = await resolveProjectFile(ctx.workspace, argText(args, "file"));
		const vcdHeader = await readVcdHeader(file);
		const filter = argText(args, "match");
		return vcdHeader.signals
			.filter(signal => signal.name.includes(filter))
			.slice(0, 200)
			.map(signal => `${signal.name} ${signal.width} bits ${signal.range}`)
			.join("\n");
	}),
};

const waveWindowTool: ToolSpec = {
	name: "wave_window",
	summary: "Show changes over a time interval.",
	args: [
		{ name: "file", type: "string", required: true, help: "VCD project path (good run for diff)" },
		{ name: "signals", type: "string", required: true, help: "comma-separated signal names" },
		{ name: "from", type: "string", required: true, help: "start in ticks or physical time" },
		{ name: "to", type: "string", required: true, help: "end in ticks or physical time" },
	],
	run: (args, ctx) => runWaveTool(async () => {
		const file = await resolveProjectFile(ctx.workspace, argText(args, "file"));
		const vcdHeader = await readVcdHeader(file);
		const selected = selectSignals(vcdHeader, parseSignalList(argText(args, "signals")));
		const { start, end } = parseInterval(argText(args, "from"), argText(args, "to"), vcdHeader.timescale);
		const state = new Map<string, string>();
		const rows = [`time (ticks x ${formatPhysicalTime(1, vcdHeader.timescale)})\t${selected.map(signal => signal.name).join("\t")}`];
		let count = 0;

		for await (const frame of streamFrames(file, selected)) {
			if (frame.time > end) break;
			applyFrameToState(state, selected, frame.changes);
			if (frame.time < start) continue;
			if (++count <= MAX_WINDOW_ROWS) {
				const values = selected.map(signal => formatVcdValue(state.get(signal.name) ?? "x"));
				rows.push(frame.time + "\t" + values.join("\t"));
			}
		}
		if (count > MAX_WINDOW_ROWS) rows.push((count - MAX_WINDOW_ROWS) + " rows cut.");
		return rows.join("\n");
	}),
};

const waveFindTool: ToolSpec = {
	name: "wave_find",
	summary: "Find the first time a signal condition holds.",
	args: [
		{ name: "file", type: "string", required: true, help: "VCD project path (good run for diff)" },
		{ name: "expr", type: "string", required: true, help: "condition, e.g. rose(clk) && valid" },
		{ name: "after", type: "string", required: false, help: "earliest time" },
	],
	run: (args, ctx) => runWaveTool(async () => {
		const fileArg = argText(args, "file");
		const file = await resolveProjectFile(ctx.workspace, fileArg);
		const vcdHeader = await readVcdHeader(file);
		const condition = parseCondition(argText(args, "expr"));
		const selected = selectSignals(vcdHeader, condition.names);
		const { start } = parseInterval(argText(args, "after"), "", vcdHeader.timescale);
		const state = new Map<string, string>();
		let checkedStart = false;
		let duration = 0;

		if (!selected.length && condition.evaluate(state, state)) {
			return fileArg + "#t=" + start;
		}
		for await (const frame of streamFrames(file, selected, time => { duration = time; })) {
			if (!checkedStart && frame.time >= start) {
				checkedStart = true;
				if (frame.time > start && condition.evaluate(state, state)) {
					return formatMatch(fileArg, start, vcdHeader.timescale, selected, condition.names, state);
				}
			}
			const previous = new Map(state);
			applyFrameToState(state, selected, frame.changes, condition.names);
			if (frame.time < start) continue;
			if (condition.evaluate(state, previous)) {
				return formatMatch(fileArg, frame.time, vcdHeader.timescale, selected, condition.names, state);
			}
		}
		if (!checkedStart && start <= duration && condition.evaluate(state, state)) {
			return formatMatch(fileArg, start, vcdHeader.timescale, selected, condition.names, state);
		}
		return "No match.";
	}),
};

const waveDiffTool: ToolSpec = {
	name: "wave_diff",
	summary: "Compare file with bad VCD or golden CSV.",
	args: [
		{ name: "file", type: "string", required: true, help: "VCD project path (good run for diff)" },
		{ name: "bad", type: "string", required: false, help: "second VCD path" },
		{ name: "golden", type: "string", required: false, help: "sampled CSV path" },
		{ name: "signals", type: "string", required: false, help: "comma-separated signal names" },
	],
	run: (args, ctx) => runWaveTool(async () => {
		const file = await resolveProjectFile(ctx.workspace, argText(args, "file") || argText(args, "good"));
		const vcdHeader = await readVcdHeader(file);
		const golden = argText(args, "golden");
		const other = await resolveProjectFile(ctx.workspace, golden || argText(args, "bad"));
		return diffWaveforms(file, vcdHeader, other, parseSignalList(argText(args, "signals")), Boolean(golden));
	}),
};

export const waveTools: ToolSpec[] = [waveSignalsTool, waveWindowTool, waveFindTool, waveDiffTool];
