// Shows a waveform value at the cursor in the radix the user picks. Pure functions; the math reuses src/calc.
import { fixedToFloat, parseQFormat } from "../../../src/calc/fixed.ts";
import { bitsToFloat } from "../../../src/calc/ieee.ts";
import type { Sample } from "./wave-layout.ts";

export type Radix = "hex" | "bin" | "unsigned" | "signed" | "fixed" | "float32" | "float16" | "bfloat16";

/** The value in force at `time`: the last change at or before it. Samples are in time order. */
export function valueAt(samples: Sample[], time: number): string | undefined {
	let value: string | undefined;
	for (const sample of samples) {
		if (sample.time > time) break;
		value = sample.value;
	}
	return value;
}

export function defaultRadix(width: number): Radix {
	return width === 1 ? "bin" : "hex";
}

/** Radixes that make sense for a signal of this width (float only where the width matches the format). */
export function radixChoices(width: number): Radix[] {
	if (width === 1) return ["bin"];
	const choices: Radix[] = ["hex", "bin", "unsigned", "signed", "fixed"];
	if (width === 16) choices.push("float16", "bfloat16");
	if (width === 32) choices.push("float32");
	return choices;
}

/**
 * Formats a value from /api/wave as `radix`. The server sends known buses as "0x…" hex (src/wave/vcd.ts
 * formatVcdValue) and anything else as raw bits, MSB first with leading zeros possibly dropped.
 * Values with x or z bits are shown as they are; a bad Q format returns its error message.
 */
export function formatWaveValue(value: string, width: number, radix: Radix, qFormat = ""): string {
	const isHex = /^0x[0-9a-f]+$/i.test(value);
	if (width === 1 || (!isHex && /[^01]/.test(value))) return value;
	const raw = isHex ? BigInt(value) : BigInt("0b" + value);
	const full = raw.toString(2).padStart(width, "0");
	const trimNumber = (value: number) => String(Number(value.toPrecision(12)));
	try {
		switch (radix) {
			case "hex": return "0x" + raw.toString(16).toUpperCase().padStart(Math.ceil(width / 4), "0");
			case "bin": return "0b" + full;
			case "unsigned": return raw.toString();
			case "signed": return (full[0] === "1" ? raw - (1n << BigInt(width)) : raw).toString();
			case "fixed": {
				const format = parseQFormat(qFormat);
				if (format.width !== width) return `${qFormat} is ${format.width} bits, the signal is ${width} bits`;
				// fixedToFloat takes the raw pattern and applies the sign itself.
				return trimNumber(fixedToFloat(raw, format).value);
			}
			default: return trimNumber(bitsToFloat("0x" + raw.toString(16), radix).value);
		}
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}
