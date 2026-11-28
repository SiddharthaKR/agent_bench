export interface NumberInfo {
	width: number;
	unsigned: bigint;
	signed: bigint;
	hex: string;
	binary: string;
}

export function validateWidth(width: number): void {
	if (!Number.isInteger(width) || width < 1 || width > 64) {
		throw new Error(`Bit width ${width} must be an integer between 1 and 64.`);
	}
}

export function parseIntegerInput(input: string | number | bigint): bigint {
	if (typeof input === "bigint") return input;
	if (typeof input === "number") {
		if (!Number.isInteger(input)) throw new Error("Input must be an integer.");
		return BigInt(input);
	}
	const trimmed = input.trim().replace(/_/g, "");
	if (!trimmed) throw new Error("Number input is empty.");
	if (/^[+-]?0x[0-9a-f]+$/i.test(trimmed) || /^[+-]?0b[01]+$/i.test(trimmed) || /^[+-]?\d+$/.test(trimmed)) {
		return trimmed.startsWith("-") ? -BigInt(trimmed.slice(1)) : BigInt(trimmed);
	}
	throw new Error(`Invalid integer "${input}". Use decimal, 0x hex, or 0b binary.`);
}

export function convertNumber(input: string | number | bigint, width: number): NumberInfo {
	validateWidth(width);
	const val = parseIntegerInput(input);
	const mask = (1n << BigInt(width)) - 1n;
	const unsigned = val & mask;
	const signBit = 1n << BigInt(width - 1);
	const signed = (unsigned & signBit) !== 0n ? unsigned - (1n << BigInt(width)) : unsigned;
	const hexDigits = Math.ceil(width / 4);
	return {
		width,
		unsigned,
		signed,
		hex: "0x" + unsigned.toString(16).toUpperCase().padStart(hexDigits, "0"),
		binary: "0b" + unsigned.toString(2).padStart(width, "0"),
	};
}

export function signExtend(input: string | number | bigint, fromWidth: number, toWidth: number): NumberInfo {
	validateWidth(fromWidth);
	validateWidth(toWidth);
	if (toWidth < fromWidth) {
		throw new Error(`Target width ${toWidth} must be >= source width ${fromWidth}.`);
	}
	const src = convertNumber(input, fromWidth);
	return convertNumber(src.signed, toWidth);
}

export function bitSlice(input: string | number | bigint, width: number, hi: number, lo: number): NumberInfo {
	validateWidth(width);
	if (!Number.isInteger(hi) || !Number.isInteger(lo) || lo < 0 || hi < lo || hi >= width) {
		throw new Error(`Invalid slice [${hi}:${lo}] for width ${width}.`);
	}
	const sliceWidth = hi - lo + 1;
	const src = convertNumber(input, width);
	const sliceMask = (1n << BigInt(sliceWidth)) - 1n;
	const extracted = (src.unsigned >> BigInt(lo)) & sliceMask;
	return convertNumber(extracted, sliceWidth);
}
