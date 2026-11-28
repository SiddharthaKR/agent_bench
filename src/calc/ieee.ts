import { parseCode } from "./fixed.ts";

/** Floating-point formats seen in FPGA work: HLS float, half precision, and bfloat16 for ML. */
export type FloatKind = "float32" | "float16" | "bfloat16";

const LAYOUT: Record<FloatKind, { exp: number; man: number }> = {
	float32: { exp: 8, man: 23 },
	float16: { exp: 5, man: 10 },
	bfloat16: { exp: 8, man: 7 },
};

export type FloatClass = "zero" | "subnormal" | "normal" | "inf" | "nan";

export interface FloatBits {
	hex: string;
	/** sign|exponent|mantissa as binary, for reading a waveform or ILA dump. */
	fields: string;
	/** The value the bits actually hold. */
	value: number;
	/** Stored value minus the requested value (0 when decoding). */
	error: number;
	kind: FloatClass;
}

function roundHalfEven(x: number): number {
	const floor = Math.floor(x);
	const diff = x - floor;
	if (diff > 0.5) return floor + 1;
	if (diff < 0.5) return floor;
	return floor % 2 === 0 ? floor : floor + 1;
}

function describe(bits: bigint, kind: FloatKind): Omit<FloatBits, "error"> {
	const { exp, man } = LAYOUT[kind];
	const width = 1 + exp + man;
	const sign = Number((bits >> BigInt(exp + man)) & 1n);
	const e = Number((bits >> BigInt(man)) & ((1n << BigInt(exp)) - 1n));
	const m = Number(bits & ((1n << BigInt(man)) - 1n));
	const bias = 2 ** (exp - 1) - 1;
	const allOnes = 2 ** exp - 1;
	let value: number;
	let cls: FloatClass;
	if (e === allOnes) {
		cls = m === 0 ? "inf" : "nan";
		value = m === 0 ? Number.POSITIVE_INFINITY : Number.NaN;
	} else if (e === 0) {
		cls = m === 0 ? "zero" : "subnormal";
		value = m * 2 ** (1 - bias - man);
	} else {
		cls = "normal";
		value = (1 + m / 2 ** man) * 2 ** (e - bias);
	}
	if (sign) value = -value;
	const bin = bits.toString(2).padStart(width, "0");
	return {
		hex: `0x${bits.toString(16).toUpperCase().padStart(width / 4, "0")}`,
		fields: `${bin.slice(0, 1)}|${bin.slice(1, 1 + exp)}|${bin.slice(1 + exp)}`,
		value,
		kind: cls,
	};
}

/** Encodes a number in the chosen float format, rounding to nearest even like the hardware does. */
export function floatToBits(input: number, kind: FloatKind): FloatBits {
	const { exp, man } = LAYOUT[kind];
	const bias = 2 ** (exp - 1) - 1;
	const allOnes = 2 ** exp - 1;
	const signBit = input < 0 || Object.is(input, -0) ? 1 : 0;
	const a = Math.abs(input);
	let e: number;
	let m: number;
	if (Number.isNaN(input)) {
		e = allOnes;
		m = 2 ** (man - 1);
	} else if (a === Number.POSITIVE_INFINITY) {
		e = allOnes;
		m = 0;
	} else if (a === 0) {
		e = 0;
		m = 0;
	} else {
		let power = Math.floor(Math.log2(a));
		while (2 ** power > a) power--;
		while (2 ** (power + 1) <= a) power++;
		if (power < 1 - bias) {
			// Too small for a normal number: stored as a subnormal with a fixed exponent.
			m = roundHalfEven(a / 2 ** (1 - bias - man));
			e = m === 2 ** man ? 1 : 0;
			if (e === 1) m = 0;
		} else {
			m = roundHalfEven((a / 2 ** power - 1) * 2 ** man);
			if (m === 2 ** man) {
				m = 0;
				power++;
			}
			e = power + bias;
			if (e >= allOnes) {
				e = allOnes;
				m = 0;
			}
		}
	}
	const bits = (BigInt(signBit) << BigInt(exp + man)) | (BigInt(e) << BigInt(man)) | BigInt(m);
	const described = describe(bits, kind);
	const error = Number.isFinite(input) && Number.isFinite(described.value) ? described.value - input : 0;
	return { ...described, error };
}

/** Decodes a bit pattern (hex by default; 0x, 0b and Verilog literals accepted) as the chosen float format. */
export function bitsToFloat(text: string, kind: FloatKind): FloatBits {
	const { exp, man } = LAYOUT[kind];
	const width = 1 + exp + man;
	const bits = parseCode(text, "hex");
	if (bits < 0n || bits >= 1n << BigInt(width)) {
		throw new Error(`Pattern ${text.trim()} does not fit ${width} bits (${kind}).`);
	}
	return { ...describe(bits, kind), error: 0 };
}

/** The fixed-point formats used most in FPGA work, offered as presets in the calculator. */
export const FIXED_PRESETS: readonly { format: string; label: string; use: string }[] = [
	{ format: "Q1.15", label: "Q1.15 (16-bit)", use: "ADC/DAC samples, I/Q, FIR coefficients; RFSoC ADC 14-bit data sits in the top bits" },
	{ format: "Q1.31", label: "Q1.31 (32-bit)", use: "high-precision samples, NCO/DDS phase and outputs" },
	{ format: "Q1.17", label: "Q1.17 (18-bit, DSP48 B port)", use: "filters mapped straight onto the DSP48E2 18-bit input" },
	{ format: "Q1.26", label: "Q1.26 (27-bit, DSP48 A port)", use: "multipliers using the full DSP48E2 27-bit input" },
	{ format: "Q48.0", label: "48-bit accumulator (DSP48 P)", use: "multiply-accumulate sums before rounding back down" },
	{ format: "UQ0.16", label: "UQ0.16 (unsigned)", use: "gains, magnitudes, normalised phase" },
	{ format: "UQ8.8", label: "UQ8.8 (unsigned)", use: "pixels with fraction, simple scaled values" },
	{ format: "Q8.0", label: "INT8", use: "quantised NN weights and activations (DPU / Vitis AI)" },
];
