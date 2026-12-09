import { simRuleHint } from "./match.ts";

/** One mismatch printed by a bench: what it expected, what the design gave, and when/which signal when printed. */
export interface Mismatch {
	expected: string;
	got: string;
	signal: string;
	time?: number;
}

export type TimingVerdict =
	| { kind: "late" | "early"; cycles: number; matched: number; rows: number }
	| { kind: "stuck"; value: string; possibly: boolean }
	| { kind: "x-after-reset"; value: string };

const VALUE = String.raw`[^\s,;()]+`;
const EXPECTED = String.raw`\b(?:expected|exp|wanted|want)\b\s*[=:]?\s*`;
const GOT = String.raw`\b(?:got|actual|act|observed)\b\s*[=:]?\s*`;
const EXPECTED_FIRST = new RegExp(`${EXPECTED}(${VALUE})[\\s,;]*(?:but\\s+)?${GOT}(${VALUE})`, "i");
const GOT_FIRST = new RegExp(`${GOT}(${VALUE})[\\s,;]*${EXPECTED}(${VALUE})`, "i");
const TIME = /\btime\s*[:=]?\s*(\d+(?:\.\d+)?)|@\s*(\d+(?:\.\d+)?)|\bat\s+(\d+(?:\.\d+)?)\s*(?:fs|ps|ns|us|ms)\b|\bt\s*=\s*(\d+(?:\.\d+)?)/i;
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
		rows.push({ expected, got, signal, ...(time !== undefined && Number.isFinite(time) ? { time } : {}) });
	}
	return rows;
}

function shifted(rows: Mismatch[], direction: 1 | -1): { cycles: number; matched: number } | undefined {
	for (let n = 1; n <= 4; n++) {
		const pairs = rows.length - n;
		if (pairs < 2) return undefined;
		let matched = 0;
		for (let i = 0; i < pairs; i++) {
			const [actual, source] = direction === 1 ? [rows[i + n]!, rows[i]!] : [rows[i]!, rows[i + n]!];
			if (actual.got === source.expected) matched++;
		}
		if (matched === pairs) return { cycles: n, matched };
	}
	return undefined;
}

/** What the mismatch sequence says about the output, or undefined when it shows no clear pattern. */
export function timingVerdict(lines: string[]): TimingVerdict | undefined {
	const all = parseMismatches(lines);
	const unknown = all.find((row) => unknownValue(row.got));
	if (unknown) return { kind: "x-after-reset", value: unknown.got };
	// Judge one signal at a time: the busiest named signal, or all unnamed rows together.
	const bySignal = new Map<string, Mismatch[]>();
	for (const row of all) bySignal.set(row.signal, [...(bySignal.get(row.signal) ?? []), row]);
	const rows = [...bySignal.values()].sort((a, b) => b.length - a.length)[0] ?? [];
	if (!rows.length) return undefined;
	const first = rows[0]!;
	if (rows.length >= 2 && rows.every((row) => row.got === first.got)) return { kind: "stuck", value: first.got, possibly: false };
	const late = shifted(rows, 1);
	if (late) return { kind: "late", ...late, rows: rows.length };
	const early = shifted(rows, -1);
	if (early) return { kind: "early", ...early, rows: rows.length };
	if (rows.length === 1 && zeroValue(first.got) && !zeroValue(first.expected)) return { kind: "stuck", value: first.got, possibly: true };
	return undefined;
}

/** One short hint line for the verdict, wording from the sim-* entries of the error library. */
export function timingHint(lines: string[]): { id: "sim-late-output" | "sim-early-output" | "sim-stuck-output" | "sim-x-after-reset"; text: string } | undefined {
	const verdict = timingVerdict(lines);
	if (!verdict) return undefined;
	const body = (id: Parameters<typeof simRuleHint>[0], value?: string) => simRuleHint(id, value).replace(/^Hint:\s*/, "");
	const plural = (n: number) => `${n} clock cycle${n === 1 ? "" : "s"}`;
	switch (verdict.kind) {
		case "late": return { id: "sim-late-output", text: `Hint: the output is late by ${plural(verdict.cycles)} (each wrong value equals the expected value from ${plural(verdict.cycles)} earlier). ${body('sim-late-output')}` };
		case "early": return { id: "sim-early-output", text: `Hint: the output is early by ${plural(verdict.cycles)} (each wrong value equals the expected value from ${plural(verdict.cycles)} later). ${body('sim-early-output')}` };
		case "stuck": return { id: "sim-stuck-output", text: `Hint: ${verdict.possibly ? "the output may be stuck. " : ""}${body("sim-stuck-output", verdict.value)}` };
		case "x-after-reset": return { id: "sim-x-after-reset", text: `Hint: ${body("sim-x-after-reset")}` };
	}
}
