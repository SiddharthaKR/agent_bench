// Reads VCD files written by xsim/Icarus; used by the wave_* agent tools and the Wave tab.
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { resolveInWorkspace } from "../tools/paths.ts";

export interface VcdSignal {
	name: string;
	id: string;
	width: number;
	type: string;
	range: string;
}

export interface VcdHeader {
	signals: VcdSignal[];
	timescale: string;
}

export interface VcdFrame {
	time: number;
	changes: Map<string, string>;
}

const MAX_VCD_BYTES = 200 * 1024 * 1024;
const MAX_SIGNALS = 2000;

/** Resolve a file path inside the workspace and reject symlinks or paths that escape it. */
export async function resolveProjectFile(folder: string, file: string): Promise<string> {
	const found = resolveInWorkspace(folder, file);
	if (!found.ok) {
		throw Error(found.text);
	}
	const absolute = await realpath(found.abs);
	const relative = path.relative(await realpath(folder), absolute);
	if (relative.startsWith(".." + path.sep) || relative === ".." || path.isAbsolute(relative)) {
		throw Error("Path outside project.");
	}
	return absolute;
}

/** Stream a regular file (up to 200 MB) line by line. */
export async function* readLines(file: string): AsyncGenerator<string> {
	const info = await stat(file);
	if (!info.isFile() || info.size > MAX_VCD_BYTES) {
		throw Error("Expected a file up to 200 MB.");
	}
	const stream = createReadStream(file, { encoding: "utf8" });
	const reader = createInterface({ input: stream, crlfDelay: Infinity });
	try {
		yield* reader;
	} finally {
		reader.close();
		stream.destroy();
	}
}

interface HeaderParseState {
	signals: VcdSignal[];
	scope: string[];
	timescale: string;
}

function applyHeaderCommand(state: HeaderParseState, command: string, args: string[]): boolean {
	// VCD $var lines assign a short ASCII id code (e.g. "!" or "@") to each signal path.
	const [type, width, id, reference, range] = args;
	if (command === "$scope" && width) {
		state.scope.push(width);
	} else if (command === "$upscope") {
		state.scope.pop();
	} else if (command === "$timescale") {
		state.timescale = args.join("");
	} else if (command === "$var" && type && id && reference && state.signals.length < MAX_SIGNALS) {
		state.signals.push({
			name: [...state.scope, reference].join("."),
			type,
			id,
			width: Number(width),
			range: range ?? "",
		});
	}
	return command === "$enddefinitions";
}

/** Parse the VCD header up to $enddefinitions, collecting timescale and signal metadata. */
export async function readVcdHeader(file: string): Promise<VcdHeader> {
	const state: HeaderParseState = { signals: [], scope: [], timescale: "1ns" };
	let command = "";
	let args: string[] = [];

	for await (const line of readLines(file)) {
		for (const token of line.trim().split(/\s+/)) {
			if (!token) continue;
			if (!command) {
				command = token;
				continue;
			}
			if (token !== "$end") {
				if (args.length < 8) args.push(token);
				continue;
			}
			if (applyHeaderCommand(state, command, args)) {
				return { signals: state.signals, timescale: state.timescale };
			}
			command = "";
			args = [];
		}
	}
	throw Error("Missing VCD enddefinitions.");
}

// Femtosecond multipliers so any physical unit converts cleanly against the VCD $timescale.
const TIME_UNITS_FS: Record<string, number> = {
	s: 1e15,
	ms: 1e12,
	us: 1e9,
	ns: 1e6,
	ps: 1e3,
	fs: 1,
};

function parsePhysicalTime(text: string): { value: number; unit: string | undefined } {
	const match = /^(\d+(?:\.\d+)?)\s*(ms|us|ns|ps|fs|s)?$/.exec(text.trim());
	if (!match) {
		throw Error("Invalid time: " + text);
	}
	return { value: Number(match[1]), unit: match[2] };
}

/** Convert a physical time (e.g. "1ns") or unitless tick string into file ticks for `scale`. */
export function toTicks(text: string, scale: string): number {
	const { value, unit } = parsePhysicalTime(text);
	if (!unit) return value;
	const base = parsePhysicalTime(scale);
	return (value * TIME_UNITS_FS[unit]!) / (base.value * TIME_UNITS_FS[base.unit!]!);
}

/** Resolve exact signal paths or unique leaf names against the parsed VCD header. */
export function selectSignals(vcdHeader: VcdHeader, names: string[]): VcdSignal[] {
	return names.map(name => {
		const exact = vcdHeader.signals.find(signal => signal.name === name);
		if (exact) return exact;
		const matches = vcdHeader.signals.filter(signal => signal.name.split(".").at(-1) === name);
		if (matches.length !== 1) {
			throw Error((matches.length ? "Ambiguous" : "Unknown") + " signal: " + name);
		}
		return matches[0]!;
	});
}

/** Format a raw VCD value (scalar bit, binary vector, or real) for display. */
export function formatVcdValue(raw: string): string {
	if (raw.startsWith("r")) return raw.slice(1);
	if (/^[01]+$/.test(raw)) return raw.length === 1 ? raw : "0x" + BigInt("0b" + raw).toString(16);
	if (/^x+$/.test(raw)) return "x";
	if (/^z+$/.test(raw)) return "z";
	return raw;
}

function consumeHeaderTail(line: string, state: { sawDefinitions: boolean; started: boolean }): string | undefined {
	if (!state.sawDefinitions) {
		const marker = /(?:^|\s)\$enddefinitions\b/.exec(line);
		if (!marker) return undefined;
		state.sawDefinitions = true;
		line = line.slice(marker.index + marker[0].length);
	}
	const end = /(?:^|\s)\$end\b/.exec(line);
	if (!end) return undefined;
	state.started = true;
	return line.slice(end.index + end[0].length);
}

function normalizeChangeToken(token: string, nextToken: string | undefined): { id: string; raw: string; consumedNext: boolean } {
	// Vector/real changes are "b1010 @" or "r1.25 !"; scalar changes are "1!" with no space.
	const isVector = /^[br]/i.test(token);
	const id = isVector ? (nextToken ?? "") : token.slice(1);
	const raw = /^r/i.test(token) ? token : isVector ? token.slice(1) : token[0]!;
	return { id, raw: raw.toLowerCase(), consumedNext: isVector };
}

/** Stream timestamped value-change frames for the requested VCD signals. */
export async function* streamFrames(
	file: string,
	signals: VcdSignal[],
	onTime?: (time: number) => void,
): AsyncGenerator<VcdFrame> {
	const ids = new Set(signals.map(signal => signal.id));
	const headerState = { sawDefinitions: false, started: false };
	let inComment = false;
	let time = 0;
	let changes = new Map<string, string>();

	for await (const rawLine of readLines(file)) {
		const line = headerState.started ? rawLine : consumeHeaderTail(rawLine, headerState);
		if (line === undefined) continue;

		const tokens = line.trim().split(/\s+/);
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i]!;
			if (inComment) {
				if (token === "$end") inComment = false;
				continue;
			}
			if (token === "$comment") {
				inComment = true;
				continue;
			}
			if (token.startsWith("#")) {
				const nextTime = Number(token.slice(1));
				if (!Number.isSafeInteger(nextTime) || nextTime < time) {
					throw Error("Invalid VCD timestamp.");
				}
				if (nextTime !== time && changes.size) {
					yield { time, changes };
					changes = new Map();
				}
				time = nextTime;
				onTime?.(time);
			} else if (/^[01xzbr]/i.test(token)) {
				const parsed = normalizeChangeToken(token, tokens[i + 1]);
				if (parsed.consumedNext) i++;
				if (parsed.id && ids.has(parsed.id)) {
					changes.set(parsed.id, parsed.raw);
				}
			}
		}
	}
	if (changes.size) yield { time, changes };
}
