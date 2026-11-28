import { frames, header, lines, select, ticks, value, type Header, type Signal } from "./vcd.ts";

function display(raw: string) { return value(raw); }
function normalized(raw: string) {
	return /^[01]+$/.test(raw) ? BigInt("0b" + raw).toString() : raw;
}
async function* samples(file: string, signals: Signal[], scale: number) {
	const state = signals.map(() => "x");
	for await (const frame of frames(file, signals)) {
		for (const [i, s] of signals.entries()) state[i] = frame.changes.get(s.id) ?? state[i]!;
		yield { time: frame.time * scale, state };
	}
}
export async function diff(file: string, h: Header, other: string, names: string[], csv: boolean) {
	if (csv) {
		const rows = lines(other);
		try {
			const first = await rows.next();
			const cols = String(first.value ?? "").trim().split(",").map(s => s.trim());
			const t = cols.indexOf("time"); if (t < 0) throw Error("Missing CSV time column.");
			const wanted = names.length ? names : cols.filter(s => s !== "time");
			const signals = select(h, wanted);
			const indices = signals.map((s, i) => cols.includes(s.name) ? cols.indexOf(s.name) : cols.indexOf(wanted[i]!));
			if (indices.includes(-1)) throw Error("Missing CSV signal column.");
			const wave = samples(file, signals, 1);
			try {
				let next = await wave.next(), state = signals.map(() => "x"), last = -1;
				const context: string[] = []; let result = "", after = 0;
				for await (const line of rows) {
					if (!line.trim()) continue;
					const row = line.split(",").map(s => s.trim());
					const time = ticks(row[t] ?? "", h.timescale);
					if (time < last) throw Error("CSV times must increase."); last = time;
					while (!next.done && next.value.time <= time) { state = [...next.value.state]; next = await wave.next(); }
					if (result) after++;
					for (const [i, col] of indices.entries()) {
						const expected = row[col]; if (!expected) throw Error("Missing CSV value.");
						const n = /^[xz]+$/i.test(expected) ? expected.toLowerCase() : BigInt(expected).toString();
						if (!result && normalized(state[i]!) !== n) result = "Difference at time " + time + " " + signals[i]!.name + ": " + display(state[i]!) + " vs " + expected;
					}
					context.push(time + "\t" + indices.map((col, i) => display(state[i]!) + "/" + row[col]).join("\t"));
					if (!result && context.length > 5) context.shift();
					if (after === 5) break;
				}
				if (result) return [result, "time\t" + signals.map(s => s.name).join("\t"), ...context].join("\n");
			} finally { await wave.return(undefined); }
		} finally { await rows.return(undefined); }
		return "No sampled differences.";
	}
	const second = await header(other);
	const common = new Set(second.signals.map(s => s.name));
	const a = names.length ? select(h, names) : h.signals.filter(s => common.has(s.name));
	if (!a.length) throw Error("No common signals.");
	const b = select(second, a.map(s => s.name));
	const left = samples(file, a, 1), right = samples(other, b, ticks(second.timescale, h.timescale));
	try {
		let l = await left.next(), r = await right.next(), lv = a.map(() => "x"), rv = b.map(() => "x");
		const context: string[] = []; let result = "", remaining = 5;
		while (!l.done || !r.done) {
			const time = Math.min(l.done ? Infinity : l.value.time, r.done ? Infinity : r.value.time);
			if (!l.done && l.value.time === time) { lv = [...l.value.state]; l = await left.next(); }
			if (!r.done && r.value.time === time) { rv = [...r.value.state]; r = await right.next(); }
			const row = time + "\t" + lv.map((v, i) => display(v) + "/" + display(rv[i]!)).join("\t");
			const i = lv.findIndex((v, i) => normalized(v) !== normalized(rv[i]!));
			if (!result && i >= 0) result = "Difference at time " + time + " " + a[i]!.name + ": " + display(lv[i]!) + " vs " + display(rv[i]!);
			else if (result) remaining--;
			context.push(row);
			if (!result && context.length > 5) context.shift();
			if (result && !remaining) break;
		}
		return result ? [result, "time\t" + a.map(s => s.name).join("\t"), ...context].join("\n") : "No differences.";
	} finally { await left.return(undefined); await right.return(undefined); }
}

