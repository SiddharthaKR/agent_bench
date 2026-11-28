import type { ToolSpec } from "../types.ts";
import { diff } from "./diff.ts";
import { expression } from "./expression.ts";
import { frames, header, projectFile, select, ticks, value } from "./vcd.ts";

/** A tick count in the file's own unit, e.g. 3 ticks at "10 ps" is "30 ps". Models must not read ticks as ns. */
function physical(time: number, scale: string) {
	const m = /^\s*(\d+)\s*([a-z]+)\s*$/i.exec(scale);
	return m ? `${time * Number(m[1])} ${m[2]}` : `${time} ticks`;
}
function list(s: string) { return s.split(",").map(n => n.trim()).filter(Boolean); }
function interval(from: string, to: string, scale: string) {
	const start = ticks(from || "0", scale), end = to ? ticks(to, scale) : Infinity;
	if (end < start) throw Error("End precedes start.");
	return { start, end };
}
export async function wavePage(folder: string, query: URLSearchParams) {
	const file = await projectFile(folder, query.get("path") ?? "");
	const h = await header(file), signals = select(h, list(query.get("signals") ?? ""));
	const { start, end } = interval(query.get("from") ?? "", query.get("to") ?? "", h.timescale);
	let duration = 0, truncated = false;
	const changes: { time: number; id: string; value: string }[] = [], initial: Record<string, string> = Object.create(null);
	for await (const f of frames(file, signals, t => { duration = t; })) {
		if (f.time > end) continue;
		for (const [id, raw] of f.changes) {
			if (f.time < start) initial[id] = value(raw);
			else if (changes.length < 20000) changes.push({ time: f.time, id, value: value(raw) });
			else truncated = true;
		}
	}
	return { ...h, duration, changes, initial, truncated };
}

const definitions = [
	["wave_signals", "List VCD signal paths and widths.", "match?"],
	["wave_window", "Show changes over a time interval.", "signals from to"],
	["wave_find", "Find the first time a signal condition holds.", "expr after?"],
	["wave_diff", "Compare file with bad VCD or golden CSV.", "bad? golden? signals?"],
] as const;
const help: Record<string, string> = { file: "VCD project path (good run for diff)", match: "signal path substring", signals: "comma-separated signal names", from: "start in ticks or physical time", to: "end in ticks or physical time", expr: "condition, e.g. rose(clk) && valid", after: "earliest time", bad: "second VCD path", golden: "sampled CSV path" };
export const waveTools: ToolSpec[] = definitions.map(([name, summary, fields]) => ({
	name, summary, args: ("file " + fields).split(" ").map(field => {
		const key = field.replace("?", "");
		return { name: key, type: "string", required: !field.endsWith("?"), help: help[key]! };
	}),
	async run(args, ctx) {
		try {
			const get = (key: string) => String(args[key] ?? "");
			const file = await projectFile(ctx.workspace, get("file") || get("good")), h = await header(file);
			const names = list(get("signals"));
			if (name === "wave_signals") return { ok: true, text: h.signals.filter(s => s.name.includes(get("match"))).slice(0, 200).map(s => s.name + " " + s.width + " bits " + s.range).join("\n") };
			if (name === "wave_diff") {
				const other = await projectFile(ctx.workspace, get("golden") || get("bad"));
				return { ok: true, text: await diff(file, h, other, names, Boolean(get("golden"))) };
			}
			const expr = name === "wave_find" ? expression(get("expr")) : undefined;
			const selected = select(h, expr?.names ?? names);
			const { start, end } = interval(get("after") || get("from"), get("to"), h.timescale);
			const state = new Map<string, string>(), rows = ["time (ticks x " + physical(1, h.timescale) + ")\t" + selected.map(s => s.name).join("\t")];
			const matchText = (time: number) => get("file") + "#t=" + time + " (" + physical(time, h.timescale) + ")\n" + selected.map((s, i) => s.name + "=" + value(state.get(expr!.names[i]!) ?? "x")).join(" ");
			let count = 0, atStart = false, duration = 0;
			if (expr && !selected.length && expr.evaluate(state, state)) return { ok: true, text: get("file") + "#t=" + start };
			for await (const f of frames(file, selected, time => { duration = time; })) {
				if (expr && !atStart && f.time >= start) {
					atStart = true;
					if (f.time > start && expr.evaluate(state, state)) return { ok: true, text: matchText(start) };
				}
				if (f.time > end) break;
				const previous = new Map(state);
				selected.forEach((s, i) => { const raw = f.changes.get(s.id); if (raw !== undefined) state.set(expr?.names[i] ?? s.name, raw); });
				if (f.time < start) continue;
				const values = selected.map((s, i) => value(state.get(expr?.names[i] ?? s.name) ?? "x"));
				if (expr) {
					if (expr.evaluate(state, previous)) return { ok: true, text: matchText(f.time) };
				} else if (++count <= 60) rows.push(f.time + "\t" + values.join("\t"));
			}
			if (expr && !atStart && start <= duration && expr.evaluate(state, state)) return { ok: true, text: matchText(start) };
			if (count > 60) rows.push((count - 60) + " rows cut.");
			return { ok: true, text: expr ? "No match." : rows.join("\n") };
		} catch (e) { return { ok: false, text: (e as Error).message }; }
	},
}));

