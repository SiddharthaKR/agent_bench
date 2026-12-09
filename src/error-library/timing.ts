import { simRuleHint } from "./match.ts";

/** One mismatch printed by a bench: what it expected, what the design gave, and when/which signal when printed. */
export interface Mismatch {
	expected: string;
	got: string;
	signal: string;
	time?: number;
	/** Unit printed next to the time, when there was one. */
	unit?: string;
	/** Clock-cycle number printed by the bench ("cycle 12"), not derived. */
	cycle?: number;
}

/** What established that the rows are consecutive clock edges; absent when nothing did. */
export type CycleBasis = "cycle-numbers" | "waveform";

/** Evidence from outside the printed rows: the clock period read from a waveform, and whether reset was seen released. */
export interface TimingEvidence { clockPeriodNs?: number; resetReleased?: boolean }

export type TimingVerdict =
	| { kind: "late" | "early"; /** Clock cycles; undefined unless the rows are shown to be consecutive edges. */ cycles?: number; basis?: CycleBasis; /** Printed rows between a value and its copy. */ rowShift: number; matched: number; rows: number; first: Mismatch }
	| { kind: "stuck"; value: string; possibly: boolean }
	| { kind: "unknown-value"; value: string; afterReset: boolean; first: Mismatch };

const VALUE = String.raw`[^\s,;()]+`;
const EXPECTED = String.raw`\b(?:expected|exp|wanted|want)\b\s*[=:]?\s*`;
const GOT = String.raw`\b(?:got|actual|act|observed)\b\s*[=:]?\s*`;
const EXPECTED_FIRST = new RegExp(`${EXPECTED}(${VALUE})[\\s,;]*(?:but\\s+)?${GOT}(${VALUE})`, "i");
const GOT_FIRST = new RegExp(`${GOT}(${VALUE})[\\s,;]*${EXPECTED}(${VALUE})`, "i");
const TIME = /\btime\s*[:=]?\s*(\d+(?:\.\d+)?)|@\s*(\d+(?:\.\d+)?)|\bat\s+(\d+(?:\.\d+)?)\s*(?:fs|ps|ns|us|ms)\b|\bt\s*=\s*(\d+(?:\.\d+)?)/i;
const CYCLE = /\b(?:cycle|cyc|edge)s?\s*[#:=]?\s*(\d+)\b/i;
const UNIT = /^\s*(fs|ps|ns|us|ms)\b/i;
/** Reset shown released: "after reset", "reset released/deasserted", or a reset signal printed at its inactive level. */
const RESET_RELEASED = /\b(?:after|post)[- ]reset\b|\breset\s+(?:was\s+)?(?:released|deasserted|done|complete)\b|\b(?:rst|reset)\s*=\s*(?:1'b)?0\b|\b(?:rst_?n|resetn|reset_n)\s*=\s*(?:1'b)?1\b/i;
const NOT_A_SIGNAL = new Set(["error", "fail", "failed", "mismatch", "ns", "ps", "us", "time", "at", "but", "was", "is", "value", "output", "result", "check"]);

/** Lower-case; Verilog/hex/decimal numbers become one decimal string, x/z digits are kept. */
export function normalizeValue(raw: string): string {
	let text = raw.toLowerCase().replace(/^["'`]|["'`.]+$/g, "").replace(/_/g, "");
	const sized = /^\d*'s?([hdbo])([0-9a-fxz?]+)$/.exec(text);
	const prefixed = /^0([xbo])([0-9a-fxz?]+)$/.exec(text);
	const base = sized ? sized[1] : prefixed ? prefixed[1] : undefined;
	const digits = sized ? sized[2] : prefixed ? prefixed[2] : undefined;
	if (base && digits) {
		if (/[xz?]/.test(digits)) return digits.replace(/\?/g, "z");
		const radix = { h: 16, x: 16, d: 10, b: 2, o: 8 }[base]!;
		try { return BigInt(`${radix === 16 ? "0x" : radix === 2 ? "0b" : radix === 8 ? "0o" : ""}${digits}`).toString(); } catch { return text; }
	}
	if (/^-?\d+$/.test(text)) text = text.replace(/^(-?)0+(?=\d)/, "$1");
	return text;
}

const unknownValue = (value: string): boolean => /^[0-9a-f]*[xz][0-9a-fxz]*$/.test(value) && !/^[0-9a-f]+$/.test(value);
const zeroValue = (value: string): boolean => /^-?0+$/.test(value);

/** Every `expected X, got Y` style line (either order, optional time and signal) in output order. Rows with equal values are not mismatches. */
export function parseMismatches(lines: string[]): Mismatch[] {
	const rows: Mismatch[] = [];
	for (const line of lines) {
		const direct = EXPECTED_FIRST.exec(line);
		const reverse = direct ? undefined : GOT_FIRST.exec(line);
		const found = direct ? { expected: direct[1]!, got: direct[2]!, index: direct.index } : reverse ? { expected: reverse[2]!, got: reverse[1]!, index: reverse.index } : undefined;
		if (!found) continue;
		const expected = normalizeValue(found.expected);
		const got = normalizeValue(found.got);
		if (!expected || !got || expected === got) continue;
		const before = line.slice(0, found.index);
		const name = /([A-Za-z_][\w.[\]]*)\s*[:=]?\s*$/.exec(before)?.[1];
		const signal = name && !NOT_A_SIGNAL.has(name.toLowerCase()) ? name : "";
		const stamp = TIME.exec(line);
		const time = stamp ? Number(stamp[1] ?? stamp[2] ?? stamp[3] ?? stamp[4]) : undefined;
		const unit = stamp ? (stamp[3] ? /fs|ps|ns|us|ms/i.exec(stamp[0])?.[0] : UNIT.exec(line.slice(stamp.index + stamp[0].length))?.[1])?.toLowerCase() : undefined;
		const cycle = CYCLE.exec(line)?.[1];
		rows.push({ expected, got, signal, ...(time !== undefined && Number.isFinite(time) ? { time } : {}), ...(unit && time !== undefined ? { unit } : {}), ...(cycle !== undefined ? { cycle: Number(cycle) } : {}) });
	}
	return rows;
}

function shifted(rows: Mismatch[], direction: 1 | -1): { rowShift: number; matched: number } | undefined {
	for (let n = 1; n <= 4; n++) {
		const pairs = rows.length - n;
		if (pairs < 2) return undefined;
		let matched = 0;
		for (let i = 0; i < pairs; i++) {
			const [actual, source] = direction === 1 ? [rows[i + n]!, rows[i]!] : [rows[i]!, rows[i + n]!];
			if (actual.got === source.expected) matched++;
		}
		if (matched === pairs) return { rowShift: n, matched };
	}
	return undefined;
}

/**
 * Are the rows consecutive clock edges? Only printed cycle numbers that each advance by one, or timestamps
 * that each advance by exactly one clock period read from a waveform, say so. Row order alone does not.
 */
function consecutiveEdges(rows: Mismatch[], evidence: TimingEvidence): CycleBasis | undefined {
	if (rows.length < 2) return undefined;
	if (rows.every((row) => row.cycle !== undefined)) return rows.every((row, i) => i === 0 || row.cycle! - rows[i - 1]!.cycle! === 1) ? "cycle-numbers" : undefined;
	const period = evidence.clockPeriodNs;
	if (!period || period <= 0 || !rows.every((row) => row.time !== undefined && row.unit === "ns")) return undefined;
	return rows.every((row, i) => i === 0 || Math.abs((row.time! - rows[i - 1]!.time!) / period - 1) < 0.01) ? "waveform" : undefined;
}

/** What the mismatch sequence says about the output, or undefined when it shows no clear pattern. */
export function timingVerdict(lines: string[], evidence: TimingEvidence = {}): TimingVerdict | undefined {
	const all = parseMismatches(lines);
	const unknown = all.find((row) => unknownValue(row.got));
	if (unknown) return { kind: "unknown-value", value: unknown.got, first: unknown, afterReset: evidence.resetReleased === true || lines.some((line) => RESET_RELEASED.test(line)) };
	// Judge one signal at a time: the busiest named signal, or all unnamed rows together.
	const bySignal = new Map<string, Mismatch[]>();
	for (const row of all) bySignal.set(row.signal, [...(bySignal.get(row.signal) ?? []), row]);
	const rows = [...bySignal.values()].sort((a, b) => b.length - a.length)[0] ?? [];
	if (!rows.length) return undefined;
	const first = rows[0]!;
	if (rows.length >= 2 && rows.every((row) => row.got === first.got)) return { kind: "stuck", value: first.got, possibly: false };
	const basis = consecutiveEdges(rows, evidence);
	const late = shifted(rows, 1);
	if (late) return { kind: "late", ...late, ...(basis ? { cycles: late.rowShift, basis } : {}), rows: rows.length, first };
	const early = shifted(rows, -1);
	if (early) return { kind: "early", ...early, ...(basis ? { cycles: early.rowShift, basis } : {}), rows: rows.length, first };
	if (rows.length === 1 && zeroValue(first.got) && !zeroValue(first.expected)) return { kind: "stuck", value: first.got, possibly: true };
	return undefined;
}

const describeRow = (row: Mismatch): string => `${row.signal ? `${row.signal} ` : ""}expected ${row.expected}, got ${row.got}${row.cycle !== undefined ? ` at cycle ${row.cycle}` : row.time !== undefined ? ` at time ${row.time}${row.unit ? ` ${row.unit}` : ""}` : ""}`;

/** One short hint line for the verdict, wording from the sim-* entries of the error library. */
export function timingHint(lines: string[], evidence: TimingEvidence = {}): { id: "sim-late-output" | "sim-early-output" | "sim-stuck-output" | "sim-x-after-reset" | "sim-x-value"; text: string } | undefined {
	const verdict = timingVerdict(lines, evidence);
	if (!verdict) return undefined;
	const body = (id: Parameters<typeof simRuleHint>[0], value?: string) => simRuleHint(id, value).replace(/^Hint:\s*/, "");
	const plural = (n: number) => `${n} clock cycle${n === 1 ? "" : "s"}`;
	switch (verdict.kind) {
		case "late":
		case "early": {
			const id = verdict.kind === "late" ? "sim-late-output" : "sim-early-output";
			const word = verdict.kind === "late" ? "earlier" : "later";
			if (verdict.cycles === undefined) {
				const rowsText = `${verdict.rowShift} printed mismatch row${verdict.rowShift === 1 ? "" : "s"}`;
				return { id, text: `Hint: each wrong value equals the expected value from ${rowsText} ${word}, so the output may be ${verdict.kind}. These rows are not shown to be consecutive clock edges (no consecutive cycle numbers or waveform clock period), so the distance in cycles is unknown; first mismatch: ${describeRow(verdict.first)}. Check the waveform around it before changing latency.` };
			}
			return { id, text: `Hint: the output is ${verdict.kind} by ${plural(verdict.cycles)} (each wrong value equals the expected value from ${plural(verdict.cycles)} ${word}, on consecutive ${verdict.basis === "waveform" ? "edges at the waveform clock period" : "numbered cycles"}). ${body(id)}` };
		}
		case "stuck": return { id: "sim-stuck-output", text: `Hint: ${verdict.possibly ? "the output may be stuck. " : ""}${body("sim-stuck-output", verdict.value)}` };
		case "unknown-value":
			return verdict.afterReset
				? { id: "sim-x-after-reset", text: `Hint: the output is x or z after reset was released (${describeRow(verdict.first)}). ${body("sim-x-after-reset")}` }
				: { id: "sim-x-value", text: `Hint: the output is x or z (${describeRow(verdict.first)}), but the output does not show that reset was applied and released before it, so it is not shown to be an after-reset fault. ${body("sim-x-value")}` };
	}
}
