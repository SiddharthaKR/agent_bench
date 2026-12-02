import { bitsToFloat, floatToBits } from "../calc/ieee.ts";
import * as fs from "node:fs/promises";
import { cordicRotation, cordicVectoring } from "../calc/cordic.ts";
import { computeCrc, CRC_PRESETS, generateCrcVerilog, generateCrcVhdl, parseInputBytes, type CrcConfig } from "../calc/crc.ts";
import { convertCsvColumn, fixedToFloat, floatToFixed, type OverflowMode, type RoundingMode } from "../calc/fixed.ts";
import { compareCsv } from "../calc/golden.ts";
import { bitSlice, convertNumber, parseIntegerInput, signExtend } from "../calc/numbers.ts";
import {
	accumulatorWidth,
	axiRange,
	bitGrowthAdd,
	bitGrowthMul,
	bramCount,
	clockConvert,
	dbToLinear,
	decimationRate,
	enobFromSinad,
	fifoDepth,
	idealSnr,
	linearToDb,
	mmcmSearch,
	ncoWord,
} from "../calc/sizing.ts";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "./paths.ts";

function parseBool(v: string | number | undefined, fallback: boolean): boolean {
	if (v === undefined) return fallback;
	const s = String(v).trim().toLowerCase();
	if (s === "true" || s === "1" || s === "yes") return true;
	if (s === "false" || s === "0" || s === "no") return false;
	return fallback;
}

function numArg(v: string | number | undefined, name: string): number {
	const n = Number(v);
	if (v === undefined || !Number.isFinite(n)) {
		throw new Error(`Missing or invalid number for "${name}".`);
	}
	return n;
}

function clampLines(text: string, maxLines = 38): string {
	const lines = text.split("\n");
	if (lines.length <= maxLines) return text;
	return [...lines.slice(0, maxLines - 1), `... (${lines.length - maxLines + 1} more lines omitted)`].join("\n");
}

function shiftCount(value: bigint): bigint {
	if (value < 0n || value > 63n) throw new Error("Shift count must be between 0 and 63.");
	return value;
}

export const calcFixed: ToolSpec = {
	name: "calc_fixed",
	summary: "Convert float <-> fixed-point Q<m>.<n> or evaluate a CSV column.",
	args: [
		{ name: "format", type: "string", required: true, help: "Q<m>.<n> or UQ<m>.<n>" },
		{ name: "value", type: "number", required: false, help: "float value to convert to fixed" },
		{ name: "code", type: "string", required: false, help: "code to convert to float: 0x4000, 16'h4000, 0b..., decimal, or plain digits read in base" },
		{ name: "base", type: "string", required: false, help: "how plain digits are read: hex, bin or dec (default dec)" },
		{ name: "signed", type: "string", required: false, help: "true or false" },
		{ name: "rounding", type: "string", required: false, help: "truncate, half-up, half-even, toward-zero" },
		{ name: "overflow", type: "string", required: false, help: "saturate or wrap" },
		{ name: "csv_path", type: "string", required: false, help: "workspace CSV path for column report" },
		{ name: "column", type: "string", required: false, help: "CSV column name" },
	],
	async run(args, ctx) {
		try {
			const format = String(args.format ?? "");
			const signed = args.signed !== undefined ? parseBool(args.signed, true) : undefined;
			const rounding = (args.rounding ? String(args.rounding) : "half-even") as RoundingMode;
			const overflow = (args.overflow ? String(args.overflow) : "saturate") as OverflowMode;

			if (args.csv_path !== undefined) {
				const p = resolveInWorkspace(ctx.workspace, String(args.csv_path));
				if (!p.ok) return { ok: false, text: p.text };
				const csv = await fs.readFile(p.abs, "utf8");
				const col = String(args.column ?? "");
				if (!col) return { ok: false, text: "Specify column for csv_path." };
				const rep = convertCsvColumn(csv, col, format, { signed, rounding, overflow });
				return {
					ok: true,
					text: [
						`Format: ${format} (${rep.count} rows)`,
						`Max abs error: ${rep.maxAbsError}`,
						`RMS error: ${rep.rmsError}`,
						`SQNR: ${Number.isFinite(rep.sqnrDb) ? rep.sqnrDb.toFixed(2) + " dB" : String(rep.sqnrDb)}`,
						`Saturated: ${rep.saturatedCount}`,
					].join("\n"),
				};
			}

			if (args.code !== undefined) {
				const res = fixedToFloat(String(args.code), format, signed, args.base === "hex" || args.base === "bin" ? args.base : "auto");
				return {
					ok: true,
					text: [
						`Format: ${format}`,
						`Signed decimal: ${res.signedCode}`,
						`Unsigned decimal: ${res.unsignedCode}`,
						`Signed binary: ${res.signedBinary}`,
						`Unsigned binary: ${res.unsignedBinary}`,
						`Hex: ${res.hex}`,
						`Value: ${res.value}`,
					].join("\n"),
				};
			}

			const val = numArg(args.value, "value");
			const res = floatToFixed(val, format, { signed, rounding, overflow });
			return {
				ok: true,
				text: [
					`Format: ${format} (${rounding}, ${overflow})`,
					`Signed decimal: ${res.signedCode}`,
					`Unsigned decimal: ${res.unsignedCode}`,
					`Signed binary: ${res.signedBinary}`,
					`Unsigned binary: ${res.unsignedBinary}`,
					`Hex: ${res.hex}`,
					`Value: ${res.value}`,
					`Error: ${res.error}`,
					`Saturated: ${res.saturated}`,
				].join("\n"),
			};
		} catch (err) {
			return { ok: false, text: (err as Error).message };
		}
	},
};

export const calcCordic: ToolSpec = {
	name: "calc_cordic",
	summary: "Run fixed-point CORDIC rotation (sin/cos) or vectoring (mag/atan2).",
	args: [
		{ name: "mode", type: "string", required: true, help: "rotation or vectoring" },
		{ name: "angle", type: "number", required: false, help: "angle in radians (rotation)" },
		{ name: "x", type: "number", required: false, help: "x input (vectoring)" },
		{ name: "y", type: "number", required: false, help: "y input (vectoring)" },
		{ name: "iterations", type: "number", required: false, help: "iterations 1..48, default 16" },
		{ name: "width", type: "number", required: false, help: "fixed-point width 4..48, default 18" },
		{ name: "compensate", type: "string", required: false, help: "true or false, default true" },
	],
	async run(args) {
		try {
			const mode = String(args.mode ?? "").toLowerCase();
			const iterations = args.iterations !== undefined ? Number(args.iterations) : 16;
			const width = args.width !== undefined ? Number(args.width) : 18;
			const compensate = parseBool(args.compensate, true);

			if (mode === "rotation") {
				const angle = numArg(args.angle, "angle");
				const res = cordicRotation(angle, iterations, width, compensate);
				const lines = [
					`CORDIC rotation: angle=${angle} rad, N=${iterations}, width=${width}, K=${res.gain.toFixed(8)}`,
					`cos=${res.cos} (err=${res.cosError.toExponential(3)})`,
					`sin=${res.sin} (err=${res.sinError.toExponential(3)})`,
				];
				for (const s of res.iterations.slice(0, 12)) {
					lines.push(`i=${s.i}: x=${s.x}, y=${s.y}, z=${s.z}`);
				}
				if (res.iterations.length > 12) {
					const last = res.iterations[res.iterations.length - 1]!;
					lines.push(`... (${res.iterations.length - 13} middle steps omitted)`);
					lines.push(`i=${last.i}: x=${last.x}, y=${last.y}, z=${last.z}`);
				}
				return { ok: true, text: clampLines(lines.join("\n")) };
			}
			if (mode === "vectoring") {
				const x = numArg(args.x, "x");
				const y = numArg(args.y, "y");
				const res = cordicVectoring(x, y, iterations, width, compensate);
				const lines = [
					`CORDIC vectoring: (${x}, ${y}), N=${iterations}, width=${width}, K=${res.gain.toFixed(8)}`,
					`magnitude=${res.magnitude} (err=${res.magnitudeError.toExponential(3)})`,
					`angle=${res.angle} rad (err=${res.angleError.toExponential(3)})`,
				];
				for (const s of res.iterations.slice(0, 12)) {
					lines.push(`i=${s.i}: x=${s.x}, y=${s.y}, z=${s.z}`);
				}
				if (res.iterations.length > 12) {
					const last = res.iterations[res.iterations.length - 1]!;
					lines.push(`... (${res.iterations.length - 13} middle steps omitted)`);
					lines.push(`i=${last.i}: x=${last.x}, y=${last.y}, z=${last.z}`);
				}
				return { ok: true, text: clampLines(lines.join("\n")) };
			}
			return { ok: false, text: `Unknown CORDIC mode "${mode}". Use "rotation" or "vectoring".` };
		} catch (err) {
			return { ok: false, text: (err as Error).message };
		}
	},
};

export const calcCrc: ToolSpec = {
	name: "calc_crc",
	summary: "Compute generic/preset CRC and optionally generate parallel Verilog or VHDL.",
	args: [
		{ name: "preset", type: "string", required: false, help: "CRC-8, CRC-16/CCITT-FALSE, CRC-16/MODBUS, CRC-32, CRC-32C" },
		{ name: "width", type: "number", required: false, help: "CRC width 1..64" },
		{ name: "poly", type: "string", required: false, help: "polynomial hex or int" },
		{ name: "init", type: "string", required: false, help: "init value, default 0" },
		{ name: "refin", type: "string", required: false, help: "true or false" },
		{ name: "refout", type: "string", required: false, help: "true or false" },
		{ name: "xorout", type: "string", required: false, help: "xorout value, default 0" },
		{ name: "input", type: "string", required: false, help: "input text or hex bytes" },
		{ name: "input_mode", type: "string", required: false, help: "text or hex, default text" },
		{ name: "generate_hdl", type: "string", required: false, help: "true to return HDL module" },
		{ name: "hdl_lang", type: "string", required: false, help: "verilog or vhdl, default verilog" },
		{ name: "data_width", type: "number", required: false, help: "parallel data width D, default 8" },
	],
	async run(args) {
		try {
			let cfg: CrcConfig;
			if (args.preset !== undefined) {
				const preset = CRC_PRESETS[String(args.preset).toUpperCase()];
				if (!preset) {
					return { ok: false, text: `Unknown CRC preset "${args.preset}". Available: ${Object.keys(CRC_PRESETS).join(", ")}.` };
				}
				cfg = preset;
			} else {
				const width = numArg(args.width, "width");
				if (args.poly === undefined) return { ok: false, text: "Provide preset or width + poly." };
				cfg = {
					width,
					poly: parseIntegerInput(String(args.poly)),
					init: args.init !== undefined ? parseIntegerInput(String(args.init)) : 0n,
					refin: parseBool(args.refin, false),
					refout: parseBool(args.refout, false),
					xorout: args.xorout !== undefined ? parseIntegerInput(String(args.xorout)) : 0n,
				};
			}

			const inputStr = String(args.input ?? "");
			const inputMode = String(args.input_mode ?? "text").toLowerCase() === "hex" ? "hex" : "text";
			const res = computeCrc(parseInputBytes(inputStr, inputMode), cfg);
			const lines = [`CRC(${cfg.width}-bit): ${res.hex} (${res.binary})`];

			if (parseBool(args.generate_hdl, false)) {
				const lang = String(args.hdl_lang ?? "verilog").toLowerCase();
				const d = args.data_width !== undefined ? Number(args.data_width) : 8;
				const hdl = lang === "vhdl" ? generateCrcVhdl(cfg, d) : generateCrcVerilog(cfg, d);
				lines.push(hdl.trimEnd());
			}
			return { ok: true, text: clampLines(lines.join("\n")) };
		} catch (err) {
			return { ok: false, text: (err as Error).message };
		}
	},
};

export const calcNumbers: ToolSpec = {
	name: "calc_numbers",
	summary: "Calculate integer arithmetic or convert hex/binary/decimal, two's complement, sign-extend, or bit-slice.",
	args: [
		{ name: "value", type: "string", required: true, help: "integer in dec, 0x hex, or 0b bin" },
		{ name: "width", type: "number", required: true, help: "bit width 1..64" },
		{ name: "op", type: "string", required: false, help: "add|sub|mul|and|or|xor|shl|shr|ashr" },
		{ name: "rhs", type: "string", required: false, help: "right operand in dec, 0x hex, or 0b bin" },
		{ name: "extend_to", type: "number", required: false, help: "target width for sign extension" },
		{ name: "slice_hi", type: "number", required: false, help: "MSB of slice [hi:lo]" },
		{ name: "slice_lo", type: "number", required: false, help: "LSB of slice [hi:lo]" },
	],
	async run(args) {
		try {
			const val = String(args.value ?? "");
			const width = numArg(args.width, "width");
			if (args.op !== undefined) {
				if (args.rhs === undefined) return { ok: false, text: "Provide rhs when op is set." };
				const left = parseIntegerInput(val);
				const right = parseIntegerInput(String(args.rhs));
				const op = String(args.op).toLowerCase();
				let result: bigint;
				switch (op) {
					case "add": result = left + right; break;
					case "sub": result = left - right; break;
					case "mul": result = left * right; break;
					case "and": result = left & right; break;
					case "or": result = left | right; break;
					case "xor": result = left ^ right; break;
					case "shl": result = left << shiftCount(right); break;
					case "shr": result = convertNumber(left, width).unsigned >> shiftCount(right); break;
					case "ashr": result = convertNumber(left, width).signed >> shiftCount(right); break;
					default: return { ok: false, text: `Unknown integer op "${op}".` };
				}
				const res = convertNumber(result, width);
				return { ok: true, text: `${val} ${op} ${args.rhs} (${width}-bit result):\nHex: ${res.hex}\nBin: ${res.binary}\nSigned: ${res.signed}\nUnsigned: ${res.unsigned}` };
			}
			if (args.extend_to !== undefined) {
				const ext = signExtend(val, width, numArg(args.extend_to, "extend_to"));
				return {
					ok: true,
					text: `Sign-extended ${width} -> ${ext.width} bits:\nHex: ${ext.hex}\nBin: ${ext.binary}\nSigned: ${ext.signed}\nUnsigned: ${ext.unsigned}`,
				};
			}
			if (args.slice_hi !== undefined || args.slice_lo !== undefined) {
				const hi = numArg(args.slice_hi, "slice_hi");
				const lo = numArg(args.slice_lo, "slice_lo");
				const sl = bitSlice(val, width, hi, lo);
				return {
					ok: true,
					text: `Slice [${hi}:${lo}] (${sl.width} bits):\nHex: ${sl.hex}\nBin: ${sl.binary}\nSigned: ${sl.signed}\nUnsigned: ${sl.unsigned}`,
				};
			}
			const res = convertNumber(val, width);
			return {
				ok: true,
				text: `Width: ${res.width} bits\nHex: ${res.hex}\nBin: ${res.binary}\nSigned: ${res.signed}\nUnsigned: ${res.unsigned}`,
			};
		} catch (err) {
			return { ok: false, text: (err as Error).message };
		}
	},
};

export const calcSizing: ToolSpec = {
	name: "calc_sizing",
	summary: "FPGA sizing: bit_growth, clock, mmcm, fifo, rf_dsp, bram, axi.",
	args: [
		{ name: "op", type: "string", required: true, help: "add|mul|acc|clock|mmcm|fifo|snr|enob|db|nco|decimate|bram|axi" },
		{ name: "a", type: "number", required: false, help: "width/freq/bits/sinad/base/writeRate" },
		{ name: "b", type: "number", required: false, help: "terms/bWidth/fOut/readRate/depth/size/sampleRate" },
		{ name: "c", type: "number", required: false, help: "terms/burstLength/phaseBits/vcoMin" },
		{ name: "d", type: "number", required: false, help: "idleCycles/vcoMax" },
		{ name: "kind", type: "string", required: false, help: "power or amplitude (for db), or to_linear/to_db" },
		{ name: "base", type: "string", required: false, help: "hex/int base address for axi" },
		{ name: "size", type: "string", required: false, help: "hex/int byte size for axi" },
	],
	async run(args) {
		try {
			const op = String(args.op ?? "").toLowerCase();
			switch (op) {
				case "add": {
					const out = bitGrowthAdd(numArg(args.a, "a"), numArg(args.b, "b"));
					return { ok: true, text: `Add output width: ${out} bits` };
				}
				case "mul": {
					const out = bitGrowthMul(numArg(args.a, "a"), numArg(args.b, "b"));
					return { ok: true, text: `Multiply output width: ${out} bits` };
				}
				case "acc": {
					const out = accumulatorWidth(numArg(args.a, "a"), numArg(args.b, "b"), numArg(args.c, "c"));
					return { ok: true, text: `Accumulator width: ${out} bits` };
				}
				case "clock": {
					const res = args.a !== undefined ? clockConvert({ freqMhz: Number(args.a) }) : clockConvert({ periodNs: numArg(args.b, "b") });
					return { ok: true, text: `Frequency: ${res.freqMhz} MHz\nPeriod: ${res.periodNs} ns` };
				}
				case "mmcm": {
					const matches = mmcmSearch({
						fInMhz: numArg(args.a, "a"),
						fOutMhz: numArg(args.b, "b"),
						...(args.c !== undefined ? { vcoMinMhz: Number(args.c) } : {}),
						...(args.d !== undefined ? { vcoMaxMhz: Number(args.d) } : {}),
					});
					if (matches.length === 0) return { ok: false, text: "No valid MMCM M/D/O combination found within VCO limits." };
					const lines = matches.map((m) => `M=${m.m} D=${m.d} O=${m.o} -> fVCO=${m.fVcoMhz.toFixed(2)} MHz, fOut=${m.fOutMhz.toFixed(4)} MHz (err=${m.errorPpm.toFixed(1)} ppm)`);
					return { ok: true, text: lines.join("\n") };
				}
				case "fifo": {
					const res = fifoDepth({
						writeRateMhz: numArg(args.a, "a"),
						readRateMhz: numArg(args.b, "b"),
						burstLength: numArg(args.c, "c"),
						idleCycles: args.d !== undefined ? Number(args.d) : 0,
					});
					return { ok: true, text: `Min FIFO depth: ${res.depth}\nRecommended pow2: ${res.recommendedPow2}\nSustainable: ${res.sustainable}` };
				}
				case "snr":
					return { ok: true, text: `Ideal SNR: ${idealSnr(numArg(args.a, "a")).toFixed(2)} dB` };
				case "enob":
					return { ok: true, text: `ENOB: ${enobFromSinad(numArg(args.a, "a")).toFixed(2)} bits` };
				case "db": {
					const val = numArg(args.a, "a");
					const mode = String(args.kind ?? "power").toLowerCase();
					const qty = mode.includes("amp") ? "amplitude" : "power";
					if (mode.includes("to_db")) {
						return { ok: true, text: `${linearToDb(val, qty).toFixed(4)} dB (${qty})` };
					}
					return { ok: true, text: `${dbToLinear(val, qty)} (${qty} linear)` };
				}
				case "nco": {
					const res = ncoWord(numArg(args.a, "a"), numArg(args.b, "b"), numArg(args.c, "c"));
					return { ok: true, text: `FTW: ${res.ftw} (${res.ftwHex})\nActual freq: ${res.actualFreqMhz} MHz\nError: ${res.errorHz.toFixed(3)} Hz` };
				}
				case "decimate":
					return { ok: true, text: `Output rate: ${decimationRate(numArg(args.a, "a"), numArg(args.b, "b"))} MHz` };
				case "bram": {
					const res = bramCount(numArg(args.width ?? args.a, "a"), numArg(args.depth ?? args.b, "b"));
					return {
						ok: true,
						text: `Total bits: ${res.totalBits}\nBRAM36: ${res.bram36} (${res.bram36Aspect})\nBRAM18: ${res.bram18} (${res.bram18Aspect})\nURAM: ${res.uram} (4096x72)`,
					};
				}
				case "axi": {
					const base = args.base !== undefined ? String(args.base) : String(numArg(args.a, "base"));
					const size = args.size !== undefined ? String(args.size) : String(numArg(args.b, "size"));
					const res = axiRange(base, size);
					return {
						ok: true,
						text: `Base: ${res.baseHex}\nEnd: ${res.endHex}\nNext: ${res.nextHex}\nSize: ${res.sizeBytes} bytes\nAligned: ${res.aligned}`,
					};
				}
				default:
					return { ok: false, text: `Unknown sizing op "${op}".` };
			}
		} catch (err) {
			return { ok: false, text: (err as Error).message };
		}
	},
};

export const goldenCompare: ToolSpec = {
	name: "golden_compare",
	summary: "Compare simulation CSV against golden CSV within LSB or absolute tolerance.",
	args: [
		{ name: "sim_path", type: "string", required: true, help: "relative path to simulation CSV" },
		{ name: "golden_path", type: "string", required: true, help: "relative path to golden CSV" },
		{ name: "columns", type: "string", required: true, help: "comma-separated column names" },
		{ name: "key_column", type: "string", required: false, help: "optional key column to match rows" },
		{ name: "tolerance", type: "number", required: false, help: "tolerance in LSBs (or absolute if lsb omitted)" },
		{ name: "lsb", type: "number", required: false, help: "value of 1 LSB (default 1)" },
	],
	async run(args, ctx) {
		try {
			const simRes = resolveInWorkspace(ctx.workspace, String(args.sim_path ?? ""));
			if (!simRes.ok) return { ok: false, text: simRes.text };
			const goldRes = resolveInWorkspace(ctx.workspace, String(args.golden_path ?? ""));
			if (!goldRes.ok) return { ok: false, text: goldRes.text };

			const [simText, goldText] = await Promise.all([
				fs.readFile(simRes.abs, "utf8"),
				fs.readFile(goldRes.abs, "utf8"),
			]);
			const columns = String(args.columns ?? "").split(",").map((c) => c.trim()).filter(Boolean);
			const res = compareCsv(simText, goldText, {
				columns,
				...(args.key_column !== undefined ? { keyColumn: String(args.key_column) } : {}),
				...(args.tolerance !== undefined ? { tolerance: Number(args.tolerance) } : {}),
				...(args.lsb !== undefined ? { lsb: Number(args.lsb) } : {}),
				simFile: simRes.rel,
			});

			const lines = [
				`${res.pass ? "PASS" : "FAIL"}: compared ${res.compared} values, ${res.mismatchCount} mismatches`,
			];
			if (res.largestDiff) {
				lines.push(`Largest diff: ${res.largestDiff.diff} at row ${res.largestDiff.row} (${res.largestDiff.column})`);
			}
			if (res.firstMismatch) {
				const m = res.firstMismatch;
				lines.push(`First mismatch: row ${m.row} (${m.column}) got ${m.got}, want ${m.want}, diff ${m.diff}`);
			}
			return { ok: true, text: lines.join("\n") };
		} catch (err) {
			return { ok: false, text: (err as Error).message };
		}
	},
};

export const calcFloat: ToolSpec = {
	name: "calc_float",
	summary: "Convert a number to float32/float16/bfloat16 bits, or bits back to a number.",
	args: [
		{ name: "format", type: "string", required: true, help: "float32, float16 or bfloat16" },
		{ name: "value", type: "number", required: false, help: "number to encode" },
		{ name: "bits", type: "string", required: false, help: "bit pattern to decode: hex (3F800000), 0x..., 0b... or 32'h..." },
	],
	async run(args) {
		try {
			const kind = String(args.format ?? "");
			if (kind !== "float32" && kind !== "float16" && kind !== "bfloat16") throw new Error("format must be float32, float16 or bfloat16.");
			if (args.bits === undefined && args.value === undefined) throw new Error("Give value (to encode) or bits (to decode).");
			const res = args.bits !== undefined ? bitsToFloat(String(args.bits), kind) : floatToBits(numArg(args.value, "value"), kind);
			const lines = [`${kind}: ${res.hex}`, `Sign|exp|mantissa: ${res.fields}`, `Value: ${res.value}`, `Class: ${res.kind}`];
			if (args.bits === undefined) lines.push(`Error: ${res.error}`);
			return { ok: true, text: lines.join("\n") };
		} catch (error) {
			return { ok: false, text: error instanceof Error ? error.message : String(error) };
		}
	},
};

export const CALC_TOOLS: ToolSpec[] = [calcFixed, calcCordic, calcCrc, calcNumbers, calcFloat, calcSizing, goldenCompare];
