export type RoundingMode = "truncate" | "half-up" | "half-even" | "toward-zero";
export type OverflowMode = "saturate" | "wrap";

export interface QFormat {
	m: number;
	n: number;
	width: number;
	signed: boolean;
}

export interface FixedResult {
	code: bigint;
	/** The raw bit pattern interpreted as two's-complement. */
	signedCode: bigint;
	/** The raw bit pattern interpreted as an unsigned integer. */
	unsignedCode: bigint;
	/** Width-padded two's-complement bit pattern with its sign bit separated. */
	signedBinary: string;
	/** Width-padded raw unsigned bit pattern. */
	unsignedBinary: string;
	hex: string;
	binary: string;
	value: number;
	error: number;
	saturated: boolean;
}

export interface FixedColumnReport {
	results: FixedResult[];
	count: number;
	maxAbsError: number;
	rmsError: number;
	sqnrDb: number;
	saturatedCount: number;
}

/** Parses Q<m>.<n> or UQ<m>.<n>, where m includes the sign bit for signed formats. */
export function parseQFormat(format: string, signedOverride?: boolean): QFormat {
	const m = format.trim().match(/^(u)?q(\d+)\.(\d+)$/i);
	if (!m) {
		throw new Error(`Invalid Q format "${format}". Expected Q<m>.<n> or UQ<m>.<n>.`);
	}
	const signed = signedOverride ?? !m[1];
	const intBits = Number(m[2]);
	const fracBits = Number(m[3]);
	const width = intBits + fracBits;
	if (signed && intBits < 1) {
		throw new Error(`Signed Q format "${format}" must have at least 1 integer/sign bit.`);
	}
	if (width < 1 || width > 64) {
		throw new Error(`Total bit width ${width} must be between 1 and 64.`);
	}
	return { m: intBits, n: fracBits, width, signed };
}

function roundScaled(scaled: number, mode: RoundingMode): bigint {
	if (!Number.isFinite(scaled)) {
		throw new Error("Input value must be a finite number.");
	}
	switch (mode) {
		case "truncate":
			return BigInt(Math.floor(scaled));
		case "toward-zero":
			return BigInt(Math.trunc(scaled));
		case "half-up":
			return BigInt(Math.floor(scaled + 0.5));
		case "half-even": {
			const f = Math.floor(scaled);
			const diff = scaled - f;
			if (diff < 0.5) return BigInt(f);
			if (diff > 0.5) return BigInt(f + 1);
			return BigInt(f % 2 === 0 ? f : f + 1);
		}
	}
}

function formatCode(code: bigint, fmt: QFormat): { hex: string; binary: string } {
	const mask = (1n << BigInt(fmt.width)) - 1n;
	const raw = code & mask;
	const hexDigits = Math.ceil(fmt.width / 4);
	const hex = "0x" + raw.toString(16).toUpperCase().padStart(hexDigits, "0");
	const bits = raw.toString(2).padStart(fmt.width, "0");
	const binary = fmt.signed ? `${bits[0]}|${bits.slice(1)}` : bits;
	return { hex, binary };
}

function toSignedCode(raw: bigint, width: number): bigint {
	const signBit = 1n << BigInt(width - 1);
	const mod = 1n << BigInt(width);
	return (raw & signBit) !== 0n ? raw - mod : raw;
}

function binaryInterpretations(raw: bigint, width: number): { signedBinary: string; unsignedBinary: string } {
	const bits = raw.toString(2).padStart(width, "0");
	return {
		signedBinary: `0b${width > 1 ? `${bits[0]}|${bits.slice(1)}` : bits}`,
		unsignedBinary: `0b${bits}`,
	};
}

/** Converts a floating-point number to fixed-point Q<m>.<n>. */
export function floatToFixed(
	input: number,
	format: string | QFormat,
	opts?: { signed?: boolean; rounding?: RoundingMode; overflow?: OverflowMode },
): FixedResult {
	const fmt = typeof format === "string" ? parseQFormat(format, opts?.signed) : format;
	const rounding = opts?.rounding ?? "half-even";
	const overflow = opts?.overflow ?? "saturate";

	const scale = Math.pow(2, fmt.n);
	const rounded = roundScaled(input * scale, rounding);

	const minCode = fmt.signed ? -(1n << BigInt(fmt.width - 1)) : 0n;
	const maxCode = fmt.signed ? (1n << BigInt(fmt.width - 1)) - 1n : (1n << BigInt(fmt.width)) - 1n;

	let code = rounded;
	let saturated = false;
	if (code < minCode || code > maxCode) {
		if (overflow === "saturate") {
			code = code < minCode ? minCode : maxCode;
			saturated = true;
		} else {
			const mask = (1n << BigInt(fmt.width)) - 1n;
			const raw = code & mask;
			code = fmt.signed ? toSignedCode(raw, fmt.width) : raw;
		}
	}

	const value = Number(code) / scale;
	const raw = code & ((1n << BigInt(fmt.width)) - 1n);
	const { hex, binary } = formatCode(code, fmt);
	const { signedBinary, unsignedBinary } = binaryInterpretations(raw, fmt.width);
	return {
		code,
		signedCode: toSignedCode(raw, fmt.width),
		unsignedCode: raw,
		signedBinary,
		unsignedBinary,
		hex,
		binary,
		value,
		error: value - input,
		saturated,
	};
}

/** Converts a hex, binary, or integer code back to floating-point in Q<m>.<n>. */
/** How a typed code is read when it has no 0x/0b prefix or Verilog base. */
export type CodeBase = "auto" | "hex" | "bin" | "dec";

/**
 * Reads a fixed-point code as typed by an FPGA engineer: decimal, 0x/0b prefixes,
 * Verilog literals (16'h4000, 'sb1010, 8'd12) or plain digits in the chosen base.
 */
export function parseCode(input: string, base: CodeBase = "auto"): bigint {
	const text = input.trim().replace(/[_\s]/g, "");
	if (!text) throw new Error("Code input is empty.");
	const bad = () => new Error(`Invalid code "${input}". Use hex (4000, 0x4000, 16'h4000), binary (0b..., 16'b...) or decimal.`);
	const sign = text.startsWith("-") ? -1n : 1n;
	const body = text.replace(/^[+-]/, "");
	const verilog = /^\d*'s?([hbdo])([0-9a-f]+)$/i.exec(body);
	const radix: Record<string, string> = { h: "0x", b: "0b", o: "0o", d: "" };
	let literal: string;
	if (verilog) literal = radix[verilog[1]!.toLowerCase()]! + verilog[2]!;
	else if (/^0[xbo]/i.test(body)) literal = body;
	else if (base === "hex") literal = `0x${body}`;
	else if (base === "bin") literal = `0b${body}`;
	else literal = body;
	try {
		return sign * BigInt(literal);
	} catch {
		throw bad();
	}
}

export function fixedToFloat(
	codeInput: string | number | bigint,
	format: string | QFormat,
	signedOverride?: boolean,
	base: CodeBase = "auto",
): FixedResult {
	const fmt = typeof format === "string" ? parseQFormat(format, signedOverride) : format;
	let parsed: bigint;
	if (typeof codeInput === "bigint") {
		parsed = codeInput;
	} else if (typeof codeInput === "number") {
		if (!Number.isInteger(codeInput)) {
			throw new Error("Fixed-point integer code must be an integer.");
		}
		parsed = BigInt(codeInput);
	} else {
		parsed = parseCode(codeInput, base);
	}

	const mask = (1n << BigInt(fmt.width)) - 1n;
	// A bit pattern wider than the format, or a negative value below its range, is a typo, not something to cut silently.
	const lowest = fmt.signed ? -(1n << BigInt(fmt.width - 1)) : 0n;
	if (parsed > mask || parsed < lowest) {
		throw new Error(`Code ${String(codeInput).trim()} does not fit ${fmt.width} bits (${fmt.signed ? "signed" : "unsigned"}).`);
	}
	const raw = parsed & mask;
	const code = fmt.signed ? toSignedCode(raw, fmt.width) : raw;
	const value = Number(code) / Math.pow(2, fmt.n);
	const { hex, binary } = formatCode(code, fmt);
	const { signedBinary, unsignedBinary } = binaryInterpretations(raw, fmt.width);
	return {
		code,
		signedCode: toSignedCode(raw, fmt.width),
		unsignedCode: raw,
		signedBinary,
		unsignedBinary,
		hex,
		binary,
		value,
		error: 0,
		saturated: false,
	};
}

/** Converts every numeric row of a CSV column to fixed-point and computes error metrics. */
export function convertCsvColumn(
	csvText: string,
	column: string | number,
	format: string | QFormat,
	opts?: { signed?: boolean; rounding?: RoundingMode; overflow?: OverflowMode },
): FixedColumnReport {
	const fmt = typeof format === "string" ? parseQFormat(format, opts?.signed) : format;
	const lines = csvText.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim() !== "");
	if (lines.length < 2) {
		throw new Error("CSV must have a header row and at least one data row.");
	}
	const headers = lines[0]!.split(",").map((h) => h.trim());
	const colIdx = typeof column === "number" ? column : headers.indexOf(column.trim());
	if (colIdx < 0 || colIdx >= headers.length) {
		throw new Error(`Column "${column}" not found in CSV header (${headers.join(", ")}).`);
	}

	const results: FixedResult[] = [];
	let maxAbsError = 0;
	let sumSqSignal = 0;
	let sumSqError = 0;
	let saturatedCount = 0;

	for (let i = 1; i < lines.length; i++) {
		const cells = lines[i]!.split(",");
		const cell = (cells[colIdx] ?? "").trim();
		const num = Number(cell);
		if (!cell || !Number.isFinite(num)) {
			throw new Error(`Invalid number "${cell}" on CSV row ${i + 1}.`);
		}
		const r = floatToFixed(num, fmt, opts);
		results.push(r);
		const absErr = Math.abs(r.error);
		if (absErr > maxAbsError) maxAbsError = absErr;
		sumSqSignal += num * num;
		sumSqError += r.error * r.error;
		if (r.saturated) saturatedCount++;
	}

	const count = results.length;
	const rmsError = Math.sqrt(sumSqError / count);
	const sqnrDb = sumSqError === 0 ? Infinity : sumSqSignal === 0 ? -Infinity : 10 * Math.log10(sumSqSignal / sumSqError);
	return {
		results,
		count,
		maxAbsError,
		rmsError,
		sqnrDb,
		saturatedCount,
	};
}
