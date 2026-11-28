export interface CrcConfig {
	width: number;
	poly: bigint;
	init: bigint;
	refin: boolean;
	refout: boolean;
	xorout: bigint;
}

export interface CrcResult {
	value: bigint;
	hex: string;
	binary: string;
}

export const CRC_PRESETS: Record<string, CrcConfig> = {
	"CRC-8": { width: 8, poly: 0x07n, init: 0x00n, refin: false, refout: false, xorout: 0x00n },
	"CRC-16/CCITT-FALSE": { width: 16, poly: 0x1021n, init: 0xffffn, refin: false, refout: false, xorout: 0x0000n },
	"CRC-16/MODBUS": { width: 16, poly: 0x8005n, init: 0xffffn, refin: true, refout: true, xorout: 0x0000n },
	"CRC-32": { width: 32, poly: 0x04c11db7n, init: 0xffffffffn, refin: true, refout: true, xorout: 0xffffffffn },
	"CRC-32C": { width: 32, poly: 0x1edc6f41n, init: 0xffffffffn, refin: true, refout: true, xorout: 0xffffffffn },
};

export function validateCrcConfig(cfg: CrcConfig): void {
	if (!Number.isInteger(cfg.width) || cfg.width < 1 || cfg.width > 64) {
		throw new Error(`CRC width ${cfg.width} must be an integer between 1 and 64.`);
	}
}

function reflectBits(val: bigint, width: number): bigint {
	let out = 0n;
	for (let i = 0; i < width; i++) {
		if ((val >> BigInt(i)) & 1n) {
			out |= 1n << BigInt(width - 1 - i);
		}
	}
	return out;
}

export function parseInputBytes(input: string, mode: "text" | "hex"): Uint8Array {
	if (mode === "text") {
		return new TextEncoder().encode(input);
	}
	const clean = input.replace(/0x/gi, "").replace(/[^0-9a-fA-F]/g, "");
	if (clean.length % 2 !== 0) {
		throw new Error("Hex byte string must have an even number of hex digits.");
	}
	const out = new Uint8Array(clean.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

export function computeCrc(bytes: Uint8Array, cfg: CrcConfig): CrcResult {
	validateCrcConfig(cfg);
	const w = cfg.width;
	const mask = (1n << BigInt(w)) - 1n;
	const topBit = 1n << BigInt(w - 1);
	const poly = cfg.poly & mask;
	let crc = cfg.init & mask;

	for (const byte of bytes) {
		const b = cfg.refin ? Number(reflectBits(BigInt(byte), 8)) : byte;
		crc ^= BigInt(b) << BigInt(w - 8 >= 0 ? w - 8 : 0);
		if (w < 8) {
			// Shift byte bit-by-bit when CRC width < 8.
			crc ^= BigInt(b);
			for (let bit = 0; bit < 8; bit++) {
				const fb = (crc & topBit) !== 0n;
				crc = (crc << 1n) & mask;
				if (fb) crc ^= poly;
			}
		} else {
			for (let bit = 0; bit < 8; bit++) {
				const fb = (crc & topBit) !== 0n;
				crc = (crc << 1n) & mask;
				if (fb) crc ^= poly;
			}
		}
	}

	if (cfg.refout) {
		crc = reflectBits(crc, w);
	}
	const finalVal = (crc ^ cfg.xorout) & mask;
	const hexDigits = Math.ceil(w / 4);
	return {
		value: finalVal,
		hex: "0x" + finalVal.toString(16).toUpperCase().padStart(hexDigits, "0"),
		binary: "0b" + finalVal.toString(2).padStart(w, "0"),
	};
}

interface BitExpr {
	crcMask: bigint;
	dataMask: bigint;
}

/**
 * Expands the LFSR symbolically over D data bits so each output bit is an XOR
 * of current crc_in bits and data_in bits.
 */
function buildParallelEquations(cfg: CrcConfig, dataWidth: number): BitExpr[] {
	validateCrcConfig(cfg);
	if (!Number.isInteger(dataWidth) || dataWidth < 1 || dataWidth > 128) {
		throw new Error(`Data width ${dataWidth} must be between 1 and 128.`);
	}
	const w = cfg.width;
	let state: BitExpr[] = Array.from({ length: w }, (_, i) => ({
		crcMask: 1n << BigInt(i),
		dataMask: 0n,
	}));

	const polyMask = cfg.poly & ((1n << BigInt(w)) - 1n);

	for (let step = 0; step < dataWidth; step++) {
		const dataBitIdx = cfg.refin ? step : dataWidth - 1 - step;
		const dataExpr: BitExpr = { crcMask: 0n, dataMask: 1n << BigInt(dataBitIdx) };

		if (cfg.refin) {
			// Reflected LFSR shifts right: LSB is feedback, poly taps are reflected.
			const fb: BitExpr = {
				crcMask: state[0]!.crcMask ^ dataExpr.crcMask,
				dataMask: state[0]!.dataMask ^ dataExpr.dataMask,
			};
			const next: BitExpr[] = new Array(w);
			const refPoly = reflectBits(polyMask, w);
			for (let i = 0; i < w; i++) {
				const shifted = i < w - 1 ? state[i + 1]! : { crcMask: 0n, dataMask: 0n };
				const tap = (refPoly >> BigInt(i)) & 1n;
				next[i] = tap
					? { crcMask: shifted.crcMask ^ fb.crcMask, dataMask: shifted.dataMask ^ fb.dataMask }
					: shifted;
			}
			state = next;
		} else {
			// Unreflected LFSR shifts left: MSB is feedback.
			const fb: BitExpr = {
				crcMask: state[w - 1]!.crcMask ^ dataExpr.crcMask,
				dataMask: state[w - 1]!.dataMask ^ dataExpr.dataMask,
			};
			const next: BitExpr[] = new Array(w);
			for (let i = 0; i < w; i++) {
				const shifted = i > 0 ? state[i - 1]! : { crcMask: 0n, dataMask: 0n };
				const tap = (polyMask >> BigInt(i)) & 1n;
				next[i] = tap
					? { crcMask: shifted.crcMask ^ fb.crcMask, dataMask: shifted.dataMask ^ fb.dataMask }
					: shifted;
			}
			state = next;
		}
	}

	return state;
}

function formatXorTerms(expr: BitExpr, crcWidth: number, dataWidth: number, style: "verilog" | "vhdl"): string {
	const terms: string[] = [];
	const l = style === "verilog" ? "[" : "(";
	const r = style === "verilog" ? "]" : ")";
	for (let i = 0; i < crcWidth; i++) {
		if ((expr.crcMask >> BigInt(i)) & 1n) terms.push(`crc_in${l}${i}${r}`);
	}
	for (let i = 0; i < dataWidth; i++) {
		if ((expr.dataMask >> BigInt(i)) & 1n) terms.push(`data_in${l}${i}${r}`);
	}
	if (terms.length === 0) return style === "verilog" ? "1'b0" : "'0'";
	return terms.join(style === "verilog" ? " ^ " : " xor ");
}

/** Generates a combinational parallel CRC update module in Verilog. */
export function generateCrcVerilog(cfg: CrcConfig, dataWidth = 8, moduleName = "crc_parallel"): string {
	const eqs = buildParallelEquations(cfg, dataWidth);
	const w = cfg.width;
	const lines = [
		`module ${moduleName} (`,
		`\tinput  wire [${w - 1}:0] crc_in,`,
		`\tinput  wire [${dataWidth - 1}:0] data_in,`,
		`\toutput wire [${w - 1}:0] crc_out`,
		`);`,
	];
	for (let i = 0; i < w; i++) {
		lines.push(`\tassign crc_out[${i}] = ${formatXorTerms(eqs[i]!, w, dataWidth, "verilog")};`);
	}
	lines.push("endmodule");
	return lines.join("\n") + "\n";
}

/** Generates a combinational parallel CRC update entity/architecture in VHDL. */
export function generateCrcVhdl(cfg: CrcConfig, dataWidth = 8, entityName = "crc_parallel"): string {
	const eqs = buildParallelEquations(cfg, dataWidth);
	const w = cfg.width;
	const lines = [
		"library ieee;",
		"use ieee.std_logic_1164.all;",
		"",
		`entity ${entityName} is`,
		"\tport (",
		`\t\tcrc_in  : in  std_logic_vector(${w - 1} downto 0);`,
		`\t\tdata_in : in  std_logic_vector(${dataWidth - 1} downto 0);`,
		`\t\tcrc_out : out std_logic_vector(${w - 1} downto 0)`,
		"\t);",
		`end entity ${entityName};`,
		"",
		`architecture rtl of ${entityName} is`,
		"begin",
	];
	for (let i = 0; i < w; i++) {
		lines.push(`\tcrc_out(${i}) <= ${formatXorTerms(eqs[i]!, w, dataWidth, "vhdl")};`);
	}
	lines.push("end architecture rtl;");
	return lines.join("\n") + "\n";
}
