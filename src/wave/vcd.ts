import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { resolveInWorkspace } from "../tools/paths.ts";

export interface Signal { name: string; id: string; width: number; type: string; range: string }
export interface Header { signals: Signal[]; timescale: string }
export interface Frame { time: number; changes: Map<string, string> }

export async function projectFile(folder: string, file: string) {
	const found = resolveInWorkspace(folder, file);
	if (!found.ok) throw Error(found.text);
	const absolute = await realpath(found.abs);
	const rel = path.relative(await realpath(folder), absolute);
	if (rel.startsWith(".." + path.sep) || rel === ".." || path.isAbsolute(rel)) throw Error("Path outside project.");
	return absolute;
}

export async function* lines(file: string) {
	const info = await stat(file);
	if (!info.isFile() || info.size > 200 * 1024 * 1024) throw Error("Expected a file up to 200 MB.");
	const stream = createReadStream(file, { encoding: "utf8" });
	const reader = createInterface({ input: stream, crlfDelay: Infinity });
	try { yield* reader; } finally { reader.close(); stream.destroy(); }
}

export async function header(file: string): Promise<Header> {
	const signals: Signal[] = [], scope: string[] = [];
	let timescale = "1ns", command = "", args: string[] = [];
	for await (const line of lines(file)) {
		for (const token of line.trim().split(/\s+/)) {
			if (!token) continue;
			if (!command) { command = token; continue; }
			if (token !== "$end") {
				if (args.length < 8) args.push(token);
				continue;
			}
			const [type, width, id, reference, range] = args;
			if (command === "$scope" && width) scope.push(width);
			if (command === "$upscope") scope.pop();
			if (command === "$timescale") timescale = args.join("");
			if (command === "$var" && type && id && reference && signals.length < 2000)
				signals.push({ name: [...scope, reference].join("."), type, id, width: Number(width), range: range ?? "" });
			if (command === "$enddefinitions") return { signals, timescale };
			command = ""; args = [];
		}
	}
	throw Error("Missing VCD enddefinitions.");
}

const units: Record<string, number> = { s: 1e15, ms: 1e12, us: 1e9, ns: 1e6, ps: 1e3, fs: 1 };
function physicalTime(text: string) {
	const match = /^(\d+(?:\.\d+)?)\s*(ms|us|ns|ps|fs|s)?$/.exec(text.trim());
	if (!match) throw Error("Invalid time: " + text);
	return { value: Number(match[1]), unit: match[2] };
}
export function ticks(text: string, scale: string) {
	const { value, unit } = physicalTime(text);
	if (!unit) return value;
	const base = physicalTime(scale);
	return value * units[unit]! / (base.value * units[base.unit!]!);
}
export function select(h: Header, names: string[]) {
	return names.map(name => {
		const exact = h.signals.find(s => s.name === name);
		if (exact) return exact;
		const matches = h.signals.filter(s => s.name.split(".").at(-1) === name);
		if (matches.length !== 1) throw Error((matches.length ? "Ambiguous" : "Unknown") + " signal: " + name);
		return matches[0]!;
	});
}

export function value(raw: string) {
	if (raw.startsWith("r")) return raw.slice(1);
	if (/^[01]+$/.test(raw)) return raw.length === 1 ? raw : "0x" + BigInt("0b" + raw).toString(16);
	if (/^x+$/.test(raw)) return "x";
	if (/^z+$/.test(raw)) return "z";
	return raw;
}

export async function* frames(file: string, signals: Signal[], onTime?: (time: number) => void): AsyncGenerator<Frame> {
	const ids = new Set(signals.map(s => s.id));
	let sawDefinitions = false, started = false, comment = false, time = 0, changes = new Map<string, string>();
	for await (let line of lines(file)) {
		if (!started) {
			const marker = /(?:^|\s)\$enddefinitions\b/.exec(line);
			if (marker) { sawDefinitions = true; line = line.slice(marker.index + marker[0].length); }
			if (!sawDefinitions) continue;
			const end = /(?:^|\s)\$end\b/.exec(line);
			if (!end) continue;
			started = true; line = line.slice(end.index + end[0].length);
		}
		const tokens = line.trim().split(/\s+/);
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i]!;
			if (comment) { if (token === "$end") comment = false; continue; }
			if (token === "$comment") { comment = true; continue; }
			if (token.startsWith("#")) {
				const next = Number(token.slice(1));
				if (!Number.isSafeInteger(next) || next < time) throw Error("Invalid VCD timestamp.");
				if (next !== time && changes.size) { yield { time, changes }; changes = new Map(); }
				time = next; onTime?.(time);
			} else if (/^[01xzbr]/i.test(token)) {
				const vector = /^[br]/i.test(token);
				const id = vector ? tokens[++i] : token.slice(1);
				if (id && ids.has(id)) changes.set(id, (/^r/i.test(token) ? token : vector ? token.slice(1) : token[0]!).toLowerCase());
			}
		}
	}
	if (changes.size) yield { time, changes };
}

